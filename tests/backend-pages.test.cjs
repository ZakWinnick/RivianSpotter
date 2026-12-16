'use strict';
// Public pages at /u/<handle>: addresses that follow the name, opt-in sections, Wait a Day.
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { createApp } = require('../backend/src/index.js');
const { createApple } = require('../backend/src/lib/apple.js');
const { createMemoryStore } = require('../backend/src/lib/store.js');
const { createMemoryPhotos } = require('../backend/src/lib/photos.js');
const { slugify } = require('../backend/src/lib/handles.js');

const BUNDLE = 'com.rivianspotter.app';
const { publicKey, privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
const jwk = { ...publicKey.export({ format: 'jwk' }), kid: 'k', alg: 'RS256', use: 'sig' };
const b64 = (v) => Buffer.from(JSON.stringify(v)).toString('base64url');
function appleToken(sub, clock) {
  const now = Math.floor(clock / 1000);
  const input = `${b64({ alg: 'RS256', kid: 'k' })}.${b64({ iss: 'https://appleid.apple.com', aud: BUNDLE, sub, iat: now, exp: now + 600 })}`;
  return `${input}.${crypto.sign('RSA-SHA256', Buffer.from(input), privateKey).toString('base64url')}`;
}
function setup() {
  let clock = Date.UTC(2026, 11, 15, 20);
  const store = createMemoryStore(), photos = createMemoryPhotos(), notices = [];
  const apple = createApple({ audiences: [BUNDLE], fetch: async () => ({ ok: true, json: async () => ({ keys: [jwk] }) }), now: () => clock });
  apple.revoke = async () => true; apple.exchangeCode = async () => null;
  const app = createApp({ store, apple, secret: 'test-secret-'.repeat(4), photos, now: () => clock, notify: async (e) => { notices.push(e); }, log: { error() {}, warn() {} } });
  const call = async (method, path, { body, token } = {}) => {
    const res = await app({ rawPath: path, requestContext: { http: { method } }, headers: token ? { authorization: `Bearer ${token}` } : {},
      body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: res.statusCode, body: res.body ? JSON.parse(res.body) : undefined };
  };
  const person = async (sub) => (await call('POST', '/v1/session', { body: { identityToken: appleToken(sub, clock) } })).body;
  return { store, photos, notices, call, person, tick: (ms) => { clock += ms; }, at: () => clock };
}
const APPLE = Date.UTC(2001, 0, 1);
const visit = (id, place, at, extra = {}) => ({ key: `visit:${id}`, revision: crypto.randomUUID(), updatedAt: at,
  payload: JSON.stringify({ id, place, type: 'space', visitedAt: (at - APPLE) / 1000, note: 'secret note', ...extra }) });

test('handles come from the name, with -2 for a taken one', () => {
  assert.equal(slugify('Zak Winnick'), 'zak-winnick');
  assert.equal(slugify('  Current  Heading! '), 'current-heading');
  assert.equal(slugify('Zoë Ålund'), 'zoe-alund');
});

test('turning the page on gives an address; a second Zak gets -2; a rename moves it and the old one redirects', async () => {
  const { call, person } = setup();
  const a = await person('a'), b = await person('b');
  let me = (await call('PATCH', '/v1/me', { token: a.accessToken, body: { displayName: 'Zak Winnick' } })).body;
  assert.equal(me.handle, null, 'no address while the page is off');
  me = (await call('PATCH', '/v1/me', { token: a.accessToken, body: { isPublic: true } })).body;
  assert.equal(me.handle, 'zak-winnick');
  assert.deepEqual(me.page, { checkIns: false, awards: false, posts: false, baseCamp: false, waitADay: false });
  const other = (await call('PATCH', '/v1/me', { token: b.accessToken, body: { displayName: 'Zak  Winnick', isPublic: true } })).body;
  assert.equal(other.handle, 'zak-winnick-2');
  const renamed = (await call('PATCH', '/v1/me', { token: a.accessToken, body: { displayName: 'Current Heading' } })).body;
  assert.equal(renamed.handle, 'current-heading');
  assert.deepEqual((await call('GET', '/v1/u/zak-winnick')).body, { moved: 'current-heading' });
  // The old address stays this account's: switching back reuses it, and no one else can take it.
  const third = await person('c');
  assert.equal((await call('PATCH', '/v1/me', { token: third.accessToken, body: { displayName: 'Zak Winnick', isPublic: true } })).body.handle, 'zak-winnick-3');
  assert.equal((await call('PATCH', '/v1/me', { token: a.accessToken, body: { displayName: 'Zak Winnick' } })).body.handle, 'zak-winnick');
});

test('a page shows only the name and picture until sections are turned on; private and unknown are 404', async () => {
  const { call, person } = setup();
  const a = await person('a');
  assert.equal((await call('GET', '/v1/u/nobody-here')).status, 404);
  await call('PATCH', '/v1/me', { token: a.accessToken, body: { displayName: 'Trail Zak', isPublic: true,
    awards: [{ id: 'first-stop', earnedAt: Date.UTC(2026, 9, 15) }] } });
  const page = (await call('GET', '/v1/u/trail-zak')).body;
  assert.equal(page.name, 'Trail Zak');
  assert.deepEqual(page.sections, { checkIns: false, awards: false, posts: false, baseCamp: false });
  for (const hidden of ['awards', 'checkIns', 'posts', 'baseCamp']) assert.equal(hidden in page, false);
  // The tap-to-profile view follows the same switch for awards.
  const profile = (await call('GET', `/v1/profiles/${page.id}`)).body;
  assert.deepEqual(profile.awards, []);
  assert.equal(profile.handle, 'trail-zak');
  await call('PATCH', '/v1/me', { token: a.accessToken, body: { page: { awards: true } } });
  assert.equal((await call('GET', '/v1/u/trail-zak')).body.awards.length, 1);
  await call('PATCH', '/v1/me', { token: a.accessToken, body: { isPublic: false } });
  assert.equal((await call('GET', '/v1/u/trail-zak')).status, 404);
  assert.equal((await call('PATCH', '/v1/me', { token: a.accessToken, body: { page: { notes: true } } })).status, 400);
});

test('check-ins: no notes, hidden ones left out, Wait a Day holds back the last day; Base Camp links its place', async () => {
  const { call, person, at } = setup();
  const a = await person('a');
  await call('PATCH', '/v1/me', { token: a.accessToken, body: { displayName: 'Trail Zak', isPublic: true,
    page: { checkIns: true, baseCamp: true } } });
  const pa = { id: 41, name: 'Palo Alto', city: 'Palo Alto', region: 'CA' }, yo = { id: 7, name: 'Yosemite Outpost', city: 'Groveland', region: 'CA' };
  const ids = [crypto.randomUUID(), crypto.randomUUID(), crypto.randomUUID()];
  await call('POST', '/v1/journal', { token: a.accessToken, body: { changes: [
    visit(ids[0], pa, at() - 3 * 86_400_000),
    visit(ids[1], yo, at() - 2 * 3_600_000),
    visit(ids[2], yo, at() - 5 * 86_400_000, { hideFromPage: true }),
    { key: 'basecamp', revision: crypto.randomUUID(), updatedAt: at(), payload: JSON.stringify(pa) },
  ] } });
  let page = (await call('GET', '/v1/u/trail-zak')).body;
  assert.deepEqual(page.checkIns.map((c) => c.placeId), ['7', '41'], 'the hidden one never shows');
  assert.equal(page.checkIns[1].at, at() - 3 * 86_400_000);
  assert.equal(JSON.stringify(page).includes('secret note'), false);
  assert.deepEqual(page.baseCamp, { placeId: '41', name: 'Palo Alto', city: 'Palo Alto', region: 'CA' });
  // Wait a Day is opt-in: turned on, today's visit is held back until tomorrow.
  await call('PATCH', '/v1/me', { token: a.accessToken, body: { page: { waitADay: true } } });
  page = (await call('GET', '/v1/u/trail-zak')).body;
  assert.deepEqual(page.checkIns.map((c) => c.placeId), ['41']);
});

test('posts on the page are the live ones, without author details', async () => {
  const { call, person, tick } = setup();
  const a = await person('a');
  await call('PATCH', '/v1/me', { token: a.accessToken, body: { displayName: 'Trail Zak', isPublic: true, page: { posts: true } } });
  await call('POST', '/v1/places/41/posts', { token: a.accessToken, body: { kind: 'review', text: 'Quiet on a Saturday morning.' } });
  tick(1000);
  const gone = (await call('POST', '/v1/places/7/posts', { token: a.accessToken, body: { kind: 'review', text: 'Removed later.' } })).body;
  await call('DELETE', `/v1/posts/${gone.id}`, { token: a.accessToken });
  const page = (await call('GET', '/v1/u/trail-zak')).body;
  assert.deepEqual(page.posts.map((p) => p.text), ['Quiet on a Saturday morning.']);
  assert.equal('author' in page.posts[0], false);
});

test('a purged account releases its addresses', async () => {
  const { call, person, tick, store } = setup();
  const a = await person('a');
  await call('PATCH', '/v1/me', { token: a.accessToken, body: { displayName: 'Trail Zak', isPublic: true } });
  await call('PATCH', '/v1/me', { token: a.accessToken, body: { displayName: 'Other Name' } });
  await call('DELETE', '/v1/me', { token: a.accessToken });
  tick(31 * 86_400_000);
  // Signing in again past the 30 days purges the old account first.
  await person('a');
  assert.equal(await store.get('HANDLE#trail-zak', 'USER'), null);
  assert.equal(await store.get('HANDLE#other-name', 'USER'), null);
});

test('a page can be reported once per person, never by its owner', async () => {
  const { call, person, notices } = setup();
  const a = await person('a'), b = await person('b');
  await call('PATCH', '/v1/me', { token: a.accessToken, body: { displayName: 'Trail Zak', isPublic: true } });
  assert.equal((await call('POST', '/v1/u/trail-zak/report', { body: { reason: 'spam' } })).status, 401);
  assert.equal((await call('POST', '/v1/u/trail-zak/report', { token: b.accessToken, body: { reason: 'nope' } })).status, 400);
  assert.equal((await call('POST', '/v1/u/trail-zak/report', { token: a.accessToken, body: { reason: 'spam' } })).status, 400);
  assert.equal((await call('POST', '/v1/u/trail-zak/report', { token: b.accessToken, body: { reason: 'offensive' } })).status, 200);
  assert.equal((await call('POST', '/v1/u/trail-zak/report', { token: b.accessToken, body: { reason: 'offensive' } })).status, 200);
  assert.deepEqual(notices.filter((n) => n.type === 'page-reported').map((n) => n.reason), ['offensive'], 'one alert for repeat reports');
  assert.equal((await call('POST', '/v1/u/nobody/report', { token: b.accessToken, body: { reason: 'spam' } })).status, 404);
});

test('a claim interrupted before its purge record is repaired on the next use', async () => {
  const { call, person, store } = setup();
  const a = await person('a');
  const me = (await call('PATCH', '/v1/me', { token: a.accessToken, body: { displayName: 'Trail Zak', isPublic: true } })).body;
  await store.delete(`USER#${me.id}`, 'HANDLEREF#trail-zak');
  await call('GET', '/v1/me', { token: a.accessToken });
  assert.ok(await store.get(`USER#${me.id}`, 'HANDLEREF#trail-zak'));
});

test('when every numbered address is taken, the fallback never takes someone else’s', async () => {
  const { call, person, store } = setup();
  for (let n = 1; n <= 50; n++) await store.put({ pk: `HANDLE#${n === 1 ? 'busy-name' : `busy-name-${n}`}`, sk: 'USER', userId: 'someone' });
  const a = await person('a');
  const me = (await call('PATCH', '/v1/me', { token: a.accessToken, body: { displayName: 'Busy Name', isPublic: true } })).body;
  assert.match(me.handle, /^busy-name-[0-9a-f]{8}$/);
  assert.equal((await store.get('HANDLE#busy-name', 'USER')).userId, 'someone');
});

test('older live posts still show after many removed ones', async () => {
  const { call, person, store, tick } = setup();
  const a = await person('a');
  const me = (await call('PATCH', '/v1/me', { token: a.accessToken, body: { displayName: 'Trail Zak', isPublic: true, page: { posts: true } } })).body;
  await call('POST', '/v1/places/41/posts', { token: a.accessToken, body: { kind: 'review', text: 'Still here.' } });
  // 210 newer posts that were removed, written straight to the store.
  for (let i = 0; i < 210; i++) {
    tick(10);
    const id = require('node:crypto').randomUUID();
    await store.put({ pk: `POST#${id}`, sk: 'POST', post: { id, placeId: '41', userId: me.id, kind: 'review', text: 'x', status: 'removed', createdAt: Date.now() + i }, version: 0 });
    await store.put({ pk: `USER#${me.id}`, sk: `POSTREF#${id}`, postId: id, createdAt: Date.UTC(2027, 0, 1) + i });
  }
  assert.deepEqual((await call('GET', '/v1/u/trail-zak')).body.posts.map((p) => p.text), ['Still here.']);
});
