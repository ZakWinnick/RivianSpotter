'use strict';
// Notifications: push to iOS devices and email, for the events the service raises, and the daily
// check for places that have newly opened near someone's Base Camp. Each kind is opt-in: a device
// gets a push only for the topics it turned on, and email goes only to a confirmed address for the
// kinds its owner left on.

const NEARBY_MILES = 50;
const NEARBY_PER_DEVICE = 3;
// A larger batch at once is a catalog change, not openings; it's recorded without notifying anyone.
const NEARBY_MAX_NEW = 25;
const NEARBY_RETRY_MS = 3 * 86_400_000;
// The daily run stops starting new devices after this long, inside its 120-second limit.
const NEARBY_RUN_MS = 90_000;
const NEARBY_TYPES = { RAN: 'Rivian Adventure Network site', Space: 'Rivian Space', 'Demo Center': 'Demo Center',
  'Service Center': 'Service Center', Outpost: 'Outpost' };
const isModerator = (u) => (u.roles || []).some((r) => r === 'moderator' || r === 'admin');

function miles(a, b) {
  const rad = (d) => (d * Math.PI) / 180;
  const dLat = rad(b.latitude - a.latitude), dLng = rad(b.longitude - a.longitude);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.latitude)) * Math.cos(rad(b.latitude)) * Math.sin(dLng / 2) ** 2;
  return 3958.8 * 2 * Math.asin(Math.min(1, Math.sqrt(h)));
}

// Alerts raised by an API request share this much time, so a slow APNs connection can't hold the
// request past its own timeout. What doesn't fit is skipped and logged.
const EVENT_BUDGET_MS = 8000;

function createNotifier({ store, users, devices, apns = null, mailer = null, moderatorEmail = null,
  siteUrl = 'https://beta.rivspotter.com', log = console, clock = () => Date.now() }) {
  let deadline = Infinity;
  /** Pushes to the person's devices that turned `topic` on; forgets tokens Apple says are gone. */
  async function push(userId, topic, alert, data = {}) {
    if (!apns) return 0;
    let delivered = 0;
    for (const device of await devices.forUser(userId)) {
      if (!device.topics?.[topic]) continue;
      if (clock() > deadline) { log.warn?.('push skipped: out of time', topic); break; }
      if (!(await devices.owns(userId, device.id))) { await devices.remove(userId, device.id); continue; }
      const result = await apns.send(device, { aps: { alert, sound: 'default', 'thread-id': topic }, ...data });
      if (result.gone) await devices.remove(userId, device.id);
      else if (result.ok) delivered++;
      else log.warn?.('push failed', result.status, result.reason);
    }
    return delivered;
  }
  async function email(user, kind, subject, text) {
    if (!mailer || !user?.email || !user.emailVerifiedAt || user.emailPrefs?.[kind] === false) return;
    try { await mailer.send({ to: user.email, subject, text: `${text}\n\nYou can change which emails you get in your RivSpotter account.\n${siteUrl}/saved.html\n` }); }
    catch (error) { log.warn?.('email failed', error.message); }
  }

  async function handle(event) {
    deadline = clock() + EVENT_BUDGET_MS;
    try {
      if (event.type === 'moderation') {
        for (const ref of await store.query('ROLE#moderator')) {
          const user = await users.get(ref.userId);
          if (user && !user.deletion && isModerator(user)) {
            await push(user.id, 'moderation', { title: 'New Report', body: 'A review or photo was reported. Open the Moderation Queue to look at it.' }, { route: 'moderation' });
          }
        }
        if (mailer && moderatorEmail) {
          const item = await store.get(`POST#${event.postId}`, 'POST');
          const post = item?.post;
          const what = post ? `${post.kind === 'photo' ? 'A photo' : 'A review'} at place ${post.placeId}${post.text ? `:\n\n“${post.text.slice(0, 300)}”` : '.'}` : 'A post was reported.';
          try {
            await mailer.send({ to: moderatorEmail, subject: 'New Report on RivSpotter',
              text: `${what}\n\nIt has ${post?.reports ?? 1} ${post?.reports === 1 ? 'report' : 'reports'}${post?.status === 'hidden' ? ' and is hidden until reviewed' : ''}.\n\nReview it in the Moderation Queue:\n${siteUrl}/saved.html#moderation-queue\n` });
          } catch (error) { log.warn?.('moderator email failed', error.message); }
        }
      } else if (event.type === 'page-reported') {
        const user = await users.get(event.userId);
        if (!user || user.deletion || !user.handle) return;
        for (const ref of await store.query('ROLE#moderator')) {
          const mod = await users.get(ref.userId);
          if (mod && !mod.deletion && isModerator(mod)) {
            await push(mod.id, 'moderation', { title: 'Public Page Reported', body: `${user.displayName || user.alias}’s public page was reported.` }, { route: 'moderation' });
          }
        }
        if (mailer && moderatorEmail) {
          try {
            await mailer.send({ to: moderatorEmail, subject: 'Public Page Reported on RivSpotter',
              text: `${user.displayName || user.alias}’s public page was reported (${event.reason}).\n\n${siteUrl}/u/${user.handle}\n\nAccount ID: ${user.id}\n` });
          } catch (error) { log.warn?.('moderator email failed', error.message); }
        }
      } else if (event.type === 'post-reviewed') {
        const user = await users.get(event.userId);
        if (!user || user.deletion) return;
        const kept = event.action === 'keep';
        const title = kept ? 'Your Post Is Back Up' : 'Your Post Was Removed';
        const body = kept ? 'A moderator reviewed your post and kept it.' : 'A moderator removed your post after it was reported.';
        await push(user.id, 'posts', { title, body }, { placeId: event.placeId });
        await email(user, 'posts', title, `${body}\n\n${siteUrl}/?location=${encodeURIComponent(event.placeId)}`);
      } else if (event.type === 'deletion-scheduled') {
        const user = await users.get(event.userId);
        if (!user?.deletion) return;
        const date = new Date(user.deletion.permanentAt).toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric', timeZone: 'UTC' });
        await email(user, 'account', 'Your RivSpotter Account Is Scheduled for Deletion',
          `Your RivSpotter account and everything stored with it will be permanently deleted on ${date}.\n\nTo keep it, sign in again before then.`);
      }
    } catch (error) {
      log.warn?.('notify failed', event.type, error.message);
    } finally { deadline = Infinity; apns?.close?.(); }
  }

  /**
   * The daily check: places that are newly open (not seen open before) are sent to devices whose
   * Base Camp is within 50 miles, at most three per device from each day's openings. The first run
   * records what's open. New openings are written to a to-do list before they're marked seen, and
   * the list records each device and place as it's handled, so a run that fails, times out or meets
   * an APNs failure is finished by a later one without sending anything twice. Each opening stays
   * on the list for three days at most, so a long outage doesn't send old news.
   */
  async function nearby(catalog) {
    const open = (catalog?.places || []).filter((p) => p.listed !== false && p.status === 'open'
      && Number.isFinite(p.latitude) && Number.isFinite(p.longitude) && p.types?.some((t) => NEARBY_TYPES[t]));
    if (!open.length) return { checked: 0, opened: 0, notified: 0 };
    const seenItem = await store.get('META', 'NEARBY-SEEN');
    const seen = new Set(seenItem?.ids || []);
    const fresh = seenItem ? open.filter((p) => !seen.has(p.id) && !(p.aliases || []).some((a) => seen.has(a))) : [];
    let pending = await store.get('META', 'NEARBY-PENDING');
    // Still open and listed in today's catalog, and queued within the last three days.
    const current = new Map(open.map((p) => [p.id, p]));
    const live = (pending?.places || []).filter((p) => current.has(p.id) && clock() - (p.queuedAt || 0) <= NEARBY_RETRY_MS)
      .map((p) => { const c = current.get(p.id); return { ...p, name: c.name, types: c.types, latitude: c.latitude, longitude: c.longitude }; });
    if (pending) {
      const ids = new Set(live.map((p) => p.id));
      pending = live.length ? { ...pending, places: live, done: (pending.done || []).filter((k) => ids.has(k.split('|')[1])) } : null;
    }
    if (fresh.length && fresh.length <= NEARBY_MAX_NEW) {
      const places = [...(pending?.places || [])], queuedAt = clock();
      for (const p of fresh) if (!places.some((x) => x.id === p.id)) {
        places.push({ id: p.id, name: p.name, types: p.types, latitude: p.latitude, longitude: p.longitude, queuedAt });
      }
      pending = { pk: 'META', sk: 'NEARBY-PENDING', ...pending, places, done: pending?.done || [] };
    }
    if (pending) await store.put(pending);
    else await store.delete('META', 'NEARBY-PENDING');
    for (const p of open) seen.add(p.id);
    await store.put({ pk: 'META', sk: 'NEARBY-SEEN', ids: [...seen] });
    if (!pending) return { checked: open.length, opened: fresh.length, notified: 0, ...(seenItem ? {} : { baseline: true }) };
    // Without an APNs key nothing can be sent; the list keeps for when one is added.
    if (!apns) return { checked: open.length, opened: fresh.length, notified: 0 };

    let notified = 0, retry = false;
    const accounts = new Map(), done = new Set(pending.done || []), started = clock();
    // Each run starts after the device the last one reached, so devices that keep timing out
    // can't use up every run before the rest are tried.
    const entries = await devices.nearby();
    const at = entries.findIndex((e) => e.sk > (pending.cursor || ''));
    const ordered = at < 0 ? entries : [...entries.slice(at), ...entries.slice(0, at)];
    try {
      for (let entry of ordered) {
        if (clock() - started > NEARBY_RUN_MS) { retry = true; break; }
        pending.cursor = entry.sk;
        if (!entry.basecamp) continue;
        const deviceId = entry.sk.slice('DEVICE#'.length);
        if (!(await devices.owns(entry.userId, deviceId))) {
          entry = await devices.nearbyFor(deviceId);
          if (!entry) continue;
        }
        if (!accounts.has(entry.userId)) accounts.set(entry.userId, await users.get(entry.userId));
        const user = accounts.get(entry.userId);
        if (user && !user.deletion) {
          // The cap applies to each day's openings on its own.
          const batches = new Map();
          for (const p of pending.places) batches.set(p.queuedAt, [...(batches.get(p.queuedAt) || []), p]);
          const near = [...batches.values()].flatMap((batch) => {
            const handled = batch.filter((p) => done.has(`${entry.sk}|${p.id}`)).length;
            return batch.filter((p) => !done.has(`${entry.sk}|${p.id}`))
              .map((p) => ({ p, d: miles(entry.basecamp, p) })).filter((x) => x.d <= NEARBY_MILES)
              .sort((a, b) => a.d - b.d).slice(0, Math.max(0, NEARBY_PER_DEVICE - handled));
          });
          for (const { p, d } of near) {
            const type = NEARBY_TYPES[p.types.find((t) => NEARBY_TYPES[t])];
            const result = await apns?.send({ token: entry.token, environment: entry.environment }, {
              aps: { alert: { title: 'New Near Base Camp', body: `${type} ${p.name} is now open, ${Math.max(1, Math.round(d))} mi from Base Camp.` }, sound: 'default', 'thread-id': 'nearby' },
              placeId: p.id,
            });
            if (result?.gone) { await devices.remove(entry.userId, deviceId); break; }
            // A failure Apple may recover from stays on the list for the next run.
            if (!result?.ok) { retry = true; log.warn?.('nearby push failed', result?.status, result?.reason); continue; }
            notified++;
            done.add(`${entry.sk}|${p.id}`);
            await store.put({ ...pending, done: [...done] });
          }
        }
        await store.put({ ...pending, done: [...done] });
      }
      if (!retry) await store.delete('META', 'NEARBY-PENDING');
    } finally { apns?.close?.(); }
    return { checked: open.length, opened: fresh.length, notified };
  }

  return { handle, nearby };
}

module.exports = { createNotifier, miles, NEARBY_MILES };
