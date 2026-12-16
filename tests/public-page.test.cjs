'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const P = require('../js/public-page.js');
const { DEFINITIONS } = require('../js/awards.js');

const places = [{ id: '41', aliases: ['9'], slug: 'palo-alto', name: 'Palo Alto Space' }, { id: '7', aliases: [], slug: 'yosemite', name: 'Yosemite Outpost' }];
const base = { handle: 'current-heading', id: 'u1', name: 'Current Heading', alias: 'Spotter 3JZ6', avatarUrl: null, memberSince: Date.UTC(2026, 11, 2),
  sections: { checkIns: false, awards: false, posts: false, baseCamp: false } };

test('the address comes from the path', () => {
  assert.equal(P.handleFrom('/u/zak-winnick'), 'zak-winnick');
  assert.equal(P.handleFrom('/u/zak-winnick-2/'), 'zak-winnick-2');
  assert.equal(P.handleFrom('/u/Zak'), null);
  assert.equal(P.handleFrom('/u/a/b'), null);
});

test('with every section off, the page shows only the name, picture and member date', () => {
  const html = P.pageHtml(base, { places, definitions: DEFINITIONS });
  assert.match(html, /<h1>Current Heading<\/h1>/);
  assert.match(html, /Spotter 3JZ6 · Member Since December 2026/);
  assert.doesNotMatch(html, /pp-stats|pp-awards|Base Camp|pp-filters/);
  assert.match(html, /hasn’t shared any activity/);
});

test('sections that are on fill the stats, awards and a month-by-month timeline', () => {
  const data = { ...base, sections: { checkIns: true, awards: true, posts: true, baseCamp: true },
    baseCamp: { placeId: '9', name: 'Palo Alto Space', city: 'Palo Alto', region: 'CA' },
    checkIns: [{ placeId: '41', name: 'Palo Alto Space', city: 'Palo Alto', region: 'CA', type: 'Space', at: Date.UTC(2026, 11, 12, 22, 14) },
      { placeId: '9', name: 'Palo Alto Space', city: 'Palo Alto', region: 'CA', type: 'Space', at: Date.UTC(2026, 10, 9, 19) },
      { placeId: '7', name: 'Yosemite Outpost', city: 'Groveland', region: 'CA', type: 'Outpost', at: Date.UTC(2026, 9, 18) }],
    awards: [{ id: 'first-stop', earnedAt: Date.UTC(2026, 9, 18) }],
    posts: [{ id: 'p1', placeId: '7', kind: 'review', text: 'Quiet <b>morning</b>.', createdAt: Date.UTC(2026, 10, 22), photoUrl: null }] };
  const html = P.pageHtml(data, { places, definitions: DEFINITIONS });
  // Old IDs (aliases) count as the same place and link to its page.
  assert.deepEqual(P.stats(data, P.indexPlaces(places)), [['Check-Ins', 3], ['Places', 2], ['States', 1], ['Awards', 1]]);
  assert.deepEqual(P.stats({ posts: [1, 2], awards: [1] }), [['Awards', 1], ['Posts', 2]]);
  assert.match(html, /<a class="pp-camp" href="\/locations\/palo-alto\/">.*Base Camp · Palo Alto Space/);
  assert.match(html, /First Stop/);
  assert.match(html, /Quiet &lt;b&gt;morning&lt;\/b&gt;\./, 'review text is escaped');
  const months = [...html.matchAll(/<h3 class="pp-month">([^<]+)</g)].map((m) => m[1]);
  assert.deepEqual(months, ['December 2026', 'November 2026', 'October 2026']);
  assert.match(html, /Checked In · Dec 12 · \d{1,2}:\d{2} [AP]M/);
  assert.match(html, /tone-outpost/);
  assert.match(html, /data-pp-filter="post"/);
  const only = P.pageHtml(data, { places, definitions: DEFINITIONS, filter: 'award' });
  assert.equal((only.match(/class="pp-event"/g) || []).length, 1);
});

test('every award symbol has an icon', () => {
  for (const d of DEFINITIONS) assert.ok(P.AWARD_ICONS[d.symbol], d.symbol);
});

test('the shell is kept out of search and loads the page script', () => {
  const shell = fs.readFileSync(path.join(__dirname, '../profile.html'), 'utf8');
  assert.match(shell, /<meta name="robots" content="noindex, nofollow">/);
  assert.match(shell, /\/js\/public-page\.js/);
});
