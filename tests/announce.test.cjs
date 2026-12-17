const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const A = require('../scripts/announce.cjs');
const ran = (id, extra = {}) => ({id, slug: `ran-${id}`, name: `Town ${id}, CA`, type: 'RAN', city: `Town ${id}`, state: 'CA', status: 'open', listed: true, chargerCount: 8, maxKw: 300, roamer: {connectorSummary: '8 NACS'}, ...extra});
const entry = (id, kind, extra = {}) => ({id: `e${id}${kind}`, locationId: String(id), name: `Town ${id}, CA`, type: 'Rivian Adventure Network', city: `Town ${id}`, region: 'CA', url: `/locations/ran-${id}/`, kind, lines: ['Line.'], ...extra});
const feed = days => ({schemaVersion: 1, days});
const ledger = (extra = {}) => ({enabled: true, x: {since: '2026-12-01', posted: [], ...extra}, email: {lastDate: '2026-12-08'}});

test('openings, announcements and additions become one post each; repeats and moved-on sites do not', () => {
  const f = feed([{date: '2026-12-12', entries: [entry(1, 'now-active'), entry(2, 'coming-soon'), entry(3, 'added'), entry(4, 'changed'), entry(5, 'coming-soon')]},
    {date: '2026-11-30', entries: [entry(6, 'now-active')]}]);
  const current = [ran(1), ran(2, {status: 'planned'}), ran(3), ran(4), ran(5, {status: 'open'}), ran(6)];
  const items = A.candidates(f, ledger({posted: [{locationId: '3', kind: 'new-listing'}]}), current);
  // 3 already posted, 4 is a routine change, 5 opened since it was announced, 6 is before the cutoff.
  assert.deepEqual(items.map(i => i.key), ['1:opened', '2:coming-soon']);
});

test('a queued opening the feed missed is posted once, while it stays live', () => {
  const q = ledger({queue: [{locationId: '9', kind: 'opened'}]});
  assert.deepEqual(A.candidates(feed([]), q, [ran(9)]).map(i => i.key), ['9:opened']);
  assert.equal(A.candidates(feed([]), {...q, x: {...q.x, posted: [{locationId: '9', kind: 'opened'}]}}, [ran(9)]).length, 0);
  assert.equal(A.candidates(feed([]), q, [ran(9, {status: 'planned'})]).length, 0);
});

test('a single opening names the place, specs and link; several become a summary', () => {
  const [one] = A.candidates(feed([{date: '2026-12-12', entries: [entry(1, 'now-active')]}]), ledger(), [ran(1)]);
  assert.equal(A.postText([one]), 'Rivian Adventure Network charging is now open in Town 1, CA.\n\n8 chargers, up to 300 kW.\n\n8 NACS.\n\nhttps://app.rivspotter.com/locations/ran-1/');
  const many = A.candidates(feed([{date: '2026-12-12', entries: [1, 2, 3].map(i => entry(i, 'now-active'))}]), ledger(), [ran(1), ran(2), ran(3)]);
  const text = A.postText(many);
  assert.match(text, /^New on RivSpotter\n\n3 Rivian Adventure Network locations now open: Town 1, CA \/ Town 2, CA \/ Town 3, CA\n\nhttps:\/\/app\.rivspotter\.com\/updates\.html$/);
  assert(A.weight(text) <= 280);
  assert.doesNotMatch(text, /Roamer|—/);
  const lots = A.candidates(feed([{date: '2026-12-12', entries: Array.from({length: 30}, (_, i) => entry(i + 10, 'now-active'))}]), ledger(), Array.from({length: 30}, (_, i) => ran(i + 10)));
  assert.match(A.postText(lots), /30 Rivian Adventure Network locations now open\n/);
});

test('the digest covers every day since the last one, with links to each location', () => {
  const f = feed([{date: '2026-12-10', entries: [entry(1, 'now-active')]}, {date: '2026-12-12', entries: [entry(2, 'changed')]}, {date: '2026-12-07', entries: [entry(3, 'changed')]}]);
  const body = A.emailBody(f, {since: '2026-12-08', through: '2026-12-13'});
  assert.match(body, /\*\*Your location update · December 13\*\*/);
  assert.match(body, /Changes since December 8\./);
  assert.match(body, /## Now active\n\n### Town 1, CA/);
  assert.match(body, /- Line\./);
  assert.doesNotMatch(body, /Town 3/);
  assert.match(body, /\[View location\]\(https:\/\/app\.rivspotter\.com\/locations\/ran-2\/\)/);
  assert.match(require('../scripts/email-template.cjs').render(body), /Town 1, CA/);
  assert.equal(A.emailSubject('2026-12-13'), 'Your RivSpotter Update for December 13');
});

test('the digest waits for the first refresh from 5 AM Pacific', () => {
  assert.equal(A.pacificDate(new Date('2026-12-14T06:00:00Z')), '2026-12-13');
  assert.equal(A.pacificHour(new Date('2026-12-14T14:30:00Z')), 6);
});

test('the ledger starts switched off and seeded with what Codex already posted', () => {
  const l = JSON.parse(fs.readFileSync('ops/announcements.json', 'utf8'));
  assert.equal(typeof l.enabled, 'boolean');
  assert(l.x.posted.some(p => p.place === 'San Marcos, TX' && p.kind === 'coming-soon'));
  assert.equal(A.SENDER, 'digest@rivianspotter.com');
  assert.equal(A.RECIPIENT, 'zak@winnick.io');
});

test('changes found after the morning digest go in the next one, and nothing is emailed twice', () => {
  const f = feed([{date: '2026-12-14', entries: [entry(1, 'changed'), entry(2, 'now-active')]}, {date: '2026-12-13', entries: [entry(3, 'changed')]}]);
  // The Dec 13 digest went out at 5 AM with only entry 3; entry 1 landed on Dec 14 at 5 AM, entry 2 at 1 PM.
  const window = {since: '2026-12-13', through: '2026-12-14', sent: {'2026-12-13': ['e3changed']}};
  assert.deepEqual(A.digestEntries(f, window).flatMap(d => d.entries.map(e => e.id)), ['e1changed', 'e2now-active']);
  const body = A.emailBody(f, window);
  assert.match(body, /Town 1, CA/);
  assert.match(body, /Town 2, CA/);
  assert.doesNotMatch(body, /Town 3/);
  // Once entry 1 is sent with the Dec 14 digest, only entry 2 (added after it) is left for Dec 15.
  assert.deepEqual(A.digestEntries(f, {since: '2026-12-14', through: '2026-12-15', sent: {'2026-12-14': ['e1changed']}}).flatMap(d => d.entries.map(e => e.id)), ['e2now-active']);
  // The same change on another day is a new event and is emailed again.
  const repeat = feed([{date: '2026-12-15', entries: [entry(3, 'changed')]}, {date: '2026-12-14', entries: [entry(3, 'changed')]}]);
  assert.deepEqual(A.digestEntries(repeat, {since: '2026-12-14', through: '2026-12-15', sent: {'2026-12-14': ['e3changed']}}).map(d => d.date), ['2026-12-15']);
  // A ledger without a sent list still skips the day it last covered.
  assert.equal(A.digestEntries(f, {since: '2026-12-14', through: '2026-12-15'}).length, 0);
});

test('the ledger records which digest entries were already emailed', () => {
  const {email} = JSON.parse(fs.readFileSync('ops/announcements.json', 'utf8'));
  assert.match(email.lastDate, /^\d{4}-\d{2}-\d{2}$/);
  assert.ok(email.from <= email.lastDate);
  for (const [date, ids] of Object.entries(email.sent)) {
    assert.ok(date >= email.from && date <= email.lastDate);
    assert.ok(ids.every(id => /^[a-f0-9]{64}$/.test(id)));
  }
});

test('a digest spanning several days lists each location once, with its latest change', () => {
  const f = feed([
    {date: '2026-12-16', entries: [entry(1, 'changed', {id: 'a3', lines: ['Charger update: Offline (previously operational).']})]},
    {date: '2026-12-15', entries: [entry(1, 'changed', {id: 'a2', lines: ['Charger update: Reported as working again (previously offline).']}), entry(2, 'changed', {lines: ['Rating: A (previously B).']})]},
    {date: '2026-12-14', entries: [entry(1, 'changed', {id: 'a1', lines: ['Charger update: Reported as working again (previously offline).', 'Charging prices: Charging: $0.43/kWh (previously not published).']})]}]);
  const merged = A.mergeEntries(A.digestEntries(f, {since: '2026-12-14', through: '2026-12-16', sent: {}}));
  assert.deepEqual(merged.map(e => e.locationId), ['1', '2']);
  assert.deepEqual(merged[0].lines, ['Charger update: Offline (previously operational). Changed 3 times since December 14.',
    'Charging prices: Charging: $0.43/kWh (previously not published).']);
  assert.deepEqual(merged[1].lines, ['Rating: A (previously B).']);
  const body = A.emailBody(f, {since: '2026-12-14', through: '2026-12-16', sent: {}});
  assert.equal(body.match(/### Town 1, CA/g).length, 1);
  assert.match(body, /^2 updated$/m);
});

test('same-day changes merge in recorded order, and schedules stay with their price', () => {
  // A day's entries are in the order they were recorded: the later one wins.
  const day = {date: '2026-12-16', entries: [
    entry(1, 'changed', {id: 'a', lines: ['Rating: B (previously C).']}),
    entry(1, 'changed', {id: 'b', lines: ['Rating: A (previously B).']})]};
  assert.deepEqual(A.mergeEntries([day])[0].lines, ['Rating: A (previously B). Changed twice since December 16.']);
  const prices = {date: '2026-12-16', entries: [entry(2, 'changed', {lines: [
    'Charging prices: Charging: $0.50/kWh (previously $0.45/kWh).', 'Current schedule (local time): all day $0.50.',
    'Charging prices: Rivian vehicles: $0.40/kWh (previously $0.38/kWh).', 'Current schedule (local time): all day $0.40.']})]};
  assert.deepEqual(A.mergeEntries([prices])[0].lines, [
    'Charging prices: Charging: $0.50/kWh (previously $0.45/kWh).', 'Current schedule (local time): all day $0.50.',
    'Charging prices: Rivian vehicles: $0.40/kWh (previously $0.38/kWh).', 'Current schedule (local time): all day $0.40.']);
});

test('a change recorded after the morning digest is new even when it repeats an earlier one', () => {
  const f = feed([{date: '2026-12-16', entries: [
    entry(1, 'changed', {id: 'up', lines: ['Charger update: Reported as working again (previously offline).']}),
    entry(1, 'changed', {id: 'down', lines: ['Charger update: Offline (previously operational).']}),
    entry(1, 'changed', {id: 'up', lines: ['Charger update: Reported as working again (previously offline).']})]}]);
  const left = A.digestEntries(f, {since: '2026-12-16', through: '2026-12-17', sent: {'2026-12-16': ['up', 'down']}});
  assert.equal(left[0].entries.length, 1);
  assert.match(A.mergeEntries(left)[0].lines[0], /working again/);
});
