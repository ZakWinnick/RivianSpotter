'use strict';
// RivSpotter API: one Lambda behind an API Gateway HTTP API.
const { HttpError, json, readBody, bearer } = require('./lib/http');
const { createApple } = require('./lib/apple');
const { createSessions } = require('./lib/sessions');
const { createUsers, publicProfile, sharedProfile, pageSettings } = require('./lib/users');
const { createHandles } = require('./lib/handles');
const { createJournal } = require('./lib/journal');
const crypto = require('node:crypto');
const { createPosts, MAX_PHOTO_BYTES } = require('./lib/posts');
const { createDevices } = require('./lib/devices');
const { createEmail } = require('./lib/email');
const { createNotifier } = require('./lib/notify');

/** Return URLs registered on the Services ID. v2 runs on beta first. */
const WEB_RETURN_URLS = ['https://beta.rivspotter.com/auth/apple', 'https://app.rivspotter.com/auth/apple'];

/** Builds the request handler from its dependencies, so tests can pass memory and fakes. */
function createApp({ store, apple, secret, photos = null, notify = null, apns = null, mailer = null, moderatorEmail = null,
  siteUrl = 'https://beta.rivspotter.com', fetchCatalog = null, now = () => Date.now(), log = console }) {
  let posts;
  const handles = createHandles({ store });
  const devices = createDevices({ store, now });
  // An account purged for good takes its posts, photos, the reports it filed and its devices with it.
  const users = createUsers({ store, now, onPurgeItem: async (item) => {
    const userId = item.pk.slice('USER#'.length);
    if (item.sk.startsWith('POSTREF#')) await posts.purge(item.postId);
    if (item.sk.startsWith('REPORTREF#')) await posts.forgetReport(item.postId, userId);
    if (item.sk.startsWith('DEVICE#')) await devices.forgetForPurge(userId, item.sk);
    // Page addresses go with the account, so they can be claimed again.
    if (item.sk.startsWith('HANDLEREF#')) await handles.release(item.sk.slice('HANDLEREF#'.length), userId);
    // A report this account filed against someone's page goes with it.
    if (item.sk.startsWith('PAGEREPORTREF#')) await store.delete(`USER#${item.sk.slice('PAGEREPORTREF#'.length)}`, `PAGEREPORT#${userId}`);
    // The current picture, and any old one whose deletion failed earlier.
    // The purge reads keys only, so a leftover's picture key comes from its record name.
    if (item.sk === 'AVATAR' && photos) await photos.remove(item.avatarKey);
    if (item.sk.startsWith('AVATARGONE#') && photos) await photos.remove(item.sk.slice('AVATARGONE#'.length));
  } });
  const notifier = createNotifier({ store, users, devices, apns, mailer, moderatorEmail, siteUrl, log, clock: now });
  // Tests may pass their own `notify` to watch events; otherwise they go to the notifier.
  const raise = notify || ((event) => notifier.handle(event));
  posts = createPosts({ store, photos, now, notify: (event) => raise(event) });
  const email = createEmail({ store, users, mailer, siteUrl, now });
  const needPhotos = () => { if (!photos) throw new HttpError(503, 'photos_unavailable', 'Photos aren’t available right now.'); };
  /** The account as its owner sees it, with a profile picture URL valid for an hour. */
  const avatarUrl = async (user) => (user.avatar?.key && photos ? photos.viewUrl(user.avatar.key) : null);
  const mine = async (user) => ({ ...publicProfile(user), avatarUrl: await avatarUrl(user) });
  /**
   * Deletes a picture the account no longer uses. If storage refuses, a cleanup record under the
   * account keeps the key until a later change or the account purge deletes it, so a removed
   * picture is never left behind for good.
   */
  async function discardAvatar(userId, key) {
    try { await photos.remove(key); }
    catch (error) {
      log.warn?.('avatar delete failed; kept for cleanup', error.message);
      await store.put({ pk: `USER#${userId}`, sk: `AVATARGONE#${key}`, avatarKey: key });
    }
  }
  /** Retries pictures whose deletion failed before. Each record goes only once its picture is gone. */
  async function sweepAvatars(userId) {
    for (const item of await store.query(`USER#${userId}`, 'AVATARGONE#')) {
      try { await photos.remove(item.avatarKey); await store.delete(item.pk, item.sk); } catch { /* next time */ }
    }
  }
  const sessions = createSessions({ store, secret, now });
  const journal = createJournal({ store, now });

  /** A public account gets a page address that follows its name; old ones keep redirecting. */
  async function withHandle(user) {
    if (!user.isPublic) return user;
    const handle = await handles.assign(user);
    return handle === user.handle ? user : users.setHandle(user.id, handle);
  }

  /** Journal dates come from the app as seconds since 2001 (Apple's reference date), or ISO text. */
  const APPLE_EPOCH_MS = Date.UTC(2001, 0, 1);
  const journalTime = (value) => {
    if (typeof value === 'number' && Number.isFinite(value)) return value < 1e11 ? APPLE_EPOCH_MS + value * 1000 : value;
    const parsed = Date.parse(value);
    return Number.isFinite(parsed) ? parsed : null;
  };
  const placeOf = (p) => (p && p.id != null ? { placeId: String(p.id), name: String(p.name || ''), city: p.city || null, region: p.region || null } : null);
  const MAX_PAGE_CHECKINS = 500;
  const PAGE_REPORT_REASONS = new Set(['spam', 'offensive', 'impersonation', 'personal-info', 'other']);
  const DAY_MS = 86_400_000;

  /**
   * The public page: name, picture and only the sections its owner turned on. Check-ins never
   * include notes; one hidden in the journal is left out, and with Wait a Day a check-in shows
   * up only a day after it happened.
   */
  async function page(user) {
    const settings = pageSettings(user);
    const out = { handle: user.handle, id: user.id, name: user.displayName || user.alias, alias: user.alias,
      avatarUrl: await avatarUrl(user), memberSince: user.createdAt,
      sections: { checkIns: settings.checkIns, awards: settings.awards, posts: settings.posts, baseCamp: settings.baseCamp } };
    const items = settings.checkIns || settings.baseCamp ? await journal.all(user.id) : [];
    if (settings.awards) out.awards = user.awards || [];
    if (settings.baseCamp) {
      const camp = items.find((i) => i.key === 'basecamp');
      try { out.baseCamp = camp ? placeOf(JSON.parse(camp.payload)) : null; } catch { out.baseCamp = null; }
    }
    if (settings.checkIns) {
      const cutoff = settings.waitADay ? now() - DAY_MS : Infinity;
      const list = [];
      for (const item of items) {
        if (!item.key.startsWith('visit:')) continue;
        let visit;
        try { visit = JSON.parse(item.payload); } catch { continue; }
        const at = journalTime(visit.visitedAt), place = placeOf(visit.place);
        if (!place || at === null || at > cutoff || visit.hideFromPage === true) continue;
        list.push({ ...place, type: typeof visit.type === 'string' ? visit.type : null, at });
      }
      out.checkIns = list.sort((a, b) => b.at - a.at).slice(0, MAX_PAGE_CHECKINS);
    }
    if (settings.posts && photos) out.posts = await posts.byAuthor(user);
    return out;
  }

  async function signedIn(event) {
    const auth = await sessions.authenticate(bearer(event));
    const user = await users.get(auth.userId);
    if (!user || user.deletion) throw new HttpError(401, 'unauthorized');
    return { ...auth, user };
  }

  const routes = {
    'GET /v1/health': async () => ({ ok: true }),

    // Sign in with Apple. The app sends Apple's identity token and, when it has one, the
    // authorization code, which is exchanged for the Apple refresh token used to revoke access later.
    'POST /v1/session': async (event) => {
      const body = readBody(event);
      const platform = body.platform === 'web' ? 'web' : 'ios';
      const identity = await apple.verifyIdentityToken(body.identityToken, { nonce: body.nonce });
      // Apple is asked for no email; an address is only ever one the person adds and confirms.
      let { user, created } = await users.forApple(identity.sub);
      if (user.deletion) user = await users.cancelDeletion(user);
      if (body.authorizationCode) {
        // The web code exchange must name the return URL the sign-in used: the beta or the live site.
        const redirectUri = platform === 'web'
          ? (WEB_RETURN_URLS.includes(body.redirectUri) ? body.redirectUri : WEB_RETURN_URLS[0]) : undefined;
        const appleRefresh = await apple.exchangeCode(body.authorizationCode, identity.audience, redirectUri).catch(() => null);
        if (appleRefresh) await store.put({ pk: `USER#${user.id}`, sk: 'APPLETOKEN', token: appleRefresh, clientId: identity.audience });
      }
      const tokens = await sessions.issue(user, platform);
      return { status: created ? 201 : 200, body: { ...tokens, user: await mine(user), created } };
    },
    'POST /v1/session/refresh': async (event) => {
      const body = readBody(event);
      return sessions.refresh(body.refreshToken, users.get);
    },
    'DELETE /v1/session': async (event) => {
      const auth = await signedIn(event);
      await devices.removeForSession(auth.userId, auth.sessionId);
      await sessions.revoke(auth.sessionId, auth.userId);
      return { status: 204 };
    },

    // An account made public before page addresses existed gets its address on the next read.
    'GET /v1/me': async (event) => mine(await withHandle((await signedIn(event)).user)),
    'PATCH /v1/me': async (event) => {
      const auth = await signedIn(event);
      return mine(await withHandle(await users.update(auth.userId, readBody(event))));
    },
    // Apple requires in-app account deletion. Content is hidden and every session ends now;
    // everything is permanently deleted after 30 days unless the person signs in again.
    'DELETE /v1/me': async (event) => {
      const auth = await signedIn(event);
      const user = await users.requestDeletion(auth.userId);
      const appleToken = await store.get(`USER#${auth.userId}`, 'APPLETOKEN');
      if (appleToken) await apple.revoke(appleToken.token, appleToken.clientId).catch((e) => log.warn?.('apple revoke failed', e.message));
      await sessions.revokeAll(auth.userId);
      await devices.removeAll(auth.userId);
      await raise({ type: 'deletion-scheduled', userId: auth.userId });
      return { status: 202, body: await mine(user) };
    },

    // Notifications on this device: which kinds it wants, and Base Camp for new places nearby.
    'POST /v1/me/devices': async (event) => {
      const auth = await signedIn(event);
      return devices.register(auth.user, auth.sessionId, readBody(event));
    },
    // The optional email address: a confirmation link first, then it's the account's.
    'POST /v1/me/email': async (event) => email.request((await signedIn(event)).user, readBody(event)),
    'DELETE /v1/me/email': async (event) => mine(await email.remove((await signedIn(event)).user)),

    // The profile picture: uploaded like a photo, then published under the account. Only a
    // metadata-free copy is kept, and the picture it replaces is deleted.
    'PUT /v1/me/avatar': async (event) => {
      needPhotos();
      const auth = await signedIn(event);
      const { photoKey } = readBody(event);
      if (typeof photoKey !== 'string' || !photoKey.startsWith(`pending/${auth.userId}/`) || photoKey.includes('..')) {
        throw new HttpError(400, 'invalid_photo');
      }
      const size = await photos.size(photoKey);
      if (!size) throw new HttpError(400, 'invalid_photo', 'The photo didn’t finish uploading. Try again.');
      if (size > MAX_PHOTO_BYTES) throw new HttpError(413, 'photo_too_large', 'Photos can be up to 8 MB.');
      const key = `avatars/${auth.userId}/${crypto.randomUUID()}.jpg`;
      try { await photos.publish(photoKey, key); }
      catch (error) {
        // Publishing may have stored the picture before failing; make sure nothing is left behind.
        await discardAvatar(auth.userId, key);
        if (error.code === 'not_jpeg') throw new HttpError(400, 'invalid_photo', 'That photo isn’t a JPEG we can read.');
        throw error;
      }
      let result;
      try { result = await users.setAvatar(auth.userId, key); }
      catch (error) { await discardAvatar(auth.userId, key); throw error; }
      if (result.previous && result.previous !== key) await discardAvatar(auth.userId, result.previous);
      await sweepAvatars(auth.userId);
      return mine(result.user);
    },
    'DELETE /v1/me/avatar': async (event) => {
      const auth = await signedIn(event);
      const { user, previous } = await users.setAvatar(auth.userId, null);
      if (photos) {
        if (previous) await discardAvatar(auth.userId, previous);
        await sweepAvatars(auth.userId);
      }
      return mine(user);
    },
    'POST /v1/email/confirm': async (event) => email.confirm(readBody(event)),

    'GET /v1/journal': async (event) => {
      const auth = await signedIn(event);
      const since = Number(event.queryStringParameters?.since || 0);
      if (!Number.isFinite(since) || since < 0) throw new HttpError(400, 'invalid_cursor');
      return journal.changes(auth.userId, since);
    },
    'POST /v1/journal': async (event) => {
      const auth = await signedIn(event);
      const body = readBody(event);
      return journal.apply(auth.userId, body.changes);
    },

    // Photos and reviews.
    'POST /v1/photos/upload': async (event) => {
      needPhotos();
      return posts.uploadUrl((await signedIn(event)).user, readBody(event));
    },
    'GET /v1/me/posts': async (event) => posts.mine((await signedIn(event)).user),
    'GET /v1/moderation/queue': async (event) => posts.queue((await signedIn(event)).user),
  };

  // Routes with a path parameter, tried in order after the exact routes.
  const ID = '([0-9a-f-]{36})';
  const PLACE = '([A-Za-z0-9_.:-]{1,80})';
  const patterns = [
    ['GET', new RegExp(`^/v1/places/${PLACE}/posts$`), async (event, [placeId]) => {
      needPhotos();
      return posts.forPlace(placeId);
    }],
    ['POST', new RegExp(`^/v1/places/${PLACE}/posts$`), async (event, [placeId]) => {
      needPhotos();
      const { user } = await signedIn(event);
      return { status: 201, body: (await posts.forPlaceAfterCreate(user, placeId, readBody(event))) };
    }],
    ['DELETE', /^\/v1\/me\/devices\/([0-9a-f]{32})$/, async (event, [id]) => {
      const auth = await signedIn(event);
      await devices.remove(auth.userId, id);
      return { status: 204 };
    }],
    ['DELETE', new RegExp(`^/v1/posts/${ID}$`), async (event, [id]) => posts.remove((await signedIn(event)).user, id)],
    ['POST', new RegExp(`^/v1/posts/${ID}/report$`), async (event, [id]) => posts.report((await signedIn(event)).user, id, readBody(event))],
    ['POST', new RegExp(`^/v1/moderation/posts/${ID}$`), async (event, [id]) => posts.decide((await signedIn(event)).user, id, readBody(event))],
    // A profile its owner made public: alias or display name and published awards. Anything else
    // (no such account, private, being deleted) is the same 404, so profiles can't be probed.
    ['GET', new RegExp(`^/v1/profiles/${ID}$`), async (event, [id]) => {
      const user = await users.get(id);
      if (!user || user.deletion || !user.isPublic) throw new HttpError(404, 'not_found');
      return { ...sharedProfile(user), avatarUrl: await avatarUrl(user) };
    }],
    // A public page by its address. An old address answers with the current one, so shared links
    // follow a rename. Anything else (unknown, private, being deleted) is the same 404.
    ['GET', /^\/v1\/u\/([a-z0-9-]{1,48})$/, async (event, [handle]) => {
      const id = await handles.owner(handle);
      const user = id && await users.get(id);
      if (!user || user.deletion || !user.isPublic || !user.handle) throw new HttpError(404, 'not_found');
      if (user.handle !== handle) return { moved: user.handle };
      return page(user);
    }],
    // Reporting a page alerts the moderators. One report per person per page.
    ['POST', /^\/v1\/u\/([a-z0-9-]{1,48})\/report$/, async (event, [handle]) => {
      const { user: reporter } = await signedIn(event);
      const { reason } = readBody(event);
      if (!PAGE_REPORT_REASONS.has(reason)) throw new HttpError(400, 'invalid_reason');
      const id = await handles.owner(handle);
      const user = id && await users.get(id);
      if (!user || user.deletion || !user.isPublic) throw new HttpError(404, 'not_found');
      if (user.id === reporter.id) throw new HttpError(400, 'own_page');
      await store.put({ pk: `USER#${reporter.id}`, sk: `PAGEREPORTREF#${user.id}` });
      if (await store.put({ pk: `USER#${user.id}`, sk: `PAGEREPORT#${reporter.id}`, reason, at: now() }, { ifAbsent: true })) {
        await raise({ type: 'page-reported', userId: user.id, reason });
      }
      return { reported: true };
    }],
  ];

  /** The daily job: permanently deletes accounts whose 30-day window has ended. */
  async function purgeDue() {
    return { purged: await users.purgeDue() };
  }

  async function handle(event) {
    const route = `${event.requestContext?.http?.method} ${event.rawPath}`;
    if (event.requestContext?.http?.method === 'OPTIONS') return json(event, 204);
    let handler = routes[route], params = [];
    if (!handler) {
      const method = event.requestContext?.http?.method;
      for (const [m, re, fn] of patterns) {
        const match = method === m && re.exec(event.rawPath || '');
        if (match) { handler = fn; params = match.slice(1); break; }
      }
    }
    if (!handler) return json(event, 404, { error: 'not_found' });
    try {
      const result = await handler(event, params);
      if (result && typeof result.status === 'number' && ('body' in result || result.status === 204)) {
        return json(event, result.status, result.body);
      }
      return json(event, 200, result);
    } catch (error) {
      if (error instanceof HttpError) return json(event, error.status, { error: error.code, message: error.message !== error.code ? error.message : undefined });
      log.error?.('unhandled', route, error);
      return json(event, 500, { error: 'server_error' });
    }
  }
  handle.purgeDue = purgeDue;
  /** The daily check for places newly open near someone's Base Camp. */
  handle.nearby = async () => notifier.nearby(await fetchCatalog());
  return handle;
}

let ready;
async function production() {
  const { SSMClient, GetParameterCommand } = require('@aws-sdk/client-ssm');
  const { createDynamoStore } = require('./lib/store');
  const ssm = new SSMClient({});
  const param = async (name, optional = false) => {
    try { return (await ssm.send(new GetParameterCommand({ Name: name, WithDecryption: true }))).Parameter.Value; }
    catch (error) { if (optional && error.name === 'ParameterNotFound') return null; throw error; }
  };
  const prefix = process.env.PARAMETER_PREFIX;
  const [secret, privateKey, apnsKey] = await Promise.all([param(`${prefix}/session-secret`),
    param(`${prefix}/apple-private-key`, true), param(`${prefix}/apns-key`, true)]);
  const apple = createApple({
    audiences: [process.env.APPLE_BUNDLE_ID, process.env.APPLE_SERVICES_ID].filter(Boolean),
    teamId: process.env.APPLE_TEAM_ID, keyId: process.env.APPLE_KEY_ID, privateKey,
  });
  const { createS3Photos } = require('./lib/photos');
  const photos = process.env.PHOTOS_BUCKET ? createS3Photos({ bucket: process.env.PHOTOS_BUCKET }) : null;
  // Push needs the APNs key (from the GitHub secret, through Parameter Store); without it, nothing is pushed.
  const { createApns } = require('./lib/apns');
  const apns = apnsKey && process.env.APNS_KEY_ID ? createApns({ keyId: process.env.APNS_KEY_ID, teamId: process.env.APPLE_TEAM_ID,
    key: apnsKey, topic: process.env.APPLE_BUNDLE_ID }) : null;
  const { createSesMailer } = require('./lib/mailer');
  const mailer = process.env.EMAIL_FROM ? createSesMailer({ from: process.env.EMAIL_FROM }) : null;
  const fetchCatalog = async () => {
    const res = await fetch(process.env.CATALOG_URL || 'https://rivspotter.com/api/v1/catalog.json');
    if (!res.ok) throw new Error(`catalog ${res.status}`);
    return res.json();
  };
  return createApp({ store: createDynamoStore(process.env.TABLE_NAME), apple, secret, photos, apns, mailer,
    moderatorEmail: process.env.MODERATOR_EMAIL || null, siteUrl: process.env.SITE_URL || undefined, fetchCatalog });
}

const app = () => (ready ??= production().catch((error) => { ready = undefined; throw error; }));
exports.handler = async (event) => (await app())(event);
exports.purge = async () => {
  const result = await (await app()).purgeDue();
  console.log(JSON.stringify(result));
  return result;
};
exports.nearby = async () => {
  const result = await (await app()).nearby();
  console.log(JSON.stringify(result));
  return result;
};
exports.createApp = createApp;
