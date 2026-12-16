const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path');
const awards = require('../js/awards.js');
const shared = require('./fixtures/award-cases.json');

test('the shared award cases match the iPhone app', () => {
  for (const c of shared.cases) {
    const got = awards.earned({ visits: c.visits, trips: c.trips.map((t) => t.stops), catalog: shared.catalog })
      .map((a) => ({ id: a.id, earnedAt: new Date(a.earnedAt).toISOString().replace('.000Z', 'Z') }));
    assert.deepEqual(got, c.expected, c.name);
  }
});

test('the site’s award definitions are the shared ones', () => {
  assert.deepEqual(awards.DEFINITIONS, shared.definitions.awards);
  for (const d of awards.DEFINITIONS) assert.match(d.name, /^[A-Z]/);
});

test('visit times read the iPhone app’s dates and older ISO text', () => {
  assert.equal(new Date(awards.visitTime(787000000)).toISOString(), '2025-12-09T19:06:40.000Z');
  assert.equal(awards.visitTime('2026-12-01T10:00:00Z'), Date.UTC(2026, 11, 1, 10));
  assert.equal(awards.visitTime(Date.UTC(2026, 0, 1)), Date.UTC(2026, 0, 1));
  assert.equal(awards.visitTime('nope'), null);
});

test('the You page loads awards before the account, and the offline cache has it', () => {
  const html = fs.readFileSync(path.join(__dirname, '../saved.html'), 'utf8');
  assert.match(html, /<script defer src="\/js\/awards\.js"><\/script><script defer src="\/js\/account\.js"><\/script>/);
  assert.match(html, /id="award-results"/);
  assert.match(fs.readFileSync(path.join(__dirname, '../service-worker.js'), 'utf8'), /'\/js\/awards\.js'/);
});
