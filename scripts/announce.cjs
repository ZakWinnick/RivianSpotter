#!/usr/bin/env node
'use strict';
// Posts new locations to @RivianSpotter on X through Buffer, and emails the daily digest through
// AgentMail. Runs in GitHub Actions after a successful refresh (.github/workflows/announce.yml).
//
// Source of truth: the public update feed (data/location-updates.json), which only a successful
// refresh writes. The ledger (ops/announcements.json) records what has gone out, so nothing is
// announced twice. It holds no message bodies or private delivery evidence.
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const LEDGER = path.join(ROOT, 'ops/announcements.json');
const SITE = 'https://app.rivspotter.com';
const BUFFER_API = 'https://api.buffer.com';
const BUFFER_ORGANIZATION = '691bf8adebdc2e7720802129';
const BUFFER_CHANNEL = '6ad78e99778b240e2f6b4021';
const AGENTMAIL_API = 'https://api.agentmail.to/v0';
const SENDER = 'digest@rivianspotter.com';
const RECIPIENT = 'zak@winnick.io';
const EMAIL_FROM_HOUR = 5; // The digest goes out after the first successful refresh from 5 AM Pacific.

const read = file => JSON.parse(fs.readFileSync(file, 'utf8'));
const write = (file, value) => fs.writeFileSync(file, JSON.stringify(value, null, 2) + '\n');
const clean = value => String(value || '').replace(/\s+/g, ' ').trim();
const pacific = (date = new Date(), options = {}) => new Intl.DateTimeFormat('en-CA', {timeZone: 'America/Los_Angeles', ...options}).format(date);
const pacificDate = (date = new Date()) => pacific(date, {year: 'numeric', month: '2-digit', day: '2-digit'});
const pacificHour = (date = new Date()) => Number(pacific(date, {hour: 'numeric', hourCycle: 'h23'}));
const dateLabel = date => new Intl.DateTimeFormat('en-US', {month: 'long', day: 'numeric', timeZone: 'UTC'}).format(new Date(date + 'T12:00:00Z'));
// X counts every character outside ASCII as two; count conservatively and keep URLs whole.
const weight = text => [...text].reduce((n, c) => n + (c.codePointAt(0) > 127 ? 2 : 1), 0);

// ---------- What to announce ----------

const KINDS = {'now-active': 'opened', 'coming-soon': 'coming-soon', added: 'new-listing'};
const SERVICE_DEMO = /service\s*(?:\+|and)\s*demo center/i;
function typeOf(entry) {
  if (entry.type === 'Demo Center' && SERVICE_DEMO.test(entry.name)) return 'Service and Demo Center';
  return entry.type;
}
function place(entry) {
  const city = clean(entry.city), region = clean(entry.region);
  const name = clean(entry.name).replace(/ - (?:Service (?:\+ |and )?Demo Center|Service Center|Demo Center)$/i, '');
  if (!name || name === city || name === `${city}, ${region}`) return [city, region].filter(Boolean).join(', ');
  if (region && name.includes(', ' + region)) return name;
  const locality = [city, region].filter(Boolean).join(', ');
  return locality ? `${name} (${locality})` : name;
}
// Feed entries since the ledger's cutoff that are not yet announced, oldest first. A location that
// is no longer listed, or whose state moved on (a coming-soon site that has since opened), is skipped.
function candidates(feed, ledger, current) {
  const posted = new Set(ledger.x.posted.map(p => `${p.locationId}:${p.kind}`));
  const byId = new Map(current.map(p => [String(p.id), p]));
  const seen = new Set(), out = [];
  const days = [...feed.days].filter(d => d.date > ledger.x.since).sort((a, b) => a.date.localeCompare(b.date));
  for (const day of days) for (const entry of day.entries) {
    const kind = KINDS[entry.kind];
    if (!kind) continue;
    const key = `${entry.locationId}:${kind}`;
    if (posted.has(key) || seen.has(key)) continue;
    const now = byId.get(String(entry.locationId));
    if (!now || now.listed === false) continue;
    if (kind === 'coming-soon' && now.status !== 'planned') continue;
    if (kind !== 'coming-soon' && now.status === 'planned') continue;
    seen.add(key);
    out.push({key, locationId: String(entry.locationId), kind, date: day.date, type: typeOf(entry), place: place(entry),
      name: entry.name, city: entry.city, region: entry.region, url: SITE + entry.url, record: now});
  }
  // Manually queued announcements, for openings the feed did not record (a hand-edited listing).
  for (const queued of ledger.x.queue || []) {
    const key = `${queued.locationId}:${queued.kind}`;
    const now = byId.get(String(queued.locationId));
    if (posted.has(key) || seen.has(key) || !now || now.listed === false || !KINDS[Object.keys(KINDS).find(k => KINDS[k] === queued.kind)]) continue;
    if ((queued.kind === 'coming-soon') !== (now.status === 'planned')) continue;
    seen.add(key);
    const entry = {name: now.name, type: now.type === 'RAN' ? 'Rivian Adventure Network' : now.type, city: now.city, region: now.state};
    out.push({key, locationId: String(queued.locationId), kind: queued.kind, date: null, type: typeOf(entry), place: place(entry),
      name: now.name, city: now.city, region: now.state, url: SITE + `/locations/${now.slug}/`, record: now});
  }
  return out;
}

// ---------- Post text ----------

const SUBJECTS = {
  'Service and Demo Center': 'A Rivian Service and Demo Center', Space: 'A Rivian Space',
  'Rivian Adventure Network': 'Rivian Adventure Network charging', Waypoint: 'Rivian Waypoint charging',
  'Service Center': 'A Rivian Service Center', 'Demo Center': 'A Rivian Demo Center', Outpost: 'A Rivian Outpost'
};
function single(item) {
  const subject = SUBJECTS[item.type] || `A Rivian ${clean(item.type)}`;
  const where = clean([item.city, item.region].filter(Boolean).join(', ')) || clean(item.name);
  const headline = item.kind === 'coming-soon' ? `${subject} is coming to ${where}.` :
    item.kind === 'opened' ? `${subject} is now open in ${where}.` : `Added to RivSpotter: ${subject} in ${where}.`;
  const r = item.record || {};
  const details = [[r.chargerCount > 0 ? `${r.chargerCount} chargers` : '', r.maxKw > 0 ? `up to ${r.maxKw} kW` : ''].filter(Boolean).join(', '),
    clean(r.roamer?.connectorSummary)].filter(Boolean);
  let text = `${headline}\n\n${item.url}`;
  if (weight(text) > 280) throw Error(`Post needs editorial review: ${item.locationId}`);
  // Never truncate a name or link; optional specs go in only as whole phrases.
  for (const detail of item.kind === 'coming-soon' ? [] : details) {
    const next = text.replace(`\n\n${item.url}`, `\n\n${detail}.\n\n${item.url}`);
    if (weight(next) <= 280) text = next;
  }
  return text;
}
const LABELS = {'coming-soon': 'coming soon', opened: 'now open', 'new-listing': 'added to the map'};
const NAMES = {
  'Rivian Adventure Network': ['Rivian Adventure Network location', 'Rivian Adventure Network locations'],
  Space: ['Space', 'Spaces'], 'Service Center': ['Service Center', 'Service Centers'], 'Demo Center': ['Demo Center', 'Demo Centers'],
  'Service and Demo Center': ['Service and Demo Center', 'Service and Demo Centers'], Outpost: ['Outpost', 'Outposts'],
  Waypoint: ['Waypoint location', 'Waypoint locations']
};
function postText(items) {
  if (!items.length) throw Error('Nothing to post');
  if (items.length === 1) return single(items[0]);
  const groups = Object.keys(LABELS).flatMap(kind => {
    const matching = items.filter(i => i.kind === kind);
    return [...new Set(matching.map(i => i.type))].map(type => ({kind, type, items: matching.filter(i => i.type === type)}));
  });
  const total = g => `${g.items.length} ${(NAMES[g.type] || [`${g.type} location`, `${g.type} locations`])[g.items.length === 1 ? 0 : 1]} ${LABELS[g.kind]}`;
  const compose = lines => `New on RivSpotter\n\n${lines.join('\n')}\n\n${SITE}/updates.html`;
  const named = compose(groups.map(g => `${total(g)}: ${g.items.map(i => i.place).join(' / ')}`));
  if (weight(named) <= 280) return named;
  const counts = compose(groups.map(total));
  if (weight(counts) > 280) throw Error('Summary post needs editorial review');
  return counts;
}

// ---------- Email ----------

const SECTIONS = [['added', 'Added to the map'], ['coming-soon', 'Coming soon'], ['now-active', 'Now active'],
  ['relisted', 'Back on the map'], ['changed', 'Location updates'], ['no-longer-listed', 'No longer on the map']];
/** Entries from `since` through `through`, less any already emailed. `sent` maps a feed day to
 *  the ids emailed from that day: an id names a change, not when it happened, so the same change
 *  on another day still counts. Without `sent` (older ledgers), the `since` day counts as emailed. */
function digestEntries(feed, {since, through, sent}) {
  return feed.days.filter(d => (sent ? d.date >= since : d.date > since) && d.date <= through)
    .map(d => ({date: d.date, entries: d.entries.filter(e => !(sent?.[d.date] || []).includes(e.id))}))
    .filter(d => d.entries.length);
}
/** The part of an update line that names what changed ("Charger update", "Charging prices: Charging"). */
const topic = line => (line.match(/^(Charging prices: [^:]+|[^:]+):/) || [null, line])[1];
/** "Charger update: Offline (previously operational)." -> {value: 'Offline', previous: 'operational'} */
function values(line) {
  const m = line.match(/^(?:Charging prices: [^:]+|[^:]+): (.*) \(previously (.*)\)\.$/);
  return m ? {value: m[1].toLowerCase(), previous: m[2].toLowerCase()} : {};
}
/** A feed day lists its entries by name, not by time. When one topic changed more than once that
 *  day, put the changes in order by following each one's "previously" back to the one before. */
function chain(group, known) {
  const left = [...group], ordered = [];
  while (left.length) {
    const last = ordered.length ? ordered[ordered.length - 1].value : known;
    let i = last === undefined ? -1 : left.findIndex(o => o.previous === last);
    if (i < 0) i = left.findIndex(o => !left.some(p => p !== o && p.value !== undefined && p.value === o.previous));
    ordered.push(...left.splice(Math.max(i, 0), 1));
  }
  return ordered;
}
/** One entry per location and kind: a digest covering several days would otherwise list a place
 *  once per day. Each topic keeps its latest line (and a price keeps its own schedule), noting
 *  when it changed more than once. */
function mergeEntries(days) {
  const merged = new Map();
  for (const day of [...days].sort((a, b) => a.date.localeCompare(b.date))) {
    for (const e of day.entries) {
      const key = `${e.kind}:${e.locationId}`;
      const m = merged.get(key) || {...e, topics: new Map()};
      Object.assign(m, {name: e.name, type: e.type, city: e.city, region: e.region, url: e.url});
      let parent = null;
      for (const line of e.lines) {
        // A pricing schedule belongs to the price line just before it.
        if (/^Current schedule/.test(line) && parent) { parent.schedule = line; continue; }
        const t = topic(line);
        if (!m.topics.has(t)) m.topics.set(t, []);
        parent = {date: day.date, line, schedule: null, ...values(line)};
        m.topics.get(t).push(parent);
      }
      merged.set(key, m);
    }
  }
  return [...merged.values()].map(({topics, ...e}) => ({...e, lines: [...topics.values()].flatMap(all => {
    let known, ordered = [];
    for (const date of [...new Set(all.map(o => o.date))]) {
      ordered.push(...chain(all.filter(o => o.date === date), known));
      known = ordered[ordered.length - 1].value;
    }
    const latest = ordered[ordered.length - 1], times = ordered.length;
    const line = times > 1 ? `${latest.line} Changed ${times === 2 ? 'twice' : `${times} times`} since ${dateLabel(ordered[0].date)}.` : latest.line;
    return latest.schedule ? [line, latest.schedule] : [line];
  })})).sort((a, b) => a.name.localeCompare(b.name));
}
function emailBody(feed, {since, through, sent}) {
  const days = digestEntries(feed, {since, through, sent});
  const entries = mergeEntries(days);
  const lines = ['# RivSpotter', `**Your location update · ${dateLabel(through)}**`, ''];
  const gap = days.length && days.some(d => d.date < through) ? `Changes since ${dateLabel(since)}.` : null;
  if (!entries.length) {
    lines.push('**No location changes.**', `The latest check found no new locations or changes since ${dateLabel(since)}.`);
  } else {
    const count = kind => entries.filter(e => e.kind === kind).length;
    lines.push([count('added') + count('coming-soon') ? `${count('added') + count('coming-soon')} new` : null,
      count('now-active') ? `${count('now-active')} now active` : null, count('relisted') ? `${count('relisted')} back on the map` : null,
      count('changed') ? `${count('changed')} updated` : null, count('no-longer-listed') ? `${count('no-longer-listed')} removed` : null]
      .filter(Boolean).join(' · '), '');
    if (gap) lines.push(gap, '');
    for (const [kind, title] of SECTIONS) {
      const group = entries.filter(e => e.kind === kind);
      if (!group.length) continue;
      lines.push('', `## ${title}`, '');
      for (const e of group) {
        const locality = [e.city, e.region].filter(Boolean).join(', ');
        lines.push(`### ${e.name}`, `${e.type}${locality && !e.name.includes(locality) ? ' · ' + locality : ''}`, '');
        for (const line of e.lines) lines.push(kind === 'changed' ? `- ${line}` : line);
        lines.push('', `[View location](${SITE}${e.url})`, '');
      }
    }
  }
  lines.push('', `[Explore the map](${SITE})`, '', 'RivSpotter · An independent guide to Rivian locations and charging.');
  return lines.join('\n');
}
const emailSubject = date => `Your RivSpotter Update for ${dateLabel(date)}`;

// ---------- Providers ----------

async function buffer(query, variables, key) {
  const response = await fetch(BUFFER_API, {method: 'POST', signal: AbortSignal.timeout(30000),
    headers: {'Content-Type': 'application/json', Authorization: `Bearer ${key}`}, body: JSON.stringify({query, variables})});
  const json = await response.json().catch(() => ({}));
  if (!response.ok || json.errors?.length) throw Error(`Buffer: HTTP ${response.status} ${JSON.stringify(json.errors || json).slice(0, 300)}`);
  return json.data;
}
async function checkChannel(key) {
  const data = await buffer(`query($input: ChannelsInput!) { channels(input: $input) { id name service isDisconnected isLocked } }`,
    {input: {organizationId: BUFFER_ORGANIZATION}}, key);
  const channel = data.channels.find(c => c.id === BUFFER_CHANNEL);
  if (!channel || channel.service !== 'twitter' || channel.isDisconnected) throw Error('The @RivianSpotter X channel is missing or disconnected in Buffer');
  return channel;
}
async function createPost(text, key) {
  const data = await buffer(`mutation($input: CreatePostInput!) { createPost(input: $input) {
    ... on PostActionSuccess { post { id text } } ... on MutationError { message } } }`,
  {input: {channelId: BUFFER_CHANNEL, text, schedulingType: 'automatic', mode: 'addToQueue'}}, key);
  const result = data.createPost;
  if (!result?.post?.id) throw Error(`Buffer did not create the post: ${result?.message || 'no post returned'}`);
  if (result.post.text !== text) throw Error(`Buffer post ${result.post.id} text does not match what was sent`);
  return result.post.id;
}
async function agentmail(pathname, key, init = {}) {
  const response = await fetch(AGENTMAIL_API + pathname, {...init, signal: AbortSignal.timeout(30000),
    headers: {'Content-Type': 'application/json', Authorization: `Bearer ${key}`, ...(init.headers || {})}});
  const json = await response.json().catch(() => ({}));
  if (!response.ok) throw Error(`AgentMail: HTTP ${response.status} ${JSON.stringify(json).slice(0, 300)}`);
  return json;
}
const inbox = encodeURIComponent(SENDER);
async function alreadySent(subject, key) {
  const params = new URLSearchParams({limit: '20'});
  params.append('subject', subject);
  params.append('to', RECIPIENT);
  const list = await agentmail(`/inboxes/${inbox}/messages?${params}`, key);
  return (list.messages || []).find(m => m.subject === subject && (m.labels || []).includes('sent')) || null;
}

// ---------- Run ----------

async function run({dryRun, now = new Date(), env = process.env, log = console.log} = {}) {
  const ledger = read(LEDGER);
  const feed = read(path.join(ROOT, 'data/location-updates.json'));
  const roamer = new Map((read(path.join(ROOT, 'data/roamer.json')).stations || []).map(r => [r.sourceId, r]));
  const current = [...read(path.join(ROOT, 'data/locations.json')),
    ...read(path.join(ROOT, 'data/charging.json')).map(p => ({...p, roamer: roamer.get(p.sourceId) || null}))];
  const live = dryRun || !ledger.enabled;
  if (!ledger.enabled) log('Announcements are switched off in ops/announcements.json; this is a dry run.');
  // A dry run still checks both connections, read-only, when the keys are available.
  if (live && env.BUFFER_API_KEY) log(`Buffer channel OK: ${(await checkChannel(env.BUFFER_API_KEY)).name}.`);
  if (live && env.AGENTMAIL_API_KEY) {
    await agentmail(`/inboxes/${inbox}/messages?limit=1`, env.AGENTMAIL_API_KEY);
    log(`AgentMail inbox OK: ${SENDER}.`);
  }

  // X: one post per successful refresh that found something new.
  const items = candidates(feed, ledger, current);
  if (items.length) {
    const text = postText(items);
    log(`X post for ${items.map(i => `${i.place} (${i.kind})`).join(', ')}:\n---\n${text}\n---`);
    if (!live) {
      if (!env.BUFFER_API_KEY) throw Error('BUFFER_API_KEY is not set');
      await checkChannel(env.BUFFER_API_KEY);
      const postId = await createPost(text, env.BUFFER_API_KEY);
      const at = now.toISOString();
      ledger.x.posted.push(...items.map(i => ({locationId: i.locationId, kind: i.kind, place: i.place, postId, at})));
      write(LEDGER, ledger);
      log(`Queued Buffer post ${postId}.`);
    }
  } else log('Nothing new to post on X.');

  // Email: once per Pacific day, from the first successful refresh at or after 5 AM. Refreshes
  // later that day add to the same feed day, so the ledger keeps the ids already emailed and the
  // next digest picks up the rest.
  const today = pacificDate(now);
  const window = {since: ledger.email.from || ledger.email.lastDate, through: today, sent: ledger.email.sent};
  if (ledger.email.lastDate >= today) log(`Digest for ${today} already sent.`);
  else if (pacificHour(now) < EMAIL_FROM_HOUR) log('Too early for the digest.');
  else {
    const subject = emailSubject(today);
    const text = emailBody(feed, window);
    const html = require('./email-template.cjs').render(text);
    log(`Digest "${subject}" (${text.split('\n').length} lines).`);
    if (!live) {
      if (!env.AGENTMAIL_API_KEY) throw Error('AGENTMAIL_API_KEY is not set');
      const existing = await alreadySent(subject, env.AGENTMAIL_API_KEY);
      if (existing) log(`Already in the sent folder (${existing.message_id}); not sending again.`);
      else {
        const sent = await agentmail(`/inboxes/${inbox}/messages/send`, env.AGENTMAIL_API_KEY,
          {method: 'POST', body: JSON.stringify({to: [RECIPIENT], subject, text, html})});
        if (!sent.message_id) throw Error('AgentMail did not confirm the send');
        log('Digest sent.');
      }
      // Everything on today's feed day has now been emailed; later refreshes today add to it.
      ledger.email = {lastDate: today, from: today,
        sent: {[today]: feed.days.filter(d => d.date === today).flatMap(d => d.entries.map(e => e.id))}};
      write(LEDGER, ledger);
    }
  }
}

module.exports = {candidates, postText, single, emailBody, digestEntries, mergeEntries, emailSubject, weight, pacificDate, pacificHour, run, BUFFER_CHANNEL, SENDER, RECIPIENT};
if (require.main === module) run({dryRun: process.argv.includes('--dry-run')}).catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});
