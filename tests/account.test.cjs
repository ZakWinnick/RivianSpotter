const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path'), vm = require('node:vm');

const source = fs.readFileSync(path.join(__dirname, '../js/account.js'), 'utf8');
const API = 'https://nap82e5n7f.execute-api.us-east-1.amazonaws.com';

// Runs js/account.js in a stand-in browser with a stand-in account service.
function browser({ origin = 'https://beta.rivspotter.com', storage = {}, server } = {}) {
  const store = new Map(Object.entries(storage));
  const calls = [], events = [];
  const localStorage = { getItem: (k) => (store.has(k) ? store.get(k) : null), setItem: (k, v) => store.set(k, String(v)), removeItem: (k) => store.delete(k) };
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
    document: { readyState: 'complete', getElementById: () => null, addEventListener() {}, head: { append() {} } },
    crypto: require('node:crypto').webcrypto, setTimeout: () => 0, clearTimeout() {}, Event: class { constructor(t) { this.type = t; } }, confirm: () => true });
  vm.runInContext(source, context);
  return { account: window.RivAccount, store, calls, events };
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
  assert.match(html, /<script defer src="\/js\/account\.js"><\/script><script defer src="\/js\/app\.js/);
  assert.match(html, /<span>You<\/span>/);
  for (const page of ['index.html', 'dynamic.html']) assert.match(fs.readFileSync(path.join(__dirname, '..', page), 'utf8'), /\/js\/account\.js/);
  assert.match(fs.readFileSync(path.join(__dirname, '../service-worker.js'), 'utf8'), /'\/js\/account\.js'/);
});
