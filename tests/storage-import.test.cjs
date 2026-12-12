'use strict';
const { test } = require('node:test'), assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path'), vm = require('node:vm');
const importer = fs.readFileSync(path.join(__dirname, '../js/storage-import.js'), 'utf8');
const bridge = fs.readFileSync(path.join(__dirname, '../storage-bridge.html'), 'utf8').match(/<script>([^]*)<\/script>/)[1];

function store(initial = {}) {
  const map = new Map(Object.entries(initial));
  return { map, getItem: k => map.has(k) ? map.get(k) : null, setItem: (k, v) => map.set(k, String(v)) };
}
function run(host, local) {
  let listener, frame, reloaded = false;
  const window = { addEventListener: (type, fn) => { if (type === 'message') listener = fn; }, removeEventListener() {} };
  const document = {
    body: { appendChild(node) { frame = node; } },
    createElement: () => ({ setAttribute() {}, remove() {}, contentWindow: {} }),
    addEventListener() {},
  };
  vm.runInNewContext(importer, { window, document, localStorage: local, location: { hostname: host, reload() { reloaded = true; } }, setTimeout() {}, JSON, Array, String, Date, Number, isFinite });
  return { get listener() { return listener; }, get frame() { return frame; }, get reloaded() { return reloaded; } };
}

test('the explorer copies saved places and trips from rivspotter.com once', () => {
  const local = store({ 'rivian-spotter-saved': '["1","2"]' });
  const page = run('app.rivspotter.com', local);
  assert.equal(page.frame.src, 'https://rivspotter.com/storage-bridge.html');
  page.listener({ origin: 'https://evil.example', source: page.frame.contentWindow, data: { type: 'rivspotter-storage', data: { 'rivspotter-trips-v1': '{"x":1}' } } });
  assert.equal(local.getItem('rivspotter-trips-v1'), null);
  page.listener({ origin: 'https://rivspotter.com', source: page.frame.contentWindow, data: { type: 'rivspotter-storage', data: {
    'rivian-spotter-saved': '["2","3"]', 'rivspotter-trips-v1': '{"trips":[]}', 'unrelated': 'x' } } });
  assert.deepEqual(JSON.parse(local.getItem('rivian-spotter-saved')), [1, 2, 3]);
  assert.equal(local.getItem('rivspotter-trips-v1'), '{"trips":[]}');
  assert.equal(local.getItem('unrelated'), null);
  assert.ok(local.getItem('rivspotter-origin-import-v1'));
  assert.equal(page.reloaded, true);
  assert.equal(run('app.rivspotter.com', local).frame, undefined, 'runs only once');
});

test('saved places under older keys join the current list', () => {
  const local = store({ 'rivian-spotter-saved': '[5]' });
  const page = run('app.rivspotter.com', local);
  page.listener({ origin: 'https://rivspotter.com', source: page.frame.contentWindow, data: { type: 'rivspotter-storage', data: {
    rivian_favorites: '[{"id":7},{"id":5}]', rivianFavorites: '["8"]' } } });
  assert.deepEqual(JSON.parse(local.getItem('rivian-spotter-saved')), [5, 7, 8]);
  assert.equal(local.getItem('rivian_favorites'), null);
  assert.equal(page.reloaded, true);
});

test('the import does nothing on other hosts and keeps existing trips', () => {
  assert.equal(run('rivspotter.com', store()).frame, undefined);
  assert.equal(run('beta.rivspotter.com', store()).frame, undefined);
  const local = store({ 'rivspotter-trips-v1': '{"mine":true}' });
  const page = run('app.rivspotter.com', local);
  page.listener({ origin: 'https://rivspotter.com', source: page.frame.contentWindow, data: { type: 'rivspotter-storage', data: { 'rivspotter-trips-v1': '{"old":true}' } } });
  assert.equal(local.getItem('rivspotter-trips-v1'), '{"mine":true}');
  assert.equal(page.reloaded, false);
});

test('the storage bridge answers only an embedding app.rivspotter.com page', () => {
  const posts = [];
  const parent = { postMessage: (message, origin) => posts.push({ message, origin }) };
  const local = store({ 'rivian-spotter-saved': '["9"]', 'theme': 'dark' });
  vm.runInNewContext(bridge, { window: { parent }, localStorage: local });
  assert.equal(posts.length, 1);
  assert.equal(posts[0].origin, 'https://app.rivspotter.com');
  assert.deepEqual(JSON.parse(JSON.stringify(posts[0].message.data)), { 'rivian-spotter-saved': '["9"]' });
  const top = {}; top.parent = top;
  vm.runInNewContext(bridge, { window: top, localStorage: local });
  assert.equal(posts.length, 1);
});
