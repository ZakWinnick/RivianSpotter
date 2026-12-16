const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path'), vm = require('node:vm');

const source = fs.readFileSync(path.join(__dirname, '../js/account.js'), 'utf8');
const API = 'https://nap82e5n7f.execute-api.us-east-1.amazonaws.com';

// Runs js/account.js in a stand-in browser with a stand-in account service.
function browser({ origin = 'https://beta.rivspotter.com', storage = {}, server, shared, full = false, withAwards = false } = {}) {
  const quota = { full };
  // Pages in the same browser share one storage: pass the first page's store as `shared`.
  const store = shared || new Map(Object.entries(storage));
  const calls = [], events = [], timers = [];
  const localStorage = { getItem: (k) => (store.has(k) ? store.get(k) : null), setItem: (k, v) => { if (quota.full === true || (typeof quota.full === 'function' && quota.full(k))) throw new Error('QuotaExceededError'); store.set(k, String(v)); }, removeItem: (k) => store.delete(k) };
  const catalog = { places: [{ id: '23', aliases: ['230'], name: 'Walnut Creek, CA', types: ['Space'] }, { id: '41', aliases: [], name: 'Bend, OR', types: ['RAN'] }] };
  async function fetch(url, options = {}) {
    calls.push({ url, method: options.method || 'GET', body: options.body ? JSON.parse(options.body) : null });
    if (url === '/api/v1/catalog.json') return { ok: true, status: 200, json: async () => catalog };
    const { status = 200, body = {} } = await server(url.replace(API, ''), options.method || 'GET', options.body ? JSON.parse(options.body) : null);
    return { ok: status < 300, status, json: async () => body };
  }
  const listeners = {};
  const window = { addEventListener: (t, fn) => (listeners[t] ||= []).push(fn), dispatchEvent: (e) => { events.push(e.type); (listeners[e.type] || []).forEach((fn) => fn(e)); } };
  const context = vm.createContext({ window, localStorage, fetch, location: { origin }, console,
    document: { readyState: 'complete', getElementById: () => null, addEventListener() {}, createElement: () => ({}),
      // A script tag for the award rules runs them, as a browser would.
      head: { append(el) { if (el.src === '/js/awards.js') { vm.runInContext(fs.readFileSync(path.join(__dirname, '../js/awards.js'), 'utf8'), context); window.RivAwards = context.RivAwards; el.onload?.(); } } } },
    crypto: require('node:crypto').webcrypto, setTimeout: (fn, ms) => { timers.push({ fn, ms }); return timers.length; }, clearTimeout() {}, Event: class { constructor(t) { this.type = t; } }, confirm: () => true });
  if (withAwards) { vm.runInContext(fs.readFileSync(path.join(__dirname, '../js/awards.js'), 'utf8'), context); window.RivAwards = context.RivAwards; }
  vm.runInContext(source, context);
  return { account: window.RivAccount, window, quota, store, calls, events, timers, fire: (type, ev) => (listeners[type] || []).forEach((fn) => fn(ev)) };
}

test('signed out, nothing contacts the account service', async () => {
  const b = browser({ server: () => { throw new Error('no calls expected'); } });
  await b.account.sync();
  assert.equal(b.calls.length, 0);
  assert.equal(b.account.state().profile, null);
  assert.equal(b.account.state().available, true);
  assert.equal(browser({ origin: 'http://localhost:4173', server() {} }).account.state().available, false);
});

test('a sync merges the account with this browser and uploads only this browser’s own changes', async () => {
  const uploads = [];
  const remote = [
    { key: 'saved:41', revision: 'R1', updatedAt: 1, deleted: false, payload: '{}' },
    { key: 'visit:ABC', revision: 'R2', updatedAt: 2, deleted: false, payload: JSON.stringify({ id: 'ABC', type: 'RAN', visitedAt: '2026-12-01T10:00:00Z', place: { id: '41', name: 'Bend, OR', city: 'Bend', region: 'OR' } }) },
  ];
  const server = async (url, method, body) => {
    if (url === '/v1/session/refresh') return { body: { accessToken: 'a', refreshToken: 'r2', expiresIn: 900 } };
    if (url.startsWith('/v1/journal?since=') && method === 'GET') return { body: { items: remote, cursor: 5, more: false } };
    if (url === '/v1/journal' && method === 'POST') { uploads.push(...body.changes); return { body: { applied: body.changes.map((c) => c.key), kept: [] } }; }
    throw new Error('unexpected ' + method + ' ' + url);
  };
  const b = browser({ server, storage: {
    'rivspotter-account': JSON.stringify({ refresh: 'r1', profile: { id: 'u1', alias: 'Explorer 4821' }, syncOn: true }),
    'rivian-spotter-saved': JSON.stringify([23]),
  } });
  await b.account.sync();
  // The place saved here goes up in the iPhone app's format, keyed by its catalog ID.
  assert.equal(uploads.length, 1);
  assert.equal(uploads[0].key, 'saved:23');
  assert.equal(JSON.parse(uploads[0].payload).name, 'Walnut Creek, CA');
  assert.deepEqual(JSON.parse(b.store.get('rivian-spotter-saved')).sort(), [23, 41]);
  assert.equal(b.account.state().visits.length, 1);
  assert.ok(b.events.includes('rivspotter:saved-synced'));

  // Removing a place here sends a deletion; nothing else is uploaded again.
  uploads.length = 0; remote.length = 0;
  b.store.set('rivian-spotter-saved', JSON.stringify([23]));
  await b.account.sync();
  assert.deepEqual(uploads.map((c) => [c.key, !!c.deleted]), [['saved:41', true]]);
  assert.deepEqual(JSON.parse(b.store.get('rivian-spotter-saved')), [23]);
});

test('a place removed in the iPhone app leaves this browser too', async () => {
  const items = [{ key: 'saved:23', revision: 'R1', updatedAt: 1, deleted: false, payload: '{}' }];
  const server = async (url, method, body) => {
    if (url === '/v1/session/refresh') return { body: { accessToken: 'a', refreshToken: 'r2', expiresIn: 900 } };
    if (method === 'GET') { const page = { items: items.splice(0), cursor: 9, more: false }; return { body: page }; }
    return { body: { applied: body.changes.map((c) => c.key), kept: [] } };
  };
  const b = browser({ server, storage: { 'rivspotter-account': JSON.stringify({ refresh: 'r1', profile: { id: 'u1', alias: 'A' }, syncOn: true }) } });
  await b.account.sync();
  assert.deepEqual(JSON.parse(b.store.get('rivian-spotter-saved')), [23]);
  items.push({ key: 'saved:23', revision: 'R9', updatedAt: 9, deleted: true });
  await b.account.sync();
  assert.deepEqual(JSON.parse(b.store.get('rivian-spotter-saved')), []);
});

test('an ended session signs this browser out and keeps its saved places', async () => {
  const server = async () => ({ status: 401, body: { error: 'invalid_refresh' } });
  const b = browser({ server, storage: { 'rivspotter-account': JSON.stringify({ refresh: 'r1', profile: { id: 'u1', alias: 'A' }, syncOn: true }),
    'rivian-spotter-saved': '[23]' } });
  await b.account.sync();
  assert.equal(b.account.state().profile, null);
  assert.match(b.account.state().problem, /signed out/);
  assert.equal(b.store.get('rivian-spotter-saved'), '[23]');
});

test('the You page and the header use the account', () => {
  const html = fs.readFileSync(path.join(__dirname, '../saved.html'), 'utf8');
  assert.match(html, /id="account-card"/);
  assert.match(html, /<script defer src="\/js\/account\.js"><\/script><script defer src="\/js\/posts\.js"><\/script><script defer src="\/js\/app\.js/);
  assert.match(html, /id="moderation-queue"/);
  assert.match(html, /<span>You<\/span>/);
  for (const page of ['index.html', 'dynamic.html']) assert.match(fs.readFileSync(path.join(__dirname, '..', page), 'utf8'), /\/js\/account\.js/);
  assert.match(fs.readFileSync(path.join(__dirname, '../service-worker.js'), 'utf8'), /'\/js\/account\.js'/);
});

function journalServer(state, hooks = {}) {
  return async (url, method, body) => {
    if (url === '/v1/session/refresh') { state.refreshes = (state.refreshes || []).concat(body.refreshToken); return { body: { accessToken: 'a-' + body.refreshToken, refreshToken: body.refreshToken, expiresIn: 900 } }; }
    if (method === 'GET') return { body: { items: state.items.splice(0), cursor: 1, more: false } };
    if (hooks.onUpload) { const r = await hooks.onUpload(body); if (r) return r; }
    state.uploads = (state.uploads || []).concat(body.changes);
    return { body: { applied: body.changes.map((c) => c.key), kept: [] } };
  };
}
const signedIn = (extra = {}) => ({ 'rivspotter-account': JSON.stringify({ refresh: 'rA', profile: { id: 'uA', alias: 'A' }, syncOn: true }), ...extra });

test('a place saved while a sync is running is kept and uploaded next', async () => {
  const state = { items: [] };
  let b;
  b = browser({ storage: signedIn({ 'rivian-spotter-saved': '[23]' }), server: journalServer(state, {
    onUpload: () => { if (!state.raced) { state.raced = true; b.store.set('rivian-spotter-saved', '[23,41]'); } } }) });
  await b.account.sync();
  assert.deepEqual(JSON.parse(b.store.get('rivian-spotter-saved')).sort(), [23, 41]);
  state.uploads = [];
  await b.account.sync();
  assert.deepEqual(state.uploads.map((c) => c.key), ['saved:41']);
});

test('a place saved under an older ID is removed by its current ID', async () => {
  const state = { items: [{ key: 'saved:23', revision: 'R1', updatedAt: 1, deleted: false, payload: '{}' }] };
  const b = browser({ server: journalServer(state), storage: signedIn({ 'rivian-spotter-saved': '[]',
    'rivspotter-account-sync': JSON.stringify({ account: 'uA', cursor: 0, items: {}, visits: {}, baseline: [230] }) }) });
  await b.account.sync();
  assert.deepEqual((state.uploads || []).map((c) => [c.key, !!c.deleted]), [['saved:23', true]]);
  assert.deepEqual(JSON.parse(b.store.get('rivian-spotter-saved')), []);
});

test('places refused at the journal limit stay saved here and are offered again', async () => {
  const state = { items: [] };
  let full = true;
  const b = browser({ storage: signedIn({ 'rivian-spotter-saved': '[41]' }), server: journalServer(state, {
    onUpload: (body) => full ? { body: { applied: [], kept: [], full: body.changes.map((c) => c.key) } } : null }) });
  await b.account.sync();
  assert.deepEqual(JSON.parse(b.store.get('rivian-spotter-saved')), [41]);
  assert.match(b.account.state().problem, /full/);
  full = false;
  await b.account.sync();
  assert.deepEqual(state.uploads.map((c) => c.key), ['saved:41']);
  assert.deepEqual(JSON.parse(b.store.get('rivian-spotter-saved')), [41]);
});

test('switching accounts in another tab drops this tab\'s token', async () => {
  const state = { items: [] };
  const b = browser({ storage: signedIn(), server: journalServer(state) });
  await b.account.sync();
  b.store.set('rivspotter-account', JSON.stringify({ refresh: 'rB', profile: { id: 'uB', alias: 'B' }, syncOn: true }));
  b.fire('storage', { key: 'rivspotter-account' });
  await b.account.sync();
  assert.deepEqual(state.refreshes, ['rA', 'rB']);
  assert.equal(b.account.state().profile.id, 'uB');
});

test('location page save buttons follow a sync', () => {
  const src = fs.readFileSync(path.join(__dirname, '../js/dynamic-views.js'), 'utf8');
  assert.match(src, /addEventListener\('rivspotter:saved-synced'/);
});

test('one catalog request serves every lookup in a sync', async () => {
  const state = { items: [] };
  const b = browser({ storage: signedIn({ 'rivian-spotter-saved': '[23,41,230]' }), server: journalServer(state) });
  await b.account.sync();
  assert.equal(b.calls.filter((c) => c.url === '/api/v1/catalog.json').length, 1);
  assert.deepEqual(state.uploads.map((c) => c.key).sort(), ['saved:23', 'saved:41']);
});

test('turning sync off while a sync runs stops its uploads', async () => {
  const state = { items: [] };
  let b;
  const server = journalServer(state);
  b = browser({ storage: signedIn({ 'rivian-spotter-saved': '[23]' }), server: async (url, method, body) => {
    if (method === 'GET') b.account.setSync(false);
    return server(url, method, body);
  } });
  await b.account.sync();
  assert.equal((state.uploads || []).length, 0);
});

test('a sync refreshes the saved-only map filter', () => {
  const src = fs.readFileSync(path.join(__dirname, '../js/app.js'), 'utf8');
  assert.match(src, /saved-synced[\s\S]{0,800}else if \(\$\("saved-filter"\)\?\.checked\) render\(\);/);
});

test('a saved list kept under an older storage name is synced, not lost', async () => {
  const state = { items: [] };
  const b = browser({ storage: signedIn({ rivian_favorites: '[23]' }), server: journalServer(state) });
  await b.account.sync();
  assert.deepEqual(state.uploads.map((c) => c.key), ['saved:23']);
  assert.deepEqual(JSON.parse(b.store.get('rivian-spotter-saved')), [23]);
});

test('a saved place missing from the catalog stays saved and pending', async () => {
  const state = { items: [] };
  const b = browser({ storage: signedIn({ 'rivian-spotter-saved': '[999]' }), server: journalServer(state) });
  await b.account.sync();
  await b.account.sync();
  assert.deepEqual(JSON.parse(b.store.get('rivian-spotter-saved')), [999]);
  assert.equal((state.uploads || []).length, 0);
  assert.equal(b.calls.filter((c) => c.url === '/api/v1/catalog.json').length, 2, 'the catalog is reloaded after a miss');
});

test('a change made in another tab refreshes this page before it saves again', () => {
  const app = fs.readFileSync(path.join(__dirname, '../js/app.js'), 'utf8');
  assert.match(app, /function toggleSave\(id\) \{[\s\S]{0,200}reloadSaved\(\);/);
  const state = { items: [] };
  const b = browser({ storage: signedIn(), server: journalServer(state) });
  b.fire('storage', { key: 'rivian-spotter-saved' });
  assert.ok(b.events.includes('rivspotter:saved-synced'));
});

test('a reload or another tab reuses the access token instead of spending the refresh token again', async () => {
  const refreshes = [];
  const server = async (url, method, body) => {
    if (url === '/v1/session/refresh') { refreshes.push(body.refreshToken); return { body: { accessToken: 'a' + refreshes.length, refreshToken: 'r' + (refreshes.length + 1), expiresIn: 900 } }; }
    if (url.startsWith('/v1/journal?since=')) return { body: { items: [], cursor: 0, more: false } };
    throw new Error('unexpected ' + method + ' ' + url);
  };
  const first = browser({ server, storage: { 'rivspotter-account': JSON.stringify({ refresh: 'r1', profile: { id: 'u1', alias: 'Explorer 1' }, syncOn: true }) } });
  await first.account.sync();
  const reloaded = browser({ server, shared: first.store });
  await reloaded.account.sync();
  assert.deepEqual(refreshes, ['r1'], 'the second page used the shared access token');
  const auth = reloaded.calls.filter((c) => c.url.includes('/v1/journal')).length;
  assert.equal(auth, 1);
});

test('a tab that waited refreshes with the newest refresh token, not the one it loaded with', async () => {
  const refreshes = [];
  const server = async (url, method, body) => {
    if (url === '/v1/session/refresh') {
      refreshes.push(body.refreshToken);
      // The service rejects anything but the current token.
      if (body.refreshToken !== 'r' + refreshes.length) return { status: 401, body: { error: 'invalid_refresh_token' } };
      return { body: { accessToken: 'a' + refreshes.length, refreshToken: 'r' + (refreshes.length + 1), expiresIn: 0 } };
    }
    if (url.startsWith('/v1/journal?since=')) return { body: { items: [], cursor: 0, more: false } };
    throw new Error('unexpected ' + method + ' ' + url);
  };
  const a = browser({ server, storage: { 'rivspotter-account': JSON.stringify({ refresh: 'r1', profile: { id: 'u1', alias: 'Explorer 1' }, syncOn: true }) } });
  const b = browser({ server, shared: a.store }); // both tabs loaded holding r1
  await a.account.sync(); // a spends r1; access expires at once (expiresIn 0)
  await b.account.sync(); // b must use r2 from storage, without a storage event
  assert.deepEqual(refreshes, ['r1', 'r2']);
  assert.ok(b.account.state().profile, 'still signed in');
  assert.equal(JSON.parse(a.store.get('rivspotter-account')).refresh, 'r3');
});

test('signing out clears the shared access token', async () => {
  const server = async (url) => {
    if (url === '/v1/session/refresh') return { body: { accessToken: 'a', refreshToken: 'r2', expiresIn: 900 } };
    if (url.startsWith('/v1/journal?since=')) return { body: { items: [], cursor: 0, more: false } };
    if (url === '/v1/session') return { status: 204, body: {} };
    throw new Error('unexpected ' + url);
  };
  const b = browser({ server, storage: { 'rivspotter-account': JSON.stringify({ refresh: 'r1', profile: { id: 'u1', alias: 'Explorer 1' }, syncOn: true }) } });
  await b.account.sync();
  assert.ok(b.store.has('rivspotter-account-access'));
  await b.account.signOut();
  assert.equal(b.store.has('rivspotter-account-access'), false);
  assert.equal(b.store.has('rivspotter-account'), false);
});

test('a new display name is kept when saving it also refreshes the session', async () => {
  const server = async (url, method, body) => {
    if (url === '/v1/session/refresh') return { body: { accessToken: 'a', refreshToken: 'r2', expiresIn: 900 } };
    if (url === '/v1/me' && method === 'PATCH') return { body: { id: 'u1', alias: 'Explorer 1', displayName: body.displayName } };
    throw new Error('unexpected ' + method + ' ' + url);
  };
  const b = browser({ server, storage: { 'rivspotter-account': JSON.stringify({ refresh: 'r1', profile: { id: 'u1', alias: 'Explorer 1' }, syncOn: false }) } });
  assert.equal(await b.account.rename('Zak'), true);
  assert.equal(b.account.state().profile.displayName, 'Zak');
  assert.equal(JSON.parse(b.store.get('rivspotter-account')).profile.displayName, 'Zak');
});

test('a browser that can’t store the account stays signed in for the page', async () => {
  const refreshes = [];
  const server = async (url, method, body) => {
    if (url === '/v1/session' && method === 'POST') return { body: { accessToken: 'a0', refreshToken: 'r1', expiresIn: 0, user: { id: 'u1', alias: 'Explorer 1' } } };
    if (url === '/v1/session/refresh') { refreshes.push(body.refreshToken); return { body: { accessToken: 'a1', refreshToken: 'r2', expiresIn: 900 } }; }
    if (url.startsWith('/v1/journal?since=')) return { body: { items: [], cursor: 0, more: false } };
    throw new Error('unexpected ' + method + ' ' + url);
  };
  const b = browser({ server, full: true });
  b.window.AppleID = { auth: { init() {}, signIn: async () => ({ authorization: { id_token: 't', code: 'c' } }) } };
  await b.account.signIn();
  assert.equal(b.account.state().profile.id, 'u1');
  b.account.setSync(true);
  await b.account.sync();
  assert.deepEqual(refreshes, ['r1'], 'refreshed from memory');
  assert.equal(b.account.state().profile?.id, 'u1', 'still signed in');
  assert.equal(b.account.state().problem, '');
});

test('when storage fills up after sign-in, refreshes use the newest token from memory', async () => {
  const refreshes = [];
  const server = async (url, method, body) => {
    if (url === '/v1/session/refresh') { refreshes.push(body.refreshToken); return { body: { accessToken: 'a', refreshToken: 'r' + (refreshes.length + 1), expiresIn: 0 } }; }
    if (url.startsWith('/v1/journal?since=')) return { body: { items: [], cursor: 0, more: false } };
    throw new Error('unexpected ' + method + ' ' + url);
  };
  const b = browser({ server, storage: { 'rivspotter-account': JSON.stringify({ refresh: 'r1', profile: { id: 'u1', alias: 'Explorer 1' }, syncOn: true }) } });
  b.quota.full = true;
  await b.account.sync();
  await b.account.sync();
  assert.deepEqual(refreshes, ['r1', 'r2']);
  assert.equal(b.account.state().profile?.id, 'u1');
});

test('a rename finishing after another tab switched accounts doesn’t touch the new account', async () => {
  let b;
  const server = async (url, method, body) => {
    if (url === '/v1/session/refresh') return { body: { accessToken: 'a', refreshToken: 'r2', expiresIn: 900 } };
    if (url === '/v1/me' && method === 'PATCH') {
      // Meanwhile another tab signs in as someone else.
      b.store.set('rivspotter-account', JSON.stringify({ refresh: 'rB', profile: { id: 'u2', alias: 'Explorer 2' }, syncOn: false }));
      b.fire('storage', { key: 'rivspotter-account' });
      return { body: { id: 'u1', alias: 'Explorer 1', displayName: body.displayName } };
    }
    throw new Error('unexpected ' + method + ' ' + url);
  };
  b = browser({ server, storage: { 'rivspotter-account': JSON.stringify({ refresh: 'r1', profile: { id: 'u1', alias: 'Explorer 1' }, syncOn: false }) } });
  assert.equal(await b.account.rename('Zak'), false);
  const stored = JSON.parse(b.store.get('rivspotter-account'));
  assert.equal(stored.profile.id, 'u2');
  assert.equal(stored.profile.displayName, undefined);
  assert.equal(stored.refresh, 'rB');
});

test('trips sync both ways in the iPhone app’s format, keeping notes and visit days', async () => {
  const state = { items: [] };
  const webTrip = { id: 'c0ffee00-1111-4222-8333-444455556666', name: 'Bay Loop', stops: [
    { id: 's1', locationId: '23', slug: 'walnut-creek', name: 'Walnut Creek, CA', note: 'Coffee first', visitDate: '2026-12-01' },
    { id: 's2', locationId: '41', slug: 'bend', name: 'Bend, OR', note: '' }] };
  const b = browser({ server: journalServer(state), storage: signedIn({ 'rivspotter-trips-v1': JSON.stringify({ activeId: webTrip.id, trips: [webTrip] }) }) });
  await b.account.sync();
  const up = state.uploads.filter((c) => c.key.startsWith('trip:'));
  assert.equal(up.length, 1);
  assert.equal(up[0].key, 'trip:C0FFEE00-1111-4222-8333-444455556666');
  const payload = JSON.parse(up[0].payload);
  assert.equal(payload.id, 'C0FFEE00-1111-4222-8333-444455556666');
  assert.equal(typeof payload.createdAt, 'number');
  assert.deepEqual(payload.stops.map((s) => s.place.name), ['Walnut Creek, CA', 'Bend, OR']);
  assert.equal(payload.stops[0].note, 'Coffee first');
  assert.equal(payload.stops[0].visitDate, '2026-12-01');
  assert.equal('note' in payload.stops[1], false);
  // Nothing changed here, so the next sync uploads nothing.
  state.uploads = [];
  await b.account.sync();
  assert.deepEqual(state.uploads, []);

  // The iPhone app renames the trip and adds a stop: this browser follows, keeping its stop IDs.
  const fromPhone = { ...payload, name: 'Bay Loop, Extended', stops: [...payload.stops, { place: { id: '99', slug: 'tahoe', name: 'Tahoe, CA' }, visitID: 'AAAAAAAA-BBBB-4CCC-8DDD-EEEEEEEEEEEE' }] };
  state.items.push({ key: up[0].key, revision: 'PHONE-2', updatedAt: Date.now() + 1, deleted: false, payload: JSON.stringify(fromPhone) });
  await b.account.sync();
  const saved = JSON.parse(b.store.get('rivspotter-trips-v1'));
  assert.equal(saved.trips[0].name, 'Bay Loop, Extended');
  assert.deepEqual(saved.trips[0].stops.slice(0, 2).map((s) => s.id), ['s1', 's2']);
  assert.match(saved.trips[0].stops[2].id, /^[0-9a-f-]{36}$/i, 'a new stop gets a unique ID, not the place ID');
  assert.equal(saved.trips[0].stops[2].visitID, 'AAAAAAAA-BBBB-4CCC-8DDD-EEEEEEEEEEEE');
  assert.equal(saved.activeId, 'C0FFEE00-1111-4222-8333-444455556666');
  assert.ok(b.events.includes('rivspotter:trips-synced'));
  assert.deepEqual(state.uploads, [], 'a change from the account is not sent back');

  // Deleting the trip here sends a deletion.
  b.store.set('rivspotter-trips-v1', JSON.stringify({ activeId: null, trips: [] }));
  await b.account.sync();
  assert.deepEqual(state.uploads.map((c) => [c.key, !!c.deleted]), [[up[0].key, true]]);
});

test('a trip edited here wins over an older change from the account, and a removed trip leaves', async () => {
  const state = { items: [] };
  const id = 'AAAAAAAA-0000-4000-8000-000000000001';
  const trip = { id, name: 'Coast', createdAt: 800000000, stops: [{ id: '23', locationId: '23', slug: 'wc', name: 'Walnut Creek, CA', note: '' }] };
  const b = browser({ server: journalServer(state), storage: signedIn({ 'rivspotter-trips-v1': JSON.stringify({ activeId: id, trips: [trip] }) }) });
  await b.account.sync();
  state.uploads = [];
  // Renamed here, while the account also has a change for it: this browser's edit goes up.
  b.store.set('rivspotter-trips-v1', JSON.stringify({ activeId: id, trips: [{ ...trip, name: 'Coast Highway' }] }));
  b.fire('rivspotter:trips-edited', { type: 'rivspotter:trips-edited', detail: { ids: [id] } });
  state.items.push({ key: 'trip:' + id, revision: 'OTHER', updatedAt: 5, deleted: false, payload: JSON.stringify({ id, name: 'Old Name', createdAt: 800000000, stops: [] }) });
  await b.account.sync();
  assert.equal(JSON.parse(b.store.get('rivspotter-trips-v1')).trips[0].name, 'Coast Highway');
  assert.equal(JSON.parse(state.uploads[0].payload).name, 'Coast Highway');
  // Deleted on the phone, not edited here since: it leaves this browser.
  state.items.push({ key: 'trip:' + id, revision: 'GONE', updatedAt: Date.now() + 10, deleted: true });
  await b.account.sync();
  assert.deepEqual(JSON.parse(b.store.get('rivspotter-trips-v1')).trips, []);
});

test('older trips get an ID that syncs, and unreadable trips are left alone', async () => {
  const state = { items: [] };
  const b = browser({ server: journalServer(state), storage: signedIn({ 'rivspotter-trips-v1': JSON.stringify({ activeId: 'old-1', trips: [{ id: 'old-1', name: 'Old', stops: [] }] }) }) });
  await b.account.sync();
  const data = JSON.parse(b.store.get('rivspotter-trips-v1'));
  assert.match(data.trips[0].id, /^[0-9A-F]{8}-[0-9A-F]{4}-4[0-9A-F]{3}-[89AB][0-9A-F]{3}-[0-9A-F]{12}$/);
  assert.equal(data.activeId, data.trips[0].id);
  assert.equal(state.uploads.filter((c) => c.key.startsWith('trip:')).length, 1);
  const c = browser({ server: journalServer({ items: [] }), storage: signedIn({ 'rivspotter-trips-v1': '{not json' }) });
  await c.account.sync();
  assert.equal(c.store.get('rivspotter-trips-v1'), '{not json');
});

test('large uploads are split under the service’s request limit', async () => {
  const state = { items: [] };
  const stops = Array.from({ length: 2 }, (_, i) => ({ id: String(i), locationId: '23', slug: 'x', name: 'x', note: 'n'.repeat(200000) }));
  const trips = Array.from({ length: 6 }, (_, i) => ({ id: `AAAAAAAA-0000-4000-8000-00000000000${i}`, name: 'T' + i, createdAt: 1, stops: [stops[0]] }));
  const sizes = [];
  const b = browser({ server: journalServer(state, { onUpload: (body) => { sizes.push(JSON.stringify(body).length); } }), storage: signedIn({ 'rivspotter-trips-v1': JSON.stringify({ activeId: null, trips }) }) });
  await b.account.sync();
  assert.ok(sizes.length >= 2, 'split into several requests');
  assert.ok(sizes.every((n) => n < 1024 * 1024), 'each under 1 MB');
  assert.equal(state.uploads.length, 6);
});

test('upload sizes are measured as sent, so heavy escaping and non-ASCII text stay under the limit', async () => {
  const state = { items: [] };
  const bodies = [];
  // Quotes double when escaped; accented letters are two bytes each in UTF-8.
  const note = '"é'.repeat(60000);
  const trips = Array.from({ length: 6 }, (_, i) => ({ id: `DDDDDDDD-0000-4000-8000-00000000000${i}`, name: 'T' + i, createdAt: 1,
    stops: [{ id: '23', locationId: '23', slug: 'x', name: 'x', note }] }));
  const b = browser({ server: journalServer(state, { onUpload: (body) => { bodies.push(Buffer.byteLength(JSON.stringify(body))); } }),
    storage: signedIn({ 'rivspotter-trips-v1': JSON.stringify({ activeId: null, trips }) }) });
  await b.account.sync();
  assert.equal(state.uploads.length, 6);
  assert.ok(bodies.every((n) => n < 1024 * 1024), JSON.stringify(bodies));
});

const TRIP_ID = 'BBBBBBBB-0000-4000-8000-000000000001';
const phoneTrip = (name = 'From iPhone') => JSON.stringify({ id: TRIP_ID, name, createdAt: 800000000, stops: [{ place: { id: '23', slug: 'wc', name: 'Walnut Creek, CA' } }] });

test('a trip that can’t be stored here is retried, never deleted from the account', async () => {
  const state = { items: [{ key: 'trip:' + TRIP_ID, revision: 'P1', updatedAt: 5, deleted: false, payload: phoneTrip() }] };
  const b = browser({ server: journalServer(state), storage: signedIn() });
  // Room for the small sync ledger, but not for the trip.
  b.quota.full = (key) => key === 'rivspotter-trips-v1';
  await b.account.sync();
  assert.equal(b.store.get('rivspotter-trips-v1'), undefined);
  b.quota.full = false;
  await b.account.sync();
  assert.equal(JSON.parse(b.store.get('rivspotter-trips-v1')).trips[0].name, 'From iPhone');
  assert.equal((state.uploads || []).filter((c) => c.key.startsWith('trip:')).length, 0, 'no deletion or re-upload');
});

test('a browser that synced before trips did picks up the account’s trips once', async () => {
  const trip = { key: 'trip:' + TRIP_ID, revision: 'P1', updatedAt: 5, deleted: false, payload: phoneTrip() };
  const seen = [];
  const server = async (url, method, body) => {
    if (url === '/v1/session/refresh') return { body: { accessToken: 'a', refreshToken: body.refreshToken, expiresIn: 900 } };
    if (method === 'GET') { seen.push(url); return { body: { items: url.endsWith('since=0') ? [trip] : [], cursor: 50, more: false } }; }
    return { body: { applied: body.changes.map((c) => c.key), kept: [] } };
  };
  // The ledger an older version of the site left: the trip's revision known, its payload not kept.
  const ledger = { account: 'uA', cursor: 50, items: { [trip.key]: { revision: 'P1', updatedAt: 5, deleted: false } }, visits: {}, baseline: [] };
  const b = browser({ server, storage: signedIn({ 'rivspotter-account-sync': JSON.stringify(ledger) }) });
  await b.account.sync();
  assert.equal(seen[0], '/v1/journal?since=0');
  assert.equal(JSON.parse(b.store.get('rivspotter-trips-v1')).trips[0].name, 'From iPhone');
  await b.account.sync();
  assert.equal(seen[1], '/v1/journal?since=50', 'only once');
});

test('switching accounts in another tab mid-sync never copies trips across', async () => {
  let b;
  const server = async (url, method, body) => {
    if (url === '/v1/session/refresh') return { body: { accessToken: 'a', refreshToken: body.refreshToken, expiresIn: 900 } };
    if (method === 'GET') {
      // Another tab signs in to account B while A's journal is being read.
      b.store.set('rivspotter-account', JSON.stringify({ refresh: 'rB', profile: { id: 'uB', alias: 'B' }, syncOn: true }));
      b.fire('storage', { key: 'rivspotter-account' });
      return { body: { items: [{ key: 'trip:' + TRIP_ID, revision: 'P1', updatedAt: 5, deleted: false, payload: phoneTrip('A’s Private Trip') }], cursor: 1, more: false } };
    }
    throw new Error('nothing should upload');
  };
  b = browser({ server, storage: signedIn() });
  await b.account.sync();
  assert.equal(b.store.get('rivspotter-trips-v1'), undefined);
});

test('a trip edited during an upload gets another sync right after', async () => {
  const state = { items: [] };
  const id = 'CCCCCCCC-0000-4000-8000-000000000001';
  let b;
  const server = journalServer(state, { onUpload: () => {
    // Edited in this tab while the upload is in flight.
    b.store.set('rivspotter-trips-v1', JSON.stringify({ activeId: id, trips: [{ id, name: 'Renamed Mid-Upload', createdAt: 1, stops: [] }] }));
  } });
  b = browser({ server, storage: signedIn({ 'rivspotter-trips-v1': JSON.stringify({ activeId: id, trips: [{ id, name: 'First', createdAt: 1, stops: [] }] }) }) });
  b.timers.length = 0;
  await b.account.sync();
  assert.ok(b.timers.some((t) => t.ms === 500), 'a follow-up sync is scheduled');
  // A trip that can't upload (its place isn't in the catalog) doesn't loop.
  const c = browser({ server: journalServer({ items: [] }), storage: signedIn({ 'rivspotter-trips-v1': JSON.stringify({ activeId: null, trips: [{ id, name: 'Unknown', createdAt: 1, stops: [{ id: 'x', locationId: '999', slug: 'x', name: 'x', note: '' }] }] }) }) });
  c.timers.length = 0;
  await c.account.sync();
  assert.equal(c.timers.filter((t) => t.ms === 500).length, 0);
});

test('a trip deleted here stays deleted when an older phone edit arrives, and the deletion goes up', async () => {
  const id = 'EEEEEEEE-0000-4000-8000-000000000005';
  const trip = { id, name: 'Coast', createdAt: 1, stops: [{ id: 's1', locationId: '23', slug: 'wc', name: 'Walnut Creek, CA', note: '' }] };
  const state = { items: [] };
  const b = browser({ server: journalServer(state), storage: signedIn({ 'rivspotter-trips-v1': JSON.stringify({ activeId: id, trips: [trip] }) }) });
  await b.account.sync();
  const editedOnPhone = Date.now() + 5;
  // Deleted here with Delete Trip after the phone's edit was made, before it arrived.
  await new Promise((r) => setTimeout(r, 15));
  b.store.set('rivspotter-trips-v1', JSON.stringify({ activeId: null, trips: [] }));
  b.fire('rivspotter:trips-edited', { type: 'rivspotter:trips-edited', detail: { ids: [id] } });
  state.items.push({ key: 'trip:' + id, revision: 'P9', updatedAt: editedOnPhone, deleted: false, payload: JSON.stringify({ id, name: 'Coast Road', createdAt: 1, stops: [] }) });
  state.uploads = [];
  await b.account.sync();
  assert.deepEqual(JSON.parse(b.store.get('rivspotter-trips-v1')).trips, []);
  assert.ok(state.uploads.some((c) => c.key === 'trip:' + id && c.deleted), 'the deletion is sent');
});

test('an edit undone here before syncing still beats an older phone change, so both ends agree', async () => {
  const id = 'EEEEEEEE-0000-4000-8000-000000000006';
  const trip = { id, name: 'Coast', createdAt: 1, stops: [{ id: 's1', locationId: '23', slug: 'wc', name: 'Walnut Creek, CA', note: '' }] };
  const state = { items: [] };
  const b = browser({ server: journalServer(state), storage: signedIn({ 'rivspotter-trips-v1': JSON.stringify({ activeId: id, trips: [trip] }) }) });
  await b.account.sync();
  const deletedOnPhone = Date.now();
  await new Promise((r) => setTimeout(r, 15));
  // Moved a stop down and back up: edited, but the same as last synced.
  b.fire('rivspotter:trips-edited', { type: 'rivspotter:trips-edited', detail: { ids: [id] } });
  state.items.push({ key: 'trip:' + id, revision: 'GONE', updatedAt: deletedOnPhone, deleted: true });
  state.uploads = [];
  await b.account.sync();
  assert.equal(JSON.parse(b.store.get('rivspotter-trips-v1')).trips.length, 1);
  const sent = state.uploads.filter((c) => c.key === 'trip:' + id);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].deleted, undefined, 'the kept trip goes back up');
  assert.equal(JSON.parse(sent[0].payload).name, 'Coast');
});

test('a kept trip whose upload fails is sent again on the next sync', async () => {
  const id = 'EEEEEEEE-0000-4000-8000-000000000007';
  const trip = { id, name: 'Coast', createdAt: 1, stops: [{ id: 's1', locationId: '23', slug: 'wc', name: 'Walnut Creek, CA', note: '' }] };
  const state = { items: [] };
  let failNext = false;
  const b = browser({ server: journalServer(state, { onUpload: () => (failNext ? (failNext = false, { status: 503, body: { error: 'down' } }) : null) }),
    storage: signedIn({ 'rivspotter-trips-v1': JSON.stringify({ activeId: id, trips: [trip] }) }) });
  await b.account.sync();
  const deletedOnPhone = Date.now();
  await new Promise((r) => setTimeout(r, 15));
  b.fire('rivspotter:trips-edited', { type: 'rivspotter:trips-edited', detail: { ids: [id] } });
  state.items.push({ key: 'trip:' + id, revision: 'GONE', updatedAt: deletedOnPhone, deleted: true });
  state.uploads = []; failNext = true;
  await b.account.sync();
  assert.equal(state.uploads.length, 0, 'the first upload failed');
  await b.account.sync();
  assert.equal(state.uploads.filter((c) => c.key === 'trip:' + id && !c.deleted).length, 1, 'retried and accepted');
  state.uploads = [];
  await b.account.sync();
  assert.equal(state.uploads.filter((c) => c.key === 'trip:' + id).length, 0, 'then settled');
});

test('a trip can stop at the same place twice, and each stop keeps its own ID both ways', async () => {
  const state = { items: [] };
  const id = 'EEEEEEEE-0000-4000-8000-000000000001';
  const stop = (sid, note) => ({ id: sid, locationId: '23', slug: 'wc', name: 'Walnut Creek, CA', note });
  const loop = { id, name: 'LA and Back', createdAt: 1, stops: [stop('a', 'Out'), { id: 'b', locationId: '41', slug: 'bend', name: 'Bend, OR', note: '' }, stop('c', 'Back')] };
  const b = browser({ server: journalServer(state), storage: signedIn({ 'rivspotter-trips-v1': JSON.stringify({ activeId: id, trips: [loop] }) }) });
  await b.account.sync();
  const up = state.uploads.filter((c) => c.key.startsWith('trip:'));
  assert.equal(up.length, 1);
  assert.deepEqual(JSON.parse(up[0].payload).stops.map((s) => [s.id, s.place.id, s.note || '']), [['a', '23', 'Out'], ['b', '41', ''], ['c', '23', 'Back']]);
  // The phone moves the return stop first; the IDs (and notes) follow their stops.
  state.items.push({ key: 'trip:' + id, revision: 'P2', updatedAt: Date.now() + 10, deleted: false, payload: JSON.stringify({ id, name: 'LA and Back', createdAt: 1,
    stops: [{ id: 'c', place: { id: '23', slug: 'wc', name: 'Walnut Creek, CA' }, note: 'Back' }, { id: 'a', place: { id: '23', slug: 'wc', name: 'Walnut Creek, CA' }, note: 'Out' }, { id: 'b', place: { id: '41', slug: 'bend', name: 'Bend, OR' } }] }) });
  await b.account.sync();
  assert.deepEqual(JSON.parse(b.store.get('rivspotter-trips-v1')).trips[0].stops.map((s) => s.id + ':' + s.note), ['c:Back', 'a:Out', 'b:']);
});

test('stops from before stop IDs keep this browser\'s IDs, one per visit to a place', async () => {
  const id = 'EEEEEEEE-0000-4000-8000-000000000002';
  const mine = { id, name: 'Old', createdAt: 1, stops: [{ id: 'x1', locationId: '23', slug: 'wc', name: 'Walnut Creek, CA', note: '' }, { id: 'x2', locationId: '23', slug: 'wc', name: 'Walnut Creek, CA', note: '' }] };
  const state = { items: [{ key: 'trip:' + id, revision: 'P1', updatedAt: Date.now() + 10, deleted: false, payload: JSON.stringify({ id, name: 'Old', createdAt: 1,
    stops: [{ place: { id: '23', slug: 'wc', name: 'Walnut Creek, CA' } }, { place: { id: '23', slug: 'wc', name: 'Walnut Creek, CA' } }] }) }] };
  const b = browser({ server: journalServer(state), storage: signedIn({ 'rivspotter-trips-v1': JSON.stringify({ activeId: id, trips: [mine] }) }) });
  await b.account.sync();
  assert.deepEqual(JSON.parse(b.store.get('rivspotter-trips-v1')).trips[0].stops.map((s) => s.id), ['x1', 'x2']);
});

test('a trip deleted on the iPhone leaves this browser even when its copy here can’t sync or differs', async () => {
  const id = 'EEEEEEEE-0000-4000-8000-000000000003';
  // A stop that isn't in this browser's catalog keeps the trip pending here, so it never matches
  // what the account last sent. That used to hold back the deletion for good.
  const pending = { id, name: 'From iPhone', createdAt: 1, stops: [{ id: 's1', locationId: '999', slug: 'gone', name: 'Not Listed', note: '' }] };
  const state = { items: [] };
  const b = browser({ server: journalServer(state), storage: signedIn({ 'rivspotter-trips-v1': JSON.stringify({ activeId: id, trips: [pending] }) }) });
  await b.account.sync();
  state.items.push({ key: 'trip:' + id, revision: 'GONE', updatedAt: Date.now() + 10, deleted: true });
  await b.account.sync();
  assert.deepEqual(JSON.parse(b.store.get('rivspotter-trips-v1')).trips, []);
  assert.equal((state.uploads || []).filter((c) => c.key === 'trip:' + id && !c.deleted).length, 0, 'never sent back up');
});

test('an edit made here after the iPhone deleted the trip keeps it; one made before doesn’t', async () => {
  const id = 'EEEEEEEE-0000-4000-8000-000000000004';
  const trip = { id, name: 'Coast', createdAt: 1, stops: [{ id: 's1', locationId: '23', slug: 'wc', name: 'Walnut Creek, CA', note: '' }] };
  const state = { items: [] };
  const b = browser({ server: journalServer(state), storage: signedIn({ 'rivspotter-trips-v1': JSON.stringify({ activeId: id, trips: [trip] }) }) });
  await b.account.sync();
  // Edited in the Trips editor (which reports the trip's ID), then deleted on the phone earlier than that.
  b.store.set('rivspotter-trips-v1', JSON.stringify({ activeId: id, trips: [{ ...trip, name: 'Coast Highway' }] }));
  b.fire('rivspotter:trips-edited', { type: 'rivspotter:trips-edited', detail: { ids: [id.toLowerCase()] } });
  state.items.push({ key: 'trip:' + id, revision: 'GONE', updatedAt: Date.now() - 60_000, deleted: true });
  state.uploads = [];
  await b.account.sync();
  assert.equal(JSON.parse(b.store.get('rivspotter-trips-v1')).trips[0].name, 'Coast Highway');
  assert.equal(JSON.parse(state.uploads.find((c) => c.key === 'trip:' + id).payload).name, 'Coast Highway');
  // Edited again, then deleted on the phone afterwards: the deletion wins.
  b.store.set('rivspotter-trips-v1', JSON.stringify({ activeId: id, trips: [{ ...trip, name: 'Coast Highway 1' }] }));
  b.fire('rivspotter:trips-edited', { type: 'rivspotter:trips-edited', detail: { ids: [id] } });
  state.items.push({ key: 'trip:' + id, revision: 'GONE2', updatedAt: Date.now() + 60_000, deleted: true });
  await b.account.sync();
  assert.deepEqual(JSON.parse(b.store.get('rivspotter-trips-v1')).trips, []);
});

test('damaged trip storage is left alone and never blocks saved places', async () => {
  for (const damaged of ['{"trips":[null]}', '{"trips":[{"id":"x","name":"No Stops"}]}', '{"trips":[{"id":"x","name":"T","stops":[{"id":1}]}]}']) {
    const state = { items: [{ key: 'saved:41', revision: 'R1', updatedAt: 1, deleted: false, payload: '{}' }] };
    const b = browser({ server: journalServer(state), storage: signedIn({ 'rivspotter-trips-v1': damaged }) });
    await b.account.sync();
    assert.equal(b.store.get('rivspotter-trips-v1'), damaged);
    assert.deepEqual(JSON.parse(b.store.get('rivian-spotter-saved')), [41], damaged);
  }
});

test('the same place imported in two trips gets a different stop ID in each', async () => {
  const trip = (id) => ({ key: 'trip:' + id, revision: 'P' + id.slice(-1), updatedAt: 5, deleted: false,
    payload: JSON.stringify({ id, name: 'T', createdAt: 1, stops: [{ place: { id: '23', slug: 'wc', name: 'Walnut Creek, CA' } }] }) });
  const state = { items: [trip('FFFFFFFF-0000-4000-8000-000000000001'), trip('FFFFFFFF-0000-4000-8000-000000000002')] };
  const b = browser({ server: journalServer(state), storage: signedIn() });
  await b.account.sync();
  const [a, c] = JSON.parse(b.store.get('rivspotter-trips-v1')).trips;
  assert.notEqual(a.stops[0].id, c.stops[0].id);
});

test('visits from the iPhone app keep their real dates (Swift writes seconds since 2001)', async () => {
  const state = { items: [{ key: 'visit:ABC', revision: 'R', updatedAt: 1, deleted: false,
    payload: JSON.stringify({ id: 'ABC', type: 'RAN', visitedAt: 787000000, place: { id: '41', name: 'Bend, OR', city: 'Bend', region: 'OR' } }) }] };
  const b = browser({ server: journalServer(state), storage: signedIn() });
  await b.account.sync();
  assert.equal(new Date(b.account.state().visits[0].visitedAt).toISOString(), '2025-12-09T19:06:40.000Z');
});

test('awards are worked out from synced visits and published only on a public profile', async () => {
  const patches = [];
  const state = { items: [{ key: 'visit:ABC', revision: 'R', updatedAt: 1, deleted: false,
    payload: JSON.stringify({ id: 'ABC', type: 'RAN', visitedAt: 787000000, place: { id: '41', name: 'Bend, OR', region: 'OR' } }) }] };
  const base = journalServer(state);
  const server = async (url, method, body) => {
    if (url === '/v1/me' && method === 'PATCH') { patches.push(body); return { body: { id: 'uA', alias: 'A', isPublic: body.isPublic ?? true, awards: body.awards || [] } }; }
    return base(url, method, body);
  };
  const b = browser({ server, storage: signedIn(), withAwards: true });
  await b.account.sync();
  const earned = JSON.parse(JSON.stringify(await b.account.earnedAwards()));
  assert.deepEqual(earned.map((a) => a.id), ['first-stop', 'ran-first']);
  assert.deepEqual(patches, [], 'private: nothing sent');
  await b.account.setPublic(true);
  assert.deepEqual(patches[0], { isPublic: true });
  assert.deepEqual(patches[1].awards.map((a) => a.id), ['first-stop', 'ran-first']);
  // Already published and unchanged: a later sync sends nothing.
  await b.account.sync();
  assert.equal(patches.length, 2);
});

test('awards load on demand on pages without them, and older ledgers still match trips to visits', async () => {
  const patches = [];
  const ledger = { account: 'uA', cursor: 5, items: {}, baseline: [], tripBase: {}, visits: {
    'visit:V1': { placeId: '23', type: 'Space', region: 'CA', visitedAt: 787000000 },
    'visit:V2': { placeId: '41', type: 'RAN', region: 'OR', visitedAt: 787100000 } } };
  const trips = { activeId: null, trips: [{ id: 'AAAAAAAA-0000-4000-8000-0000000000AA', name: 'Loop', createdAt: 1, stops: [
    { id: 'a', locationId: '23', slug: 'x', name: 'x', note: '', visitID: 'V1' },
    { id: 'b', locationId: '41', slug: 'y', name: 'y', note: '', visitID: 'V2' },
    { id: 'c', locationId: '23', slug: 'x', name: 'x', note: '', visitDate: '2025-12-20' }] }] };
  const state = { items: [] };
  const base = journalServer(state);
  const server = async (url, method, body) => {
    if (url === '/v1/me' && method === 'PATCH') { patches.push(body); return { body: { id: 'uA', alias: 'A', isPublic: true, awards: body.awards || [] } }; }
    return base(url, method, body);
  };
  const b = browser({ server, storage: { 'rivspotter-account': JSON.stringify({ refresh: 'rA', profile: { id: 'uA', alias: 'A', isPublic: true }, syncOn: true }),
    'rivspotter-account-sync': JSON.stringify(ledger), 'rivspotter-trips-v1': JSON.stringify(trips) } });
  await b.account.sync();
  const sent = JSON.parse(JSON.stringify(patches.find((p) => p.awards)));
  assert.ok(sent, 'awards were published from a page without awards.js');
  const trip = sent.awards.find((a) => a.id === 'trip-complete');
  assert.ok(trip, 'visit IDs recovered from the ledger keys');
  assert.equal(new Date(trip.earnedAt).toISOString(), '2025-12-20T12:00:00.000Z', 'a visit day counts at noon UTC');
});

test('an email address waits for its link, then its choices and removal follow the account', async () => {
  let profile = { id: 'u1', alias: 'Spotter K7QX', email: null, emailPrefs: { posts: true, account: true } };
  const server = async (url, method, body) => {
    if (url === '/v1/session/refresh') return { body: { accessToken: 'a', refreshToken: 'r2', expiresIn: 900 } };
    if (url === '/v1/me/email' && method === 'POST') return body.email.includes('@') ? { body: { pending: body.email } } : { status: 400, body: { error: 'invalid_email', message: 'Enter a valid email address.' } };
    if (url === '/v1/me' && method === 'GET') return { body: profile };
    if (url === '/v1/me' && method === 'PATCH') { profile = { ...profile, emailPrefs: { ...profile.emailPrefs, ...body.emailPrefs } }; return { body: profile }; }
    if (url === '/v1/me/email' && method === 'DELETE') { profile = { ...profile, email: null }; return { body: profile }; }
    throw new Error('unexpected ' + method + ' ' + url);
  };
  const b = browser({ server, storage: { 'rivspotter-account': JSON.stringify({ refresh: 'r1', profile, syncOn: false }) } });
  assert.equal(await b.account.requestEmail('nope'), false);
  assert.equal(b.account.state().problem, 'Enter a valid email address.');
  assert.equal(await b.account.requestEmail(' zak@example.test '), true);
  assert.equal(b.account.state().pendingEmail, 'zak@example.test');
  assert.equal(b.account.state().profile.email, null, 'not the account’s until confirmed');
  // The link was opened elsewhere; coming back to the page picks it up.
  profile = { ...profile, email: 'zak@example.test' };
  await b.account.refreshProfile();
  assert.equal(b.account.state().profile.email, 'zak@example.test');
  assert.equal(b.account.state().pendingEmail, '');
  assert.equal(await b.account.setEmailPref('posts', false), true);
  assert.deepEqual(b.account.state().profile.emailPrefs, { posts: false, account: true });
  assert.equal(await b.account.removeEmail(), true);
  assert.equal(b.account.state().profile.email, null);
  assert.deepEqual(b.calls.filter((c) => c.url.includes('/v1/me')).map((c) => `${c.method} ${c.url.replace(API, '')}`),
    ['POST /v1/me/email', 'POST /v1/me/email', 'GET /v1/me', 'PATCH /v1/me', 'DELETE /v1/me/email']);
});

test('the email link page confirms the code once and drops it from the address bar', () => {
  const html = fs.readFileSync(path.join(__dirname, '../auth/email/index.html'), 'utf8');
  assert.match(html, /\/v1\/email\/confirm/);
  assert.match(html, /history\.replaceState\(null, "", location\.pathname\)/);
  assert.match(html, /<meta name="referrer" content="no-referrer">/);
  assert.match(html, /<meta name="robots" content="noindex">/);
  assert.match(html, /<h1 id="email-title">Confirming Your Email<\/h1>/);
  assert.match(fs.readFileSync(path.join(__dirname, '../build.js'), 'utf8'), /'auth\/email\/index\.html'/);
});

test('a slow profile read can’t undo a newer change, and a pending address stays with its account', async () => {
  let profile = { id: 'u1', alias: 'A', email: 'zak@example.test', emailPrefs: { posts: true, account: true } };
  let releaseRead;
  const server = async (url, method, body) => {
    if (url === '/v1/session/refresh') return { body: { accessToken: 'a', refreshToken: 'r2', expiresIn: 900 } };
    if (url === '/v1/me' && method === 'GET') { const seen = profile; await new Promise((r) => { releaseRead = r; }); return { body: seen }; }
    if (url === '/v1/me/email' && method === 'DELETE') { profile = { ...profile, email: null }; return { body: profile }; }
    if (url === '/v1/me/email' && method === 'POST') return { body: { pending: body.email } };
    throw new Error('unexpected ' + method + ' ' + url);
  };
  const b = browser({ server, storage: { 'rivspotter-account': JSON.stringify({ refresh: 'r1', profile, syncOn: false }) } });
  const read = b.account.refreshProfile();
  while (!releaseRead) await new Promise((r) => setTimeout(r, 1));
  assert.equal(await b.account.removeEmail(), true);
  releaseRead(); await read;
  assert.equal(b.account.state().profile.email, null, 'the removal stands');
  // Another tab switches accounts while this one waits for a confirmation link.
  assert.equal(await b.account.requestEmail('zak@example.test'), true);
  b.store.set('rivspotter-account', JSON.stringify({ refresh: 'rB', profile: { id: 'u2', alias: 'B', email: null }, syncOn: false }));
  b.fire('storage', { key: 'rivspotter-account' });
  assert.equal(b.account.state().pendingEmail, '');
});

test('quick email choices are sent one at a time, so the last one stands', async () => {
  let profile = { id: 'u1', alias: 'A', email: 'zak@example.test', emailPrefs: { posts: true, account: true } };
  let first = true, inFlight = 0, most = 0;
  const server = async (url, method, body) => {
    if (url === '/v1/session/refresh') return { body: { accessToken: 'a', refreshToken: 'r2', expiresIn: 900 } };
    if (url === '/v1/me' && method === 'PATCH') {
      inFlight++; most = Math.max(most, inFlight);
      const next = { ...profile, emailPrefs: { ...profile.emailPrefs, ...body.emailPrefs } };
      profile = next;
      if (first) { first = false; await new Promise((r) => setTimeout(r, 20)); }
      inFlight--;
      return { body: next };
    }
    throw new Error('unexpected ' + method + ' ' + url);
  };
  const b = browser({ server, storage: { 'rivspotter-account': JSON.stringify({ refresh: 'r1', profile, syncOn: false }) } });
  await Promise.all([b.account.setEmailPref('posts', false), b.account.setEmailPref('account', false)]);
  assert.equal(most, 1);
  assert.deepEqual(b.account.state().profile.emailPrefs, { posts: false, account: false });
});

test('a queued profile change is dropped if another tab switches accounts first', async () => {
  let release;
  const calls = [];
  const server = async (url, method, body) => {
    if (url === '/v1/session/refresh') return { body: { accessToken: 'a', refreshToken: 'r2', expiresIn: 900 } };
    calls.push(`${method} ${url}`);
    if (url === '/v1/me' && method === 'PATCH') { await new Promise((r) => { release = r; }); return { body: { id: 'u1', alias: 'A', email: 'a@example.test', emailPrefs: { posts: false, account: true } } }; }
    if (url === '/v1/me/email' && method === 'DELETE') return { body: { id: 'u2', alias: 'B', email: null } };
    throw new Error('unexpected ' + method + ' ' + url);
  };
  const b = browser({ server, storage: { 'rivspotter-account': JSON.stringify({ refresh: 'r1', profile: { id: 'u1', alias: 'A', email: 'a@example.test' }, syncOn: false }) } });
  const first = b.account.setEmailPref('posts', false);
  const second = b.account.removeEmail();
  while (!release) await new Promise((r) => setTimeout(r, 1));
  b.store.set('rivspotter-account', JSON.stringify({ refresh: 'rB', profile: { id: 'u2', alias: 'B', email: 'b@example.test' }, syncOn: false }));
  b.fire('storage', { key: 'rivspotter-account' });
  release();
  assert.equal(await first, false);
  assert.equal(await second, false);
  assert.ok(!calls.includes('DELETE /v1/me/email'), 'the new account’s address is untouched');
});

test('a slower rename can’t undo an email removal, and a link sent during an account switch isn’t shown', async () => {
  let releaseRename, releaseLink, profile = { id: 'u1', alias: 'A', email: 'a@example.test' };
  const server = async (url, method, body) => {
    if (url === '/v1/session/refresh') return { body: { accessToken: 'a', refreshToken: 'r2', expiresIn: 900 } };
    if (url === '/v1/me' && method === 'PATCH') { const next = { ...profile, displayName: body.displayName }; await new Promise((r) => { releaseRename = r; }); profile = { ...next, email: profile.email }; return { body: profile }; }
    if (url === '/v1/me/email' && method === 'DELETE') { profile = { ...profile, email: null }; return { body: profile }; }
    if (url === '/v1/me/email' && method === 'POST') { await new Promise((r) => { releaseLink = r; }); return { body: { pending: body.email } }; }
    throw new Error('unexpected ' + method + ' ' + url);
  };
  const b = browser({ server, storage: { 'rivspotter-account': JSON.stringify({ refresh: 'r1', profile, syncOn: false }) } });
  const renamed = b.account.rename('Zak');
  const removed = b.account.removeEmail();
  while (!releaseRename) await new Promise((r) => setTimeout(r, 1));
  releaseRename();
  assert.equal(await renamed, true); assert.equal(await removed, true);
  assert.equal(b.account.state().profile.email, null);
  assert.equal(b.account.state().profile.displayName, 'Zak');
  const link = b.account.requestEmail('new@example.test');
  while (!releaseLink) await new Promise((r) => setTimeout(r, 1));
  b.store.set('rivspotter-account', JSON.stringify({ refresh: 'rB', profile: { id: 'u2', alias: 'B' }, syncOn: false }));
  b.fire('storage', { key: 'rivspotter-account' });
  releaseLink();
  assert.equal(await link, false);
  assert.equal(b.account.state().pendingEmail, '');
});

test('a saved list this browser can’t store doesn’t turn into removals next sync', async () => {
  const state = { items: [{ key: 'saved:23', revision: 'R1', updatedAt: 1, deleted: false, payload: '{}' }] };
  const b = browser({ server: journalServer(state), storage: signedIn({ 'rivian-spotter-saved': '[]',
    'rivspotter-account-sync': JSON.stringify({ account: 'uA', cursor: 0, items: {}, visits: {}, baseline: [] }) }) });
  b.quota.full = (k) => k === 'rivian-spotter-saved';
  await b.account.sync();
  assert.match(b.account.state().problem, /storage is full/);
  b.quota.full = false;
  await b.account.sync();
  assert.ok(!(state.uploads || []).some((c) => c.deleted), 'nothing is deleted from the account');
  assert.deepEqual(JSON.parse(b.store.get('rivian-spotter-saved')), [23]);
});

test('removing a place the account saved under an older ID deletes that entry', async () => {
  const state = { items: [{ key: 'saved:230', revision: 'R1', updatedAt: 1, deleted: false, payload: '{}' }] };
  const b = browser({ server: journalServer(state), storage: signedIn({ 'rivian-spotter-saved': '[]',
    'rivspotter-account-sync': JSON.stringify({ account: 'uA', cursor: 0, items: {}, visits: {}, baseline: [23] }) }) });
  await b.account.sync();
  assert.deepEqual((state.uploads || []).map((c) => [c.key, !!c.deleted]), [['saved:230', true]]);
  assert.deepEqual(JSON.parse(b.store.get('rivian-spotter-saved')), []);
});

test('a trip stop the iPhone app linked to a visit shows as visited on that day', async () => {
  const id = 'C0FFEE00-2222-4222-8333-444455556666', visitId = 'A1B2C3D4-0000-4000-8000-000000000001';
  const at = new Date(2026, 10, 3, 15, 30).getTime() / 1000 - 978307200;
  const state = { items: [
    { key: 'visit:' + visitId, revision: 'V1', updatedAt: 1, deleted: false, payload: JSON.stringify({ id: visitId, place: { id: 23, name: 'Place' }, type: 'Space', visitedAt: at }) },
    { key: 'trip:' + id, revision: 'T1', updatedAt: 2, deleted: false, payload: JSON.stringify({ id, name: 'Road Trip', createdAt: 800000000,
      stops: [{ place: { id: 23, slug: 'place', name: 'Place' }, visitID: visitId }] }) },
  ] };
  const b = browser({ server: journalServer(state), storage: signedIn() });
  await b.account.sync();
  const trip = JSON.parse(b.store.get('rivspotter-trips-v1')).trips.find((t) => t.id === id);
  assert.equal(trip.stops[0].visitID, visitId);
  assert.equal(trip.stops[0].visitDate, '2026-11-03');
});

test('when storage is full, places uploaded from here stay recorded as synced', async () => {
  const state = { items: [{ key: 'saved:41', revision: 'R1', updatedAt: 1, deleted: false, payload: '{}' }] };
  const b = browser({ server: journalServer(state), storage: signedIn({ 'rivian-spotter-saved': '[23]',
    'rivspotter-account-sync': JSON.stringify({ account: 'uA', cursor: 0, items: {}, visits: {}, baseline: [] }) }) });
  b.quota.full = (k) => k === 'rivian-spotter-saved';
  await b.account.sync();
  assert.deepEqual(state.uploads.map((c) => c.key), ['saved:23']);
  // The iPhone removes 23; storage recovers. The removal stands instead of 23 going up again.
  b.quota.full = false; state.uploads = [];
  state.items.push({ key: 'saved:23', revision: 'R9', updatedAt: Date.now() + 10, deleted: true });
  await b.account.sync();
  assert.ok(!state.uploads.some((c) => c.key === 'saved:23' && !c.deleted), '23 is not uploaded again');
});
