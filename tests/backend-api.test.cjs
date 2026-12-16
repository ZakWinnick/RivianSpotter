const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { createApp } = require('../backend/src/index.js');
const { createApple } = require('../backend/src/lib/apple.js');
const { createMemoryStore } = require('../backend/src/lib/store.js');
const { SETTLE_MS } = require('../backend/src/lib/journal.js');
const fs = require('node:fs');
const path = require('node:path');

const BUNDLE = 'com.rivianspotter.app', SERVICES = 'com.rivianspotter.web';
const { publicKey, privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
const jwk = { ...publicKey.export({ format: 'jwk' }), kid: 'test-kid', alg: 'RS256', use: 'sig' };
const b64 = (v) => Buffer.from(JSON.stringify(v)).toString('base64url');

function appleToken(claims = {}, { kid = 'test-kid', key = privateKey } = {}) {
  const now = Math.floor(Date.now() / 1000);
  const input = `${b64({ alg: 'RS256', kid })}.${b64({ iss: 'https://appleid.apple.com', aud: BUNDLE, sub: '001234.abc', iat: now, exp: now + 600, ...claims })}`;
  return `${input}.${crypto.sign('RSA-SHA256', Buffer.from(input), key).toString('base64url')}`;
}

function setup({ now = () => Date.now() } = {}) {
  const store = createMemoryStore();
  const revoked = [];
  const fetch = async (url) => {
    assert.equal(url, 'https://appleid.apple.com/auth/keys');
    return { ok: true, json: async () => ({ keys: [jwk] }) };
  };
  const apple = createApple({ audiences: [BUNDLE, SERVICES], fetch, now });
  apple.revoke = async (token) => { revoked.push(token); return true; };
  apple.exchangeCode = async (code) => (code === 'good-code' ? 'apple-refresh-1' : null);
  const app = createApp({ store, apple, secret: 'test-secret-'.repeat(4), now, log: { error() {}, warn() {} } });
  const call = async (method, path, { body, token, query, origin } = {}) => {
    const res = await app({ rawPath: path, requestContext: { http: { method } }, queryStringParameters: query,
      headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...(origin ? { origin } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: res.statusCode, headers: res.headers, body: res.body ? JSON.parse(res.body) : undefined };
  };
  return { store, call, revoked };
}

test('Sign in with Apple creates one account per Apple subject and returns sessions', async () => {
  const { call, store } = setup();
  const first = await call('POST', '/v1/session', { body: { identityToken: appleToken(), authorizationCode: 'good-code' } });
  assert.equal(first.status, 201);
  assert.match(first.body.user.alias, /^Spotter [2-9A-Z]{4}$/);
  assert.equal(first.body.user.isPublic, false);
  assert.equal((await store.get(`USER#${first.body.user.id}`, 'APPLETOKEN')).token, 'apple-refresh-1');
  const again = await call('POST', '/v1/session', { body: { identityToken: appleToken({ aud: SERVICES }), platform: 'web' } });
  assert.equal(again.status, 200);
  assert.equal(again.body.user.id, first.body.user.id);
  const me = await call('GET', '/v1/me', { token: again.body.accessToken });
  assert.equal(me.body.id, first.body.user.id);
  // Apple's address is never kept; the profile shows only an address the person confirmed.
  assert.equal(me.body.email, null);
  const withEmail = await call('POST', '/v1/session', { body: { identityToken: appleToken({ email: 'relay@privaterelay.appleid.com', email_verified: true }) } });
  assert.equal((await store.get(`USER#${withEmail.body.user.id}`, 'PROFILE')).user.email, null);
});

test('Apple tokens with the wrong audience, issuer, signature, nonce or expiry are refused', async () => {
  const { call } = setup();
  const other = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey;
  const bad = [
    appleToken({ aud: 'com.example.other' }),
    appleToken({ iss: 'https://evil.example' }),
    appleToken({ exp: Math.floor(Date.now() / 1000) - 10 }),
    appleToken({}, { key: other }),
    appleToken({}, { kid: 'unknown' }),
    appleToken({ sub: 'bad sub with spaces' }),
    'not-a-token',
  ];
  for (const identityToken of bad) {
    const res = await call('POST', '/v1/session', { body: { identityToken } });
    assert.equal(res.status, 401, identityToken.slice(0, 40));
  }
  const nonce = await call('POST', '/v1/session', { body: { identityToken: appleToken({ nonce: 'abc' }), nonce: 'xyz' } });
  assert.equal(nonce.status, 401);
});

test('refresh tokens rotate, and reusing an old one ends the session', async () => {
  const { call } = setup();
  const signIn = (await call('POST', '/v1/session', { body: { identityToken: appleToken() } })).body;
  const next = await call('POST', '/v1/session/refresh', { body: { refreshToken: signIn.refreshToken } });
  assert.equal(next.status, 200);
  assert.notEqual(next.body.refreshToken, signIn.refreshToken);
  // Someone else uses the previous token: it's accepted once, as if the response had been lost...
  const replay = await call('POST', '/v1/session/refresh', { body: { refreshToken: signIn.refreshToken } });
  assert.equal(replay.status, 200);
  // ...so when the rightful holder then refreshes with the token it did receive, two clients hold
  // the session, and it ends for both.
  assert.equal((await call('POST', '/v1/session/refresh', { body: { refreshToken: next.body.refreshToken } })).status, 401);
  assert.equal((await call('POST', '/v1/session/refresh', { body: { refreshToken: replay.body.refreshToken } })).status, 401);
  assert.equal((await call('GET', '/v1/me', { token: next.body.accessToken })).status, 401);
});

test('a refresh whose response was lost can be retried with the previous token once', async () => {
  const { call } = setup();
  let token = (await call('POST', '/v1/session', { body: { identityToken: appleToken() } })).body.refreshToken;
  // The page reloads mid-refresh: the server rotated, the browser never stored the new token.
  assert.equal((await call('POST', '/v1/session/refresh', { body: { refreshToken: token } })).status, 200);
  const retry = await call('POST', '/v1/session/refresh', { body: { refreshToken: token } });
  assert.equal(retry.status, 200);
  assert.match(retry.body.refreshToken, /\.3\./);
  token = retry.body.refreshToken;
  // Normal use afterwards, and a later lost response recovers again.
  token = (await call('POST', '/v1/session/refresh', { body: { refreshToken: token } })).body.refreshToken;
  assert.equal((await call('POST', '/v1/session/refresh', { body: { refreshToken: token } })).status, 200);
  const again = await call('POST', '/v1/session/refresh', { body: { refreshToken: token } });
  assert.equal(again.status, 200);
  assert.equal((await call('GET', '/v1/me', { token: again.body.accessToken })).status, 200);
});

test('the previous token is accepted only once in a row', async () => {
  const { call } = setup();
  const first = (await call('POST', '/v1/session', { body: { identityToken: appleToken() } })).body.refreshToken;
  assert.equal((await call('POST', '/v1/session/refresh', { body: { refreshToken: first } })).status, 200);
  const retry = (await call('POST', '/v1/session/refresh', { body: { refreshToken: first } })).body;
  assert.equal((await call('POST', '/v1/session/refresh', { body: { refreshToken: first } })).status, 401);
  assert.equal((await call('GET', '/v1/me', { token: retry.accessToken })).status, 401);
});

test('replaying a refresh token from any earlier rotation ends the session', async () => {
  const { call } = setup();
  const first = (await call('POST', '/v1/session', { body: { identityToken: appleToken() } })).body;
  const second = (await call('POST', '/v1/session/refresh', { body: { refreshToken: first.refreshToken } })).body;
  const third = (await call('POST', '/v1/session/refresh', { body: { refreshToken: second.refreshToken } })).body;
  assert.match(third.refreshToken, /\.3\./);
  assert.equal((await call('POST', '/v1/session/refresh', { body: { refreshToken: first.refreshToken } })).status, 401);
  assert.equal((await call('GET', '/v1/me', { token: third.accessToken })).status, 401);
  assert.equal((await call('POST', '/v1/session/refresh', { body: { refreshToken: third.refreshToken } })).status, 401);
});

test('a session kept alive past 60 days is still ended when the account is deleted', async () => {
  let clock = Date.UTC(2026, 11, 14);
  const { call, store } = setup({ now: () => clock });
  const token = () => appleToken({ iat: Math.floor(clock / 1000), exp: Math.floor(clock / 1000) + 600 });
  let s = (await call('POST', '/v1/session', { body: { identityToken: token() } })).body;
  for (let day = 0; day < 4; day++) {
    clock += 30 * 86400000;
    s = (await call('POST', '/v1/session/refresh', { body: { refreshToken: s.refreshToken } })).body;
  }
  const [ref] = await store.query(`USER#${s.user?.id ?? JSON.parse(Buffer.from(s.accessToken.split('.')[1], 'base64url')).sub}`, 'SESSIONREF#');
  assert.ok(ref.expiresAt * 1000 > clock + 59 * 86400000, 'the reference expires with the session');
  assert.equal((await call('DELETE', '/v1/me', { token: s.accessToken })).status, 202);
  assert.equal((await call('POST', '/v1/session/refresh', { body: { refreshToken: s.refreshToken } })).status, 401);
});

test('signing out ends only that session', async () => {
  const { call } = setup();
  const a = (await call('POST', '/v1/session', { body: { identityToken: appleToken() } })).body;
  const b = (await call('POST', '/v1/session', { body: { identityToken: appleToken() } })).body;
  assert.equal((await call('DELETE', '/v1/session', { token: a.accessToken })).status, 204);
  assert.equal((await call('GET', '/v1/me', { token: a.accessToken })).status, 401);
  assert.equal((await call('GET', '/v1/me', { token: b.accessToken })).status, 200);
});

test('display names are checked and privacy is opt-in', async () => {
  const { call } = setup();
  const { accessToken } = (await call('POST', '/v1/session', { body: { identityToken: appleToken() } })).body;
  for (const displayName of ['x', 'a'.repeat(31), 'see https://spam', 'me@example.com']) {
    assert.equal((await call('PATCH', '/v1/me', { token: accessToken, body: { displayName } })).status, 400, displayName);
  }
  const ok = await call('PATCH', '/v1/me', { token: accessToken, body: { displayName: '  Trail   Zak ', isPublic: true } });
  assert.equal(ok.body.displayName, 'Trail Zak');
  assert.equal(ok.body.isPublic, true);
});

const visit = (id, note = '') => JSON.stringify({ id, note, type: 'RAN', visitedAt: 0, place: { id: '18', name: 'San Francisco' } });
const ID1 = '8F1C4A52-6D0B-4E8E-9A3C-1B2D3E4F5A6B', ID2 = '0A1B2C3D-4E5F-4061-8293-A4B5C6D7E8F9';

test('journal sync keeps the newest change, is idempotent and keeps tombstones', async () => {
  let clock = Date.UTC(2026, 11, 14);
  const { call } = setup({ now: () => clock });
  const { accessToken: token } = (await call('POST', '/v1/session', { body: { identityToken: appleToken({ iat: clock / 1000, exp: clock / 1000 + 600 }) } })).body;
  const change = { key: `visit:${ID1}`, revision: 'rev-aaaaaaaa', updatedAt: clock - 1000, payload: visit(ID1, 'first') };
  let res = await call('POST', '/v1/journal', { token, body: { changes: [change] } });
  assert.deepEqual(res.body, { applied: [`visit:${ID1}`], kept: [] });
  // The same change again is a no-op.
  res = await call('POST', '/v1/journal', { token, body: { changes: [change] } });
  assert.deepEqual(res.body, { applied: [], kept: [`visit:${ID1}`] });
  // An older edit from another device loses; a newer one wins.
  res = await call('POST', '/v1/journal', { token, body: { changes: [{ ...change, revision: 'rev-bbbbbbbb', updatedAt: clock - 5000, payload: visit(ID1, 'stale') }] } });
  assert.deepEqual(res.body.kept, [`visit:${ID1}`]);
  clock += 10;
  res = await call('POST', '/v1/journal', { token, body: { changes: [{ ...change, revision: 'rev-cccccccc', updatedAt: clock, deleted: true }] } });
  assert.deepEqual(res.body.applied, [`visit:${ID1}`]);
  clock += SETTLE_MS + 1000; // downloads return changes once they're past the settling margin
  const all = await call('GET', '/v1/journal', { token });
  assert.equal(all.body.items.length, 1);
  assert.equal(all.body.items[0].deleted, true);
  assert.equal(all.body.items[0].payload, null);
  // Only changes after the cursor come back.
  clock += 10;
  await call('POST', '/v1/journal', { token, body: { changes: [{ key: `visit:${ID2}`, revision: 'rev-dddddddd', updatedAt: clock, payload: visit(ID2) }] } });
  clock += SETTLE_MS + 1000;
  const later = await call('GET', '/v1/journal', { token, query: { since: String(all.body.cursor) } });
  assert.ok(later.body.items.some((i) => i.key === `visit:${ID2}`));
  assert.ok(later.body.cursor >= all.body.cursor);
});

test('journal changes are validated before anything is written', async () => {
  const clock = Date.UTC(2026, 11, 14);
  const { call } = setup({ now: () => clock });
  const { accessToken: token } = (await call('POST', '/v1/session', { body: { identityToken: appleToken({ iat: clock / 1000, exp: clock / 1000 + 600 }) } })).body;
  const good = { key: `visit:${ID1}`, revision: 'rev-aaaaaaaa', updatedAt: clock, payload: visit(ID1) };
  const cases = [
    { ...good, key: 'note:anything' },
    { ...good, key: `visit:${ID2}` },
    { ...good, payload: 'not json' },
    { ...good, payload: JSON.stringify({ id: ID1, note: 'x'.repeat(17000) }) },
    { ...good, revision: '!' },
    { ...good, updatedAt: 'yesterday' },
  ];
  for (const change of cases) {
    const res = await call('POST', '/v1/journal', { token, body: { changes: [good, change] } });
    assert.ok([400, 413].includes(res.status), JSON.stringify(change).slice(0, 80));
  }
  assert.equal((await call('GET', '/v1/journal', { token })).body.items.length, 0, 'a bad change rejects the whole batch');
  // A change from a clock far ahead is refused the same way every time, so retries stay idempotent.
  for (let i = 0; i < 2; i++) {
    const ahead = await call('POST', '/v1/journal', { token, body: { changes: [{ ...good, updatedAt: clock + 365 * 86400000 }] } });
    assert.equal(ahead.status, 400);
    assert.equal(ahead.body.error, 'clock_ahead');
  }
  assert.equal((await call('GET', '/v1/journal')).status, 401);
  const tooMany = Array.from({ length: 501 }, () => good);
  assert.equal((await call('POST', '/v1/journal', { token, body: { changes: tooMany } })).status, 413);
});

test('deleting an account revokes Apple access and sessions; signing in again restores it', async () => {
  const { call, revoked } = setup();
  const signIn = (await call('POST', '/v1/session', { body: { identityToken: appleToken(), authorizationCode: 'good-code' } })).body;
  const other = (await call('POST', '/v1/session', { body: { identityToken: appleToken() } })).body;
  const res = await call('DELETE', '/v1/me', { token: signIn.accessToken });
  assert.equal(res.status, 202);
  assert.equal(res.body.deletion.permanentAt - res.body.deletion.requestedAt, 30 * 86400000);
  assert.deepEqual(revoked, ['apple-refresh-1']);
  assert.equal((await call('GET', '/v1/me', { token: other.accessToken })).status, 401, 'every session ends');
  assert.equal((await call('POST', '/v1/session/refresh', { body: { refreshToken: other.refreshToken } })).status, 401);
  const back = await call('POST', '/v1/session', { body: { identityToken: appleToken() } });
  assert.equal(back.body.user.id, signIn.user.id);
  assert.equal(back.body.user.deletion, null);
});

test('CORS allows only RivSpotter origins, and unknown routes are 404', async () => {
  const { call } = setup();
  const ok = await call('GET', '/v1/health', { origin: 'https://app.rivspotter.com' });
  assert.equal(ok.headers['access-control-allow-origin'], 'https://app.rivspotter.com');
  const evil = await call('GET', '/v1/health', { origin: 'https://evil.example' });
  assert.equal(evil.headers['access-control-allow-origin'], undefined);
  assert.equal((await call('GET', '/v1/nothing')).status, 404);
  assert.equal((await call('POST', '/v1/session', { body: undefined })).status, 401);
});

test('accounts are permanently deleted after 30 days, and signing in then starts fresh', async () => {
  let clock = Date.UTC(2026, 11, 14);
  const store = createMemoryStore();
  const fetch = async () => ({ ok: true, json: async () => ({ keys: [jwk] }) });
  const apple = createApple({ audiences: [BUNDLE], fetch, now: () => clock });
  apple.revoke = async () => true;
  const app = createApp({ store, apple, secret: 'x'.repeat(48), now: () => clock, log: { error() {}, warn() {} } });
  const call = async (method, path, { body, token } = {}) => {
    const res = await app({ rawPath: path, requestContext: { http: { method } }, headers: token ? { authorization: `Bearer ${token}` } : {},
      body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: res.statusCode, body: res.body ? JSON.parse(res.body) : undefined };
  };
  const identityToken = () => appleToken({ iat: Math.floor(clock / 1000), exp: Math.floor(clock / 1000) + 600 });
  const s = (await call('POST', '/v1/session', { body: { identityToken: identityToken() } })).body;
  await call('POST', '/v1/journal', { token: s.accessToken, body: { changes: [{ key: `visit:${ID1}`, revision: 'rev-aaaaaaaa', updatedAt: clock, payload: visit(ID1, 'private') }] } });
  await call('DELETE', '/v1/me', { token: s.accessToken });
  clock += 29 * 86400000;
  assert.deepEqual(await app.purgeDue(), { purged: 0 });
  clock += 2 * 86400000;
  assert.deepEqual(await app.purgeDue(), { purged: 1 });
  assert.equal([...store.rows.values()].filter((r) => JSON.stringify(r).includes(s.user.id)).length, 0, 'nothing of the account remains');
  const again = (await call('POST', '/v1/session', { body: { identityToken: identityToken() } })).body;
  assert.notEqual(again.user.id, s.user.id);
  assert.equal((await call('GET', '/v1/journal', { token: again.accessToken })).body.items.length, 0);
});

test('signing in after 30 days never restores a deleted account, even before the purge runs', async () => {
  let clock = Date.UTC(2026, 11, 14);
  const { call } = setup({ now: () => clock });
  const identityToken = () => appleToken({ iat: Math.floor(clock / 1000), exp: Math.floor(clock / 1000) + 600 });
  const s = (await call('POST', '/v1/session', { body: { identityToken: identityToken() } })).body;
  await call('DELETE', '/v1/me', { token: s.accessToken });
  clock += 31 * 86400000;
  const again = await call('POST', '/v1/session', { body: { identityToken: identityToken() } });
  assert.equal(again.status, 201);
  assert.notEqual(again.body.user.id, s.user.id);
});

test('a change written while another device reads is never left behind its cursor', async () => {
  let clock = Date.UTC(2026, 11, 14);
  const { call } = setup({ now: () => clock });
  const { accessToken: token } = (await call('POST', '/v1/session', { body: { identityToken: appleToken({ iat: clock / 1000, exp: clock / 1000 + 600 }) } })).body;
  const many = Array.from({ length: 100 }, (_, i) => {
    const id = `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`;
    return { key: `visit:${id}`, revision: 'rev-aaaaaaaa', updatedAt: clock, payload: visit(id) };
  });
  await call('POST', '/v1/journal', { token, body: { changes: many } });
  clock += SETTLE_MS + 1000;
  const read = (await call('GET', '/v1/journal', { token })).body;
  assert.equal(read.items.length, 100);
  assert.ok(read.cursor <= clock - 15000, 'the cursor trails the clock');
  // A change stamped a little after the read, as a slower concurrent request would be.
  clock += 5;
  await call('POST', '/v1/journal', { token, body: { changes: [{ key: `visit:${ID2}`, revision: 'rev-bbbbbbbb', updatedAt: clock, payload: visit(ID2) }] } });
  clock += SETTLE_MS + 1000;
  const next = (await call('GET', '/v1/journal', { token, query: { since: String(read.cursor) } })).body;
  assert.ok(next.items.some((i) => i.key === `visit:${ID2}`));
});

test('large journals download in pages under the Lambda response limit', async () => {
  const clock = Date.UTC(2026, 11, 14);
  let tick = 0, later = 0;
  const { call } = setup({ now: () => clock + later + tick++ });
  const { accessToken: token } = (await call('POST', '/v1/session', { body: { identityToken: appleToken({ iat: clock / 1000, exp: clock / 1000 + 600 }) } })).body;
  const big = 'x'.repeat(15000);
  for (let batch = 0; batch < 18; batch++) {
    const changes = Array.from({ length: 25 }, (_, i) => {
      const id = `00000000-0000-4000-8000-${String(batch * 25 + i).padStart(12, '0')}`;
      return { key: `visit:${id}`, revision: 'rev-aaaaaaaa', updatedAt: clock, payload: JSON.stringify({ id, note: big }) };
    });
    assert.equal((await call('POST', '/v1/journal', { token, body: { changes } })).status, 200);
  }
  later = 60_000;
  const seen = new Set();
  let since = 0, pages = 0, more = true;
  while (more) {
    const res = await call('GET', '/v1/journal', { token, query: { since: String(since) } });
    assert.ok(JSON.stringify(res.body).length < 6 * 1024 * 1024 - 100000, 'each page fits in a Lambda response');
    res.body.items.forEach((i) => seen.add(i.key));
    ({ cursor: since, more } = res.body);
    pages++;
    assert.ok(pages < 10);
  }
  assert.ok(pages >= 2);
  assert.equal(seen.size, 450);
});

test('a deleted account can no longer use an access token that was issued before', async () => {
  const { call } = setup();
  const s = (await call('POST', '/v1/session', { body: { identityToken: appleToken() } })).body;
  await call('DELETE', '/v1/me', { token: s.accessToken });
  assert.equal((await call('GET', '/v1/journal', { token: s.accessToken })).status, 401);
});

test('two deletion requests then a sign-in never purge the restored account', async () => {
  let clock = Date.UTC(2026, 11, 14);
  const store = createMemoryStore();
  const fetch = async () => ({ ok: true, json: async () => ({ keys: [jwk] }) });
  const apple = createApple({ audiences: [BUNDLE], fetch, now: () => clock });
  apple.revoke = async () => true;
  const app = createApp({ store, apple, secret: 'x'.repeat(48), now: () => clock, log: { error() {}, warn() {} } });
  const call = async (method, path, { body, token } = {}) => {
    const res = await app({ rawPath: path, requestContext: { http: { method } }, headers: token ? { authorization: `Bearer ${token}` } : {},
      body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: res.statusCode, body: res.body ? JSON.parse(res.body) : undefined };
  };
  const identityToken = () => appleToken({ iat: Math.floor(clock / 1000), exp: Math.floor(clock / 1000) + 600 });
  const a = (await call('POST', '/v1/session', { body: { identityToken: identityToken() } })).body;
  const b = (await call('POST', '/v1/session', { body: { identityToken: identityToken() } })).body;
  // Both requests authenticate before either marks the account.
  await Promise.all([call('DELETE', '/v1/me', { token: a.accessToken }), (async () => { clock += 1; return call('DELETE', '/v1/me', { token: b.accessToken }); })()]);
  clock += 1000;
  const back = (await call('POST', '/v1/session', { body: { identityToken: identityToken() } })).body;
  assert.equal(back.user.id, a.user.id);
  clock += 31 * 86400000;
  assert.deepEqual(await app.purgeDue(), { purged: 0 });
  assert.equal((await call('GET', '/v1/me', { token: (await call('POST', '/v1/session', { body: { identityToken: identityToken() } })).body.accessToken })).body.id, a.user.id);
});

test('an interrupted purge never locks the person out', async () => {
  const { call, store } = setup();
  const s = (await call('POST', '/v1/session', { body: { identityToken: appleToken() } })).body;
  // Simulate a purge that removed the profile but stopped before clearing the Apple link.
  await store.delete(`USER#${s.user.id}`, 'PROFILE');
  const again = await call('POST', '/v1/session', { body: { identityToken: appleToken() } });
  assert.equal(again.status, 201);
  assert.notEqual(again.body.user.id, s.user.id);
});


test('a profile edit racing a deletion request never cancels the deletion', async () => {
  const { createUsers } = require('../backend/src/lib/users.js');
  const store = createMemoryStore();
  const users = createUsers({ store });
  const { user } = await users.forApple('001234.race');
  // Run the deletion request in between the edit's read and its write.
  const putIf = store.putIf.bind(store);
  let raced = false;
  store.putIf = async (...args) => {
    if (!raced) { raced = true; store.putIf = putIf; await users.requestDeletion(user.id); }
    return putIf(...args);
  };
  await users.update(user.id, { displayName: 'Trail Zak' });
  const after = await users.get(user.id);
  assert.ok(after.deletion, 'the deletion request survives');
  assert.equal(after.displayName, 'Trail Zak', 'and the edit is retried on top of it');
});

test('the web code exchange uses only a registered return URL', async () => {
  const { call } = setup();
  const seen = [];
  const store = createMemoryStore();
  const apple = createApple({ audiences: [SERVICES], fetch: async () => ({ ok: true, json: async () => ({ keys: [jwk] }) }) });
  apple.exchangeCode = async (code, clientId, redirect) => { seen.push(redirect); return null; };
  const app = createApp({ store, apple, secret: 'x'.repeat(48), log: { error() {}, warn() {} } });
  const send = (redirectUri) => app({ rawPath: '/v1/session', requestContext: { http: { method: 'POST' } }, headers: {},
    body: JSON.stringify({ identityToken: appleToken({ aud: SERVICES }), authorizationCode: 'c', platform: 'web', redirectUri }) });
  await send('https://app.rivspotter.com/auth/apple');
  await send('https://evil.example/auth/apple');
  assert.deepEqual(seen, ['https://app.rivspotter.com/auth/apple', 'https://beta.rivspotter.com/auth/apple']);
  assert.ok(call);
});

test('the journal limit holds against concurrent uploads, and a full journal still syncs edits', async () => {
  const { createJournal } = require('../backend/src/lib/journal.js');
  const store = createMemoryStore();
  const journal = createJournal({ store });
  const at = Date.now();
  await store.put({ pk: 'USER#u', sk: 'JCOUNT', count: 19_999 });
  const item = (id) => ({ key: `visit:${id}`, revision: 'rev-aaaaaaaa', updatedAt: at, payload: JSON.stringify({ id }) });
  const results = await Promise.allSettled([
    journal.apply('u', [item('00000000-0000-4000-8000-000000000001')]),
    journal.apply('u', [item('00000000-0000-4000-8000-000000000002')]),
  ]);
  assert.equal(results.filter((r) => r.status === 'fulfilled').length, 1);
  assert.equal((await store.get('USER#u', 'JCOUNT')).count, 20_000);
  // Editing or deleting an existing key needs no room.
  const done = results.find((r) => r.status === 'fulfilled');
  const key = done.value.applied[0];
  const id = key.slice(6);
  const edit = await journal.apply('u', [{ key, revision: 'rev-bbbbbbbb', updatedAt: at + 1, deleted: true }]);
  assert.deepEqual(edit.applied, [key]);
  assert.equal((await store.get('USER#u', 'JCOUNT')).count, 20_000);
  assert.ok(id);
});

test('a failed profile write after a deletion request never strands the account', async () => {
  const { createUsers } = require('../backend/src/lib/users.js');
  let clock = Date.UTC(2026, 11, 14);
  const store = createMemoryStore();
  const users = createUsers({ store, now: () => clock });
  const { user } = await users.forApple('001234.fail');
  const putIf = store.putIf.bind(store);
  store.putIf = async () => { throw new Error('write failed'); };
  await assert.rejects(users.requestDeletion(user.id));
  store.putIf = putIf;
  // The marker exists but the account isn't marked, so the purge removes only the marker.
  clock += 31 * 86400000;
  assert.equal(await users.purgeDue(), 0);
  assert.equal((await store.query('DELETION')).length, 0);
  assert.ok(await users.get(user.id));
  // A fresh request then works normally.
  await users.requestDeletion(user.id);
  clock += 31 * 86400000;
  assert.equal(await users.purgeDue(), 1);
  assert.equal(await users.get(user.id), null);
});

test('a failed write for a new key leaves no room used up', async () => {
  const { createJournal } = require('../backend/src/lib/journal.js');
  const store = createMemoryStore();
  const journal = createJournal({ store });
  await store.put({ pk: 'USER#u', sk: 'JCOUNT', count: 19_999 });
  const change = { key: 'visit:00000000-0000-4000-8000-0000000000aa', revision: 'rev-aaaaaaaa', updatedAt: Date.now(),
    payload: JSON.stringify({ id: '00000000-0000-4000-8000-0000000000aa' }) };
  store.failCreate = true;
  await assert.rejects(journal.apply('u', [change]));
  store.failCreate = false;
  assert.equal((await store.get('USER#u', 'JCOUNT')).count, 19_999);
  assert.deepEqual((await journal.apply('u', [change])).applied, [change.key]);
});

test('download pages stay under the Lambda limit even when payloads need heavy escaping', async () => {
  const { createJournal } = require('../backend/src/lib/journal.js');
  const store = createMemoryStore();
  let clock = Date.UTC(2026, 11, 15);
  const journal = createJournal({ store, now: () => clock });
  const at = clock - 60_000;
  const batch = [];
  for (let i = 0; i < 450; i++) {
    const id = `place${i}`;
    batch.push({ key: `saved:${id}`, revision: 'rev-aaaaaaaa', updatedAt: at, payload: JSON.stringify({ id, note: '\\'.repeat(3950) }) });
  }
  await journal.apply('u', batch);
  clock += 60_000;
  let cursor = 0, pages = 0, seen = 0, more = true;
  while (more) {
    const page = await journal.changes('u', cursor);
    const response = { statusCode: 200, headers: {}, body: JSON.stringify(page) };
    assert.ok(Buffer.byteLength(JSON.stringify(response)) < 6 * 1024 * 1024);
    seen += page.items.length; cursor = page.cursor; more = page.more; pages++;
  }
  assert.ok(pages > 1);
  assert.equal(seen, 450);
});

test('a newer change that loses a write race to an older one retries and wins', async () => {
  const { createJournal } = require('../backend/src/lib/journal.js');
  const store = createMemoryStore();
  const journal = createJournal({ store });
  const id = '00000000-0000-4000-8000-0000000000bb', key = `visit:${id}`, at = Date.now() - 60_000;
  const change = (revision, offset) => ({ key, revision, updatedAt: at + offset, payload: JSON.stringify({ id, note: revision }) });
  await journal.apply('u', [change('rev-aaaaaaaa', 0)]);
  const putIf = store.putIf.bind(store);
  let raced = false;
  store.putIf = async (...args) => {
    if (!raced) { raced = true; await journal.apply('u', [change('rev-bbbbbbbb', 10)]); }
    return putIf(...args);
  };
  const result = await journal.apply('u', [change('rev-cccccccc', 20)]);
  assert.deepEqual(result.applied, [key]);
  assert.equal((await store.get('USER#u', `J#${key}`)).revision, 'rev-cccccccc');
});

test('a deletion requested while a restore is finishing keeps its place in the queue', async () => {
  const { createUsers } = require('../backend/src/lib/users.js');
  let clock = Date.UTC(2026, 11, 15);
  const store = createMemoryStore();
  const users = createUsers({ store, now: () => clock });
  const { user } = await users.forApple('001234.race');
  await users.requestDeletion(user.id);
  clock += 60_000;
  const marked = await users.get(user.id);
  const del = store.delete.bind(store);
  let raced = false;
  store.delete = async (pk, sk) => {
    if (pk === 'DELETION' && !raced) { raced = true; await users.requestDeletion(user.id); }
    return del(pk, sk);
  };
  await users.cancelDeletion(marked);
  store.delete = del;
  assert.ok((await users.get(user.id)).deletion);
  clock += 31 * 86400000;
  assert.equal(await users.purgeDue(), 1);
  assert.equal(await users.get(user.id), null);
});

test('two sign-ins after the 30 days end up on the same new account', async () => {
  const { createUsers } = require('../backend/src/lib/users.js');
  let clock = Date.UTC(2026, 11, 15);
  const store = createMemoryStore();
  const users = createUsers({ store, now: () => clock });
  const { user } = await users.forApple('001234.twice');
  await users.requestDeletion(user.id);
  clock += 31 * 86400000;
  // The first purge finishes and makes the new account before the second purge reaches the link.
  const get = store.get.bind(store);
  let first = true;
  store.get = async (pk, sk) => {
    const value = await get(pk, sk);
    if (pk === 'APPLE#001234.twice' && first) { first = false; await users.forApple('001234.twice'); }
    return value;
  };
  const second = await users.forApple('001234.twice');
  store.get = get;
  const link = await store.get('APPLE#001234.twice', 'USER');
  assert.equal(link.userId, second.user.id);
  assert.notEqual(second.user.id, user.id);
  // No second, unlinked account was left behind.
  const accounts = [...store.rows.values()].filter((r) => r.sk === 'PROFILE' && r.user.appleSub === '001234.twice');
  assert.equal(accounts.length, 1);
});

test('a write still in flight during a paged download is never skipped', async () => {
  const { createJournal } = require('../backend/src/lib/journal.js');
  const store = createMemoryStore();
  let clock = Date.UTC(2026, 11, 15);
  const journal = createJournal({ store, now: () => clock });
  const big = 'x'.repeat(15000);
  const batch = Array.from({ length: 450 }, (_, i) => ({ key: `saved:p${i}`, revision: 'rev-aaaaaaaa', updatedAt: clock,
    payload: JSON.stringify({ id: `p${i}`, note: big }) }));
  const start = clock;
  for (let i = 0; i < batch.length; i += 100) await journal.apply('u', batch.slice(i, i + 100));
  // The download starts moments after the uploads, while another upload is still in flight.
  clock += 600;
  const seen = new Set();
  let cursor = 0, more = true;
  const page = async () => { const p = await journal.changes('u', cursor); p.items.forEach((i) => seen.add(i.key)); ({ cursor, more } = p); return p; };
  await page();
  // That upload was stamped early, among the first page's items, but lands only now.
  await store.put({ pk: 'USER#u', sk: 'J#saved:late', key: 'saved:late', revision: 'rev-late0000', updatedAt: start + 10,
    deleted: false, payload: JSON.stringify({ id: 'late' }), changedAt: start + 10, changeOwner: 'JOURNAL#u' });
  clock += 20_000; // the client is slow to ask for the next page
  while (more) await page();
  clock += 60_000; more = true;
  while (more) await page();
  assert.ok(seen.has('saved:late'));
  assert.equal(seen.size, 451);
});

test('trips have room for their place snapshots, within a batch size limit', async () => {
  const clock = Date.UTC(2026, 11, 15);
  const { call } = setup({ now: () => clock });
  const { accessToken: token } = (await call('POST', '/v1/session', { body: { identityToken: appleToken({ iat: clock / 1000, exp: clock / 1000 + 600 }) } })).body;
  const tripID = (n) => `${String(n).padStart(8, '0')}-AAAA-4AAA-8AAA-AAAAAAAAAAAA`;
  const trip = (id, bytes) => JSON.stringify({ id, name: 'Coast Run', createdAt: 0, stops: [{ place: { id: 'x', pad: 'p'.repeat(bytes) } }] });
  // A 40 KB trip (about eight charging stops) is accepted; a visit that size is not.
  const big = { key: `trip:${tripID(1)}`, revision: 'rev-aaaaaaaa', updatedAt: clock, payload: trip(tripID(1), 40_000) };
  const ok = await call('POST', '/v1/journal', { token, body: { changes: [big] } });
  assert.equal(ok.status, 200);
  assert.deepEqual(ok.body.applied, [big.key]);
  const fatVisit = { key: `visit:${ID1}`, revision: 'rev-aaaaaaaa', updatedAt: clock, payload: JSON.stringify({ id: ID1, pad: 'p'.repeat(40_000) }) };
  assert.equal((await call('POST', '/v1/journal', { token, body: { changes: [fatVisit] } })).status, 413);
  // Over 256 KB is still too large for one trip.
  const huge = { ...big, key: `trip:${tripID(2)}`, payload: trip(tripID(2), 270_000) };
  assert.equal((await call('POST', '/v1/journal', { token, body: { changes: [huge] } })).status, 413);
  // One trip at the limit fits in a request; several of them are refused whole, so clients split them.
  const atLimit = { ...big, key: `trip:${tripID(3)}`, payload: trip(tripID(3), 255_000) };
  assert.deepEqual((await call('POST', '/v1/journal', { token, body: { changes: [atLimit] } })).body.applied, [atLimit.key]);
  const many = Array.from({ length: 5 }, (_, i) => ({ key: `trip:${tripID(10 + i)}`, revision: 'rev-bbbbbbbb', updatedAt: clock, payload: trip(tripID(10 + i), 250_000) }));
  const refused = await call('POST', '/v1/journal', { token, body: { changes: many } });
  assert.equal(refused.status, 413);
  assert.equal(refused.body.error, 'body_too_large');
});

test('awards are published on the account and shown only on a public profile', async () => {
  const clock = Date.UTC(2026, 11, 15);
  const { call } = setup({ now: () => clock });
  const { accessToken: token, user } = (await call('POST', '/v1/session', { body: { identityToken: appleToken({ iat: clock / 1000, exp: clock / 1000 + 600 }) } })).body;
  const awards = [{ id: 'first-stop', earnedAt: Date.UTC(2026, 10, 1) }, { id: 'ran-first', earnedAt: Date.UTC(2026, 10, 2) }];
  const saved = await call('PATCH', '/v1/me', { token, body: { awards } });
  assert.deepEqual(saved.body.awards, awards);
  // Private by default: the profile can't be seen, and looks the same as no account at all.
  assert.equal((await call('GET', `/v1/profiles/${user.id}`)).status, 404);
  assert.equal((await call('GET', '/v1/profiles/00000000-0000-4000-8000-000000000000')).status, 404);
  // Awards are one of the page's opt-in sections.
  await call('PATCH', '/v1/me', { token, body: { isPublic: true, displayName: 'Trail Zak', page: { awards: true } } });
  const shared = await call('GET', `/v1/profiles/${user.id}`);
  assert.equal(shared.status, 200);
  assert.deepEqual(Object.keys(shared.body).sort(), ['alias', 'avatarUrl', 'awards', 'displayName', 'handle', 'id', 'memberSince']);
  assert.equal(shared.body.displayName, 'Trail Zak');
  assert.deepEqual(shared.body.awards, awards);
  // Bad lists are refused whole.
  for (const bad of ['nope', Array(61).fill(awards[0]), [awards[0], awards[0]], [{ id: 'Bad Id', earnedAt: clock }], [{ id: 'x1', earnedAt: clock + 2 * 86400000 }]]) {
    assert.equal((await call('PATCH', '/v1/me', { token, body: { awards: bad } })).status, 400);
  }
  // A deletion request hides the profile at once.
  await call('DELETE', '/v1/me', { token });
  assert.equal((await call('GET', `/v1/profiles/${user.id}`)).status, 404);
});

test('downloads wait out the longest a journal write can stay in flight', () => {
  // A write is stamped before it lands; a download whose cursor passed it would skip it for good.
  const template = fs.readFileSync(path.join(__dirname, '../backend/template.yaml'), 'utf8');
  const api = template.slice(template.indexOf('  ApiFunction:'));
  const timeout = Number(api.match(/\n\s+Timeout: (\d+)/)[1]);
  assert.ok(timeout >= 20, 'reads the API function timeout');
  assert.ok(SETTLE_MS >= timeout * 1000 + 10_000, `settling margin ${SETTLE_MS} ms vs a ${timeout} s Lambda timeout`);
});
