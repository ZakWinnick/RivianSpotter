const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { createApp } = require('../backend/src/index.js');
const { createApple } = require('../backend/src/lib/apple.js');
const { createMemoryStore } = require('../backend/src/lib/store.js');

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
  assert.equal(me.body.email, undefined, 'email never appears in the profile');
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
  const replay = await call('POST', '/v1/session/refresh', { body: { refreshToken: signIn.refreshToken } });
  assert.equal(replay.status, 401);
  // The replay revoked the session, so the newest token and access token stop working too.
  assert.equal((await call('POST', '/v1/session/refresh', { body: { refreshToken: next.body.refreshToken } })).status, 401);
  assert.equal((await call('GET', '/v1/me', { token: next.body.accessToken })).status, 401);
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
  const all = await call('GET', '/v1/journal', { token });
  assert.equal(all.body.items.length, 1);
  assert.equal(all.body.items[0].deleted, true);
  assert.equal(all.body.items[0].payload, null);
  // Only changes after the cursor come back.
  clock += 10;
  await call('POST', '/v1/journal', { token, body: { changes: [{ key: `visit:${ID2}`, revision: 'rev-dddddddd', updatedAt: clock, payload: visit(ID2) }] } });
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
  // A fast device clock can't win forever: its time is capped at the server's.
  await call('POST', '/v1/journal', { token, body: { changes: [{ ...good, updatedAt: clock + 365 * 86400000 }] } });
  const [item] = (await call('GET', '/v1/journal', { token })).body.items;
  assert.ok(item.updatedAt <= clock + 5 * 60 * 1000);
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
