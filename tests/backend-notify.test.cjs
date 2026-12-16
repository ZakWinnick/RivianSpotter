// Notifications: devices, push for each event, the optional email address, and new places near
// Base Camp.
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { createApp } = require('../backend/src/index.js');
const { createApple } = require('../backend/src/lib/apple.js');
const { createMemoryStore } = require('../backend/src/lib/store.js');
const { createMemoryPhotos } = require('../backend/src/lib/photos.js');
const { createApns, createMemoryApns } = require('../backend/src/lib/apns.js');
const { createMemoryMailer } = require('../backend/src/lib/mailer.js');
const { miles } = require('../backend/src/lib/notify.js');

const BUNDLE = 'com.rivianspotter.app';
const { publicKey, privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
const jwk = { ...publicKey.export({ format: 'jwk' }), kid: 'k', alg: 'RS256', use: 'sig' };
const b64 = (v) => Buffer.from(JSON.stringify(v)).toString('base64url');
function appleToken(sub, clock) {
  const now = Math.floor(clock / 1000);
  const input = `${b64({ alg: 'RS256', kid: 'k' })}.${b64({ iss: 'https://appleid.apple.com', aud: BUNDLE, sub, iat: now, exp: now + 600 })}`;
  return `${input}.${crypto.sign('RSA-SHA256', Buffer.from(input), privateKey).toString('base64url')}`;
}
const token = (n) => String(n).repeat(64).slice(0, 64);
const SCOTTSDALE = { latitude: 33.6247, longitude: -111.9256 };

function setup({ catalog = { places: [] } } = {}) {
  let clock = Date.UTC(2026, 11, 16, 18);
  const store = createMemoryStore(), photos = createMemoryPhotos(), apns = createMemoryApns(), mailer = createMemoryMailer();
  const apple = createApple({ audiences: [BUNDLE], fetch: async () => ({ ok: true, json: async () => ({ keys: [jwk] }) }), now: () => clock });
  apple.revoke = async () => true; apple.exchangeCode = async () => null;
  const state = { catalog };
  const app = createApp({ store, apple, secret: 'test-secret-'.repeat(4), photos, apns, mailer, moderatorEmail: 'mod@example.test',
    siteUrl: 'https://beta.test', fetchCatalog: async () => state.catalog, now: () => clock, log: { error() {}, warn() {} } });
  const call = async (method, path, { body, token: auth } = {}) => {
    const res = await app({ rawPath: path, requestContext: { http: { method } }, headers: auth ? { authorization: `Bearer ${auth}` } : {},
      body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: res.statusCode, body: res.body ? JSON.parse(res.body) : undefined };
  };
  const person = async (sub) => (await call('POST', '/v1/session', { body: { identityToken: appleToken(sub, clock) } })).body;
  const moderator = async (sub) => {
    const p = await person(sub);
    const profile = await store.get(`USER#${p.user.id}`, 'PROFILE');
    profile.user.roles = ['moderator']; await store.put(profile);
    await store.put({ pk: 'ROLE#moderator', sk: `USER#${p.user.id}`, userId: p.user.id });
    return p;
  };
  return { app, store, photos, apns, mailer, state, call, person, moderator, tick: (ms) => { clock += ms; } };
}

test('the APNs provider token is an ES256 JWT for the team and key', () => {
  const { privateKey: ec, publicKey: ecPublic } = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const apns = createApns({ keyId: 'ABC123DEFG', teamId: '9KV4L2R733', key: ec.export({ type: 'pkcs8', format: 'pem' }), topic: BUNDLE, now: () => 1_765_900_000_000 });
  const [h, p, s] = apns.token().split('.');
  assert.deepEqual(JSON.parse(Buffer.from(h, 'base64url')), { alg: 'ES256', kid: 'ABC123DEFG' });
  assert.deepEqual(JSON.parse(Buffer.from(p, 'base64url')), { iss: '9KV4L2R733', iat: 1_765_900_000 });
  assert.ok(crypto.verify('sha256', Buffer.from(`${h}.${p}`), { key: ecPublic, dsaEncoding: 'ieee-p1363' }, Buffer.from(s, 'base64url')));
  assert.equal(apns.token(), `${h}.${p}.${s}`, 'reused while fresh');
});

test('a device registers its notification choices; Base Camp is rounded and needed for nearby', async () => {
  const { call, person, store } = setup();
  const a = await person('a');
  assert.equal((await call('POST', '/v1/me/devices', { token: a.accessToken, body: { token: 'nope' } })).status, 400);
  assert.equal((await call('POST', '/v1/me/devices', { token: a.accessToken, body: { token: token(1), topics: { nearby: true } } })).status, 400);
  const reg = await call('POST', '/v1/me/devices', { token: a.accessToken, body: { token: token(1).toUpperCase(), environment: 'sandbox',
    topics: { nearby: true, posts: true, moderation: false, extra: true }, basecamp: { latitude: 33.624712, longitude: -111.925611 } } });
  assert.equal(reg.status, 200);
  assert.deepEqual(reg.body.topics, { nearby: true, posts: true, moderation: false });
  const nearby = await store.query('NEARBY');
  assert.equal(nearby.length, 1);
  assert.deepEqual(nearby[0].basecamp, { latitude: 33.62, longitude: -111.93 });
  assert.equal(nearby[0].environment, 'sandbox');
  // Turning nearby off removes Base Camp from the service.
  await call('POST', '/v1/me/devices', { token: a.accessToken, body: { token: token(1), topics: { posts: true } } });
  assert.equal((await store.query('NEARBY')).length, 0);
  const device = (await store.query(`USER#${a.user.id}`, 'DEVICE#'))[0].device;
  assert.equal(device.basecamp, null);
});

test('a device moves with its token, and leaves on sign-out, removal and account deletion', async () => {
  const { call, person, store } = setup();
  const a = await person('a'), b = await person('b');
  const body = { token: token(2), topics: { posts: true, nearby: true }, basecamp: SCOTTSDALE };
  await call('POST', '/v1/me/devices', { token: a.accessToken, body });
  await call('POST', '/v1/me/devices', { token: b.accessToken, body });
  assert.equal((await store.query(`USER#${a.user.id}`, 'DEVICE#')).length, 0, 'the other account loses it');
  assert.equal((await store.query('NEARBY'))[0].userId, b.user.id);
  const id = (await store.query(`USER#${b.user.id}`, 'DEVICE#'))[0].device.id;
  assert.equal((await call('DELETE', `/v1/me/devices/${id}`, { token: b.accessToken })).status, 204);
  assert.equal((await store.query(`USER#${b.user.id}`, 'DEVICE#')).length, 0);
  assert.equal((await store.query('NEARBY')).length, 0);
  // Signing out stops that device's notifications.
  await call('POST', '/v1/me/devices', { token: b.accessToken, body });
  assert.equal((await call('DELETE', '/v1/session', { token: b.accessToken })).status, 204);
  assert.equal((await store.query(`USER#${b.user.id}`, 'DEVICE#')).length, 0);
  assert.equal((await store.get('DEVICE', id)), null);
  // Deleting the account stops all of them.
  await call('POST', '/v1/me/devices', { token: a.accessToken, body });
  await call('DELETE', '/v1/me', { token: a.accessToken });
  assert.equal((await store.query(`USER#${a.user.id}`, 'DEVICE#')).length, 0);
  assert.equal((await store.query('NEARBY')).length, 0);
});

test('a report reaches moderators’ devices that want it and the moderator inbox', async () => {
  const { call, person, moderator, apns, mailer, photos } = setup();
  const author = await person('author'), reporter = await person('reporter'), mod = await moderator('mod'), other = await moderator('mod2');
  await call('POST', '/v1/me/devices', { token: mod.accessToken, body: { token: token(3), topics: { moderation: true } } });
  await call('POST', '/v1/me/devices', { token: other.accessToken, body: { token: token(4), topics: { moderation: false } } });
  const post = (await call('POST', '/v1/places/41/posts', { token: author.accessToken, body: { kind: 'review', text: 'Spam spam' } })).body;
  await call('POST', `/v1/posts/${post.id}/report`, { token: reporter.accessToken, body: { reason: 'spam' } });
  assert.deepEqual(apns.sent.map((s) => s.device.token), [token(3)]);
  assert.equal(apns.sent[0].payload.aps.alert.title, 'New Report');
  assert.equal(apns.sent[0].payload.route, 'moderation');
  assert.equal(mailer.sent.length, 1);
  assert.equal(mailer.sent[0].to, 'mod@example.test');
  assert.match(mailer.sent[0].text, /A review at place 41:\n\n“Spam spam”/);
  assert.match(mailer.sent[0].text, /https:\/\/beta\.test\/saved\.html#moderation-queue/);
  void photos;
});

test('authors hear when a moderator keeps or removes their post, by push and confirmed email', async () => {
  const { call, person, moderator, apns, mailer, store } = setup();
  const author = await person('author'), reporter = await person('reporter'), mod = await moderator('mod');
  await call('POST', '/v1/me/devices', { token: author.accessToken, body: { token: token(5), topics: { posts: true } } });
  await call('POST', '/v1/me/email', { token: author.accessToken, body: { email: 'author@example.test' } });
  const code = mailer.sent.at(-1).text.match(/code=([A-Za-z0-9_-]+)/)[1];
  assert.equal((await call('POST', '/v1/email/confirm', { body: { code } })).status, 200);
  const make = async (text) => (await call('POST', '/v1/places/41/posts', { token: author.accessToken, body: { kind: 'review', text } })).body;
  const kept = await make('Keep me');
  await call('POST', `/v1/posts/${kept.id}/report`, { token: reporter.accessToken, body: { reason: 'other' } });
  apns.sent.length = 0; mailer.sent.length = 0;
  await call('POST', `/v1/moderation/posts/${kept.id}`, { token: mod.accessToken, body: { action: 'keep' } });
  assert.equal(apns.sent.length, 1);
  assert.equal(apns.sent[0].payload.aps.alert.title, 'Your Post Is Back Up');
  assert.equal(apns.sent[0].payload.placeId, '41');
  assert.deepEqual(mailer.sent.map((m) => [m.to, m.subject]), [['author@example.test', 'Your Post Is Back Up']]);
  // With post emails off and the device's token gone, nothing is sent and the device is forgotten.
  await call('PATCH', '/v1/me', { token: author.accessToken, body: { emailPrefs: { posts: false } } });
  apns.gone.add(token(5));
  const removed = await make('Remove me');
  await call('POST', `/v1/posts/${removed.id}/report`, { token: reporter.accessToken, body: { reason: 'other' } });
  mailer.sent.length = 0;
  await call('POST', `/v1/moderation/posts/${removed.id}`, { token: mod.accessToken, body: { action: 'remove' } });
  assert.equal(apns.sent.at(-1).payload.aps.alert.title, 'Your Post Was Removed');
  assert.equal(mailer.sent.length, 0);
  assert.equal((await store.query(`USER#${author.user.id}`, 'DEVICE#')).length, 0);
});

test('an email address is the account’s only once confirmed, and can be removed', async () => {
  const { call, person, mailer, store, tick } = setup();
  const a = await person('a'), b = await person('b');
  assert.equal((await call('POST', '/v1/me/email', { token: a.accessToken, body: { email: 'not an address' } })).status, 400);
  assert.equal((await call('POST', '/v1/me/email', { token: a.accessToken, body: { email: 'zak@example.test' } })).body.pending, 'zak@example.test');
  assert.equal(mailer.sent[0].subject, 'Confirm Your Email for RivSpotter');
  assert.match(mailer.sent[0].text, /https:\/\/beta\.test\/auth\/email\/\?code=/);
  assert.equal((await call('GET', '/v1/me', { token: a.accessToken })).body.email, null, 'not before it’s confirmed');
  const code = mailer.sent[0].text.match(/code=([A-Za-z0-9_-]+)/)[1];
  assert.equal((await call('POST', '/v1/email/confirm', { body: { code } })).body.email, 'zak@example.test');
  const me = (await call('GET', '/v1/me', { token: a.accessToken })).body;
  assert.equal(me.email, 'zak@example.test');
  assert.deepEqual(me.emailPrefs, { posts: true, account: true });
  assert.equal((await call('POST', '/v1/email/confirm', { body: { code } })).status, 400, 'a link works once');
  // Only the owner sees it.
  await call('PATCH', '/v1/me', { token: a.accessToken, body: { isPublic: true } });
  assert.equal((await call('GET', `/v1/profiles/${a.user.id}`)).body.email, undefined);
  // Links expire after a day, and five a day is the limit.
  await call('POST', '/v1/me/email', { token: b.accessToken, body: { email: 'b@example.test' } });
  const old = mailer.sent.at(-1).text.match(/code=([A-Za-z0-9_-]+)/)[1];
  tick(25 * 3_600_000);
  assert.equal((await call('POST', '/v1/email/confirm', { body: { code: old } })).status, 400);
  const b2 = await person('b'), a2 = await person('a'); // a day later, fresh sessions
  for (let i = 0; i < 5; i++) assert.equal((await call('POST', '/v1/me/email', { token: b2.accessToken, body: { email: 'b@example.test' } })).status, 200);
  assert.equal((await call('POST', '/v1/me/email', { token: b2.accessToken, body: { email: 'b@example.test' } })).status, 429);
  assert.equal((await call('PATCH', '/v1/me', { token: a2.accessToken, body: { emailPrefs: { marketing: true } } })).status, 400);
  assert.equal((await call('DELETE', '/v1/me/email', { token: a2.accessToken })).body.email, null);
  assert.equal((await store.get(`USER#${a.user.id}`, 'PROFILE')).user.email, null);
});

test('deleting an account emails a confirmed address its deletion date', async () => {
  const { call, person, mailer } = setup();
  const a = await person('a');
  await call('POST', '/v1/me/email', { token: a.accessToken, body: { email: 'a@example.test' } });
  const code = mailer.sent[0].text.match(/code=([A-Za-z0-9_-]+)/)[1];
  await call('POST', '/v1/email/confirm', { body: { code } });
  await call('DELETE', '/v1/me', { token: a.accessToken });
  const notice = mailer.sent.at(-1);
  assert.equal(notice.subject, 'Your RivSpotter Account Is Scheduled for Deletion');
  assert.match(notice.text, /permanently deleted on January 15, 2027\./);
});

test('the daily check tells nearby Base Camps about newly open places, once', async () => {
  const place = (id, lat, lng, extra = {}) => ({ id, aliases: [], name: `Place ${id}`, types: ['Space'], status: 'open', listed: true, latitude: lat, longitude: lng, ...extra });
  const { app, call, person, apns, state } = setup({ catalog: { places: [place('1', 33.5, -112)] } });
  const near = await person('near'), far = await person('far');
  await call('POST', '/v1/me/devices', { token: near.accessToken, body: { token: token(6), topics: { nearby: true }, basecamp: SCOTTSDALE } });
  await call('POST', '/v1/me/devices', { token: far.accessToken, body: { token: token(7), topics: { nearby: true }, basecamp: { latitude: 47.6, longitude: -122.3 } } });
  // The first run records what's open without notifying.
  assert.deepEqual(await app.nearby(), { checked: 1, opened: 0, notified: 0, baseline: true });
  state.catalog = { places: [place('1', 33.5, -112), place('2', 33.45, -111.95, { types: ['RAN'], name: 'Tempe, AZ' }),
    place('3', 33.6, -111.9, { status: 'planned' }), place('4', 33.6, -111.9, { types: ['Waypoint'] }), place('5', 35.2, -111.6)] };
  const result = await app.nearby();
  assert.equal(result.opened, 2);
  assert.equal(apns.sent.length, 1);
  assert.equal(apns.sent[0].device.token, token(6));
  assert.equal(apns.sent[0].payload.aps.alert.body, 'Rivian Adventure Network site Tempe, AZ is now open, 12 mi from Base Camp.');
  assert.equal(apns.sent[0].payload.placeId, '2');
  assert.equal((await app.nearby()).notified, 0, 'each place once');
  // A sudden flood of "new" places is a catalog change, not openings.
  state.catalog = { places: Array.from({ length: 30 }, (_, i) => place(`n${i}`, 33.6, -111.9)) };
  assert.equal((await app.nearby()).notified, 1 - 1);
  assert.ok(Math.abs(miles(SCOTTSDALE, { latitude: 33.45, longitude: -111.95 }) - 12.2) < 0.5);
});

test('a late removal from a device’s previous account leaves the new account’s alerts alone', async () => {
  const { call, person, store } = setup();
  const a = await person('a'), b = await person('b');
  const body = { token: token(8), topics: { nearby: true }, basecamp: SCOTTSDALE };
  await call('POST', '/v1/me/devices', { token: a.accessToken, body });
  const id = (await store.query(`USER#${a.user.id}`, 'DEVICE#'))[0].device.id;
  await call('POST', '/v1/me/devices', { token: b.accessToken, body });
  await call('DELETE', `/v1/me/devices/${id}`, { token: a.accessToken });
  assert.equal((await store.query('NEARBY'))[0]?.userId, b.user.id);
  assert.equal((await store.get('DEVICE', id)).userId, b.user.id);
  assert.equal((await store.query(`USER#${b.user.id}`, 'DEVICE#')).length, 1);
});

test('a moderator whose role predates the list joins it when registering a device', async () => {
  const { call, person, store, apns } = setup();
  const m = await person('m'), a = await person('author'), r = await person('reporter');
  const profile = await store.get(`USER#${m.user.id}`, 'PROFILE');
  profile.user.roles = ['moderator']; await store.put(profile);
  await call('POST', '/v1/me/devices', { token: m.accessToken, body: { token: token(9), topics: { moderation: true } } });
  assert.ok(await store.get('ROLE#moderator', `USER#${m.user.id}`));
  const post = await call('POST', '/v1/places/2/posts', { token: a.accessToken, body: { kind: 'review', text: 'Great stop with clean restrooms.' } });
  await call('POST', `/v1/posts/${post.body.id}/report`, { token: r.accessToken, body: { reason: 'spam' } });
  assert.ok(apns.sent.some((s) => s.device.token === token(9)));
});

test('a daily check that fails partway is finished by the next run, without repeats', async () => {
  const place = (id, lat, lng) => ({ id, aliases: [], name: `Place ${id}`, types: ['Space'], status: 'open', listed: true, latitude: lat, longitude: lng });
  const { app, call, person, apns, state, store } = setup({ catalog: { places: [place('1', 33.5, -112)] } });
  for (const [n, sub] of [[10, 'x'], [11, 'y'], [12, 'z']]) {
    const p = await person(sub);
    await call('POST', '/v1/me/devices', { token: p.accessToken, body: { token: token(n), topics: { nearby: true }, basecamp: SCOTTSDALE } });
  }
  await app.nearby();
  state.catalog = { places: [place('1', 33.5, -112), place('2', 33.45, -111.95)] };
  const send = apns.send; let calls = 0;
  apns.send = async (...args) => { if (++calls === 2) throw new Error('APNs went away'); return send(...args); };
  await assert.rejects(app.nearby());
  assert.equal(apns.sent.length, 1);
  apns.send = send;
  const second = await app.nearby();
  assert.equal(second.notified, 2);
  assert.equal(new Set(apns.sent.map((s) => s.device.token)).size, 3, 'each device once');
  assert.equal(apns.sent.length, 3);
  assert.equal(await store.get('META', 'NEARBY-PENDING'), null);
  assert.equal((await app.nearby()).notified, 0);
});

test('a slow APNs connection can’t hold a request past its time budget', async () => {
  const { call, person, moderator, apns, mailer, tick } = setup();
  for (const [n, sub] of [[13, 'm1'], [14, 'm2']]) {
    const m = await moderator(sub);
    await call('POST', '/v1/me/devices', { token: m.accessToken, body: { token: token(n), topics: { moderation: true } } });
  }
  const send = apns.send;
  apns.send = async (...args) => { tick(9000); return send(...args); };
  const a = await person('author'), r = await person('reporter');
  const post = (await call('POST', '/v1/places/41/posts', { token: a.accessToken, body: { kind: 'review', text: 'Spam spam' } })).body;
  const report = await call('POST', `/v1/posts/${post.id}/report`, { token: r.accessToken, body: { reason: 'spam' } });
  assert.ok(report.status < 300);
  assert.equal(apns.sent.length, 1, 'the second push is skipped once the budget is spent');
  assert.equal(mailer.sent.length, 1, 'the moderator inbox still hears');
});

test('a nearby alert Apple refuses for now is retried the next day, for up to three days', async () => {
  const place = (id) => ({ id, aliases: [], name: `Place ${id}`, types: ['Space'], status: 'open', listed: true, latitude: 33.5, longitude: -112 });
  const { app, call, person, apns, state, store, tick } = setup({ catalog: { places: [place('1')] } });
  const p = await person('x');
  await call('POST', '/v1/me/devices', { token: p.accessToken, body: { token: token(15), topics: { nearby: true }, basecamp: SCOTTSDALE } });
  await app.nearby();
  state.catalog = { places: [place('1'), place('2')] };
  const send = apns.send;
  apns.send = async () => ({ ok: false, gone: false, status: 503, reason: 'ServiceUnavailable' });
  assert.equal((await app.nearby()).notified, 0);
  assert.ok(await store.get('META', 'NEARBY-PENDING'), 'kept for the next run');
  apns.send = send;
  assert.equal((await app.nearby()).notified, 1);
  assert.equal(await store.get('META', 'NEARBY-PENDING'), null);
  // An outage longer than three days drops the old openings.
  state.catalog = { places: [place('1'), place('2'), place('3')] };
  apns.send = async () => ({ ok: false, gone: false, status: 503, reason: 'ServiceUnavailable' });
  await app.nearby();
  tick(4 * 86_400_000);
  await app.nearby();
  assert.equal(await store.get('META', 'NEARBY-PENDING'), null);
});

test('only the device’s current account sends to it, even after overlapping registrations', async () => {
  const { call, person, store, moderator, apns } = setup();
  const a = await person('a'), b = await person('b');
  const body = { token: token(16), topics: { posts: true } };
  await call('POST', '/v1/me/devices', { token: a.accessToken, body });
  await call('POST', '/v1/me/devices', { token: b.accessToken, body });
  // An overlapping registration left a's copy behind.
  const copy = (await store.query(`USER#${b.user.id}`, 'DEVICE#'))[0];
  await store.put({ ...copy, pk: `USER#${a.user.id}` });
  const m = await moderator('m');
  const post = (await call('POST', '/v1/places/41/posts', { token: a.accessToken, body: { kind: 'review', text: 'Spam spam' } })).body;
  await call('POST', `/v1/posts/${post.id}/report`, { token: b.accessToken, body: { reason: 'spam' } });
  await call('POST', `/v1/moderation/posts/${post.id}`, { token: m.accessToken, body: { action: 'remove' } });
  assert.equal(apns.sent.filter((s) => s.device.token === token(16)).length, 0);
  assert.equal((await store.query(`USER#${a.user.id}`, 'DEVICE#')).length, 0, 'the stale copy is cleaned up');
});

test('each day’s openings get their own cap and their own three days', async () => {
  const place = (id, lat = 33.5) => ({ id, aliases: [], name: `Place ${id}`, types: ['Space'], status: 'open', listed: true, latitude: lat, longitude: -112 });
  const { app, call, person, apns, state, store, tick } = setup({ catalog: { places: [place('0')] } });
  const good = await person('good'), stuck = await person('stuck');
  await call('POST', '/v1/me/devices', { token: good.accessToken, body: { token: token(17), topics: { nearby: true }, basecamp: SCOTTSDALE } });
  await call('POST', '/v1/me/devices', { token: stuck.accessToken, body: { token: token(18), topics: { nearby: true }, basecamp: SCOTTSDALE } });
  await app.nearby();
  const send = apns.send;
  apns.send = async (device, payload) => device.token === token(18) ? { ok: false, gone: false, status: 503 } : send(device, payload);
  state.catalog = { places: [place('0'), place('1'), place('2'), place('3')] };
  assert.equal((await app.nearby()).notified, 3);
  tick(2 * 86_400_000);
  state.catalog = { places: [...state.catalog.places, place('4')] };
  assert.equal((await app.nearby()).notified, 1, 'the next day’s opening reaches the device that already had three');
  tick(2 * 86_400_000);
  // Day one's openings have expired; day two's still has a day to go.
  const pending = await store.get('META', 'NEARBY-PENDING');
  await app.nearby();
  assert.deepEqual((await store.get('META', 'NEARBY-PENDING')).places.map((p) => p.id), ['4']);
  assert.ok(pending);
  tick(2 * 86_400_000);
  await app.nearby();
  assert.equal(await store.get('META', 'NEARBY-PENDING'), null);
});

test('a queued opening is checked against today’s catalog before it’s sent', async () => {
  const place = (id, extra = {}) => ({ id, aliases: [], name: `Place ${id}`, types: ['Space'], status: 'open', listed: true, latitude: 33.5, longitude: -112, ...extra });
  const { app, call, person, apns, state } = setup({ catalog: { places: [place('0')] } });
  const p = await person('x');
  await call('POST', '/v1/me/devices', { token: p.accessToken, body: { token: token(19), topics: { nearby: true }, basecamp: SCOTTSDALE } });
  await app.nearby();
  const send = apns.send;
  apns.send = async () => ({ ok: false, gone: false, status: 503 });
  state.catalog = { places: [place('0'), place('1'), place('2')] };
  await app.nearby();
  apns.send = send;
  state.catalog = { places: [place('0'), place('1', { status: 'planned', listed: false }), place('2', { name: 'Renamed' })] };
  assert.equal((await app.nearby()).notified, 1);
  assert.deepEqual(apns.sent.map((s) => s.payload.placeId), ['2']);
  assert.match(apns.sent[0].payload.aps.alert.body, /Renamed/);
});

test('devices that keep timing out can’t keep the rest from being tried', async () => {
  const place = (id) => ({ id, aliases: [], name: `Place ${id}`, types: ['Space'], status: 'open', listed: true, latitude: 33.5, longitude: -112 });
  const { app, call, person, apns, state, store, tick } = setup({ catalog: { places: [place('0')] } });
  for (const [n, sub] of [[20, 'p'], [21, 'q'], [22, 'r']]) {
    const p = await person(sub);
    await call('POST', '/v1/me/devices', { token: p.accessToken, body: { token: token(n), topics: { nearby: true }, basecamp: SCOTTSDALE } });
  }
  await app.nearby();
  const order = (await store.query('NEARBY')).map((e) => e.token);
  const slow = new Set(order.slice(0, 2));
  const send = apns.send;
  apns.send = async (device, payload) => {
    if (slow.has(device.token)) { tick(50_000); return { ok: false, gone: false, status: 0, reason: 'timeout' }; }
    return send(device, payload);
  };
  state.catalog = { places: [place('0'), place('1')] };
  assert.equal((await app.nearby()).notified, 0, 'the run ran out of time on the slow devices');
  assert.equal((await app.nearby()).notified, 1, 'the next run starts with the device it hadn’t reached');
  assert.equal(apns.sent[0].device.token, order[2]);
});

test('a nearby entry left naming a device’s previous account is rebuilt for its owner', async () => {
  const place = (id) => ({ id, aliases: [], name: `Place ${id}`, types: ['Space'], status: 'open', listed: true, latitude: 33.5, longitude: -112 });
  const { app, call, person, apns, state, store } = setup({ catalog: { places: [place('0')] } });
  const a = await person('a'), b = await person('b');
  const body = { token: token(23), topics: { nearby: true }, basecamp: SCOTTSDALE };
  await call('POST', '/v1/me/devices', { token: b.accessToken, body });
  // An overlapping registration from a finished last and left the shared entry naming a.
  const entry = (await store.query('NEARBY'))[0];
  await store.put({ ...entry, userId: a.user.id });
  await app.nearby();
  state.catalog = { places: [place('0'), place('1')] };
  assert.equal((await app.nearby()).notified, 1);
  assert.equal((await store.query('NEARBY'))[0].userId, b.user.id);
  assert.equal(apns.sent[0].device.token, token(23));
});
