const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const { buildPages } = require('../scripts/build-pages.cjs');
const U = require('../js/components.js');

const place = (slug, type, extra = {}) => ({ id: slug.length * 101, slug, name: slug, type, city: 'Town', state: 'CA', country: 'US', address: '1 Main St', lat: 34, lng: -118, coordinatePrecision: 'exact', status: 'open', hours: 'Mon-Sun: 9am-5pm', sourceKind: 'directory', ...extra });

test('header carries the app tabs with the map as home', () => {
  const html = U.header('Map');
  for (const [name, href] of [['Locations', '/locations/'], ['Map', '/'], ['You', '/saved.html'], ['Browse', '/regions/']])
    assert.match(html, new RegExp(`href="${href.replace(/[.]/g, '\\.')}"[^>]*>.*?<span>${name}</span>`));
  assert.match(html, /href="\/"\s+aria-current="page"/);
  const order = (page) => [...page.match(/<nav class="tab-bar".*?<details/)[0].matchAll(/<span>([A-Za-z]+)<\/span>/g)].map((m) => m[1]);
  assert.deepEqual(order(html), ['Locations', 'Map', 'Browse', 'Trips', 'You'], 'You is the last tab');
  for (const file of ['saved.html', 'about.html', 'contact.html', 'stats.html', 'changelog.html', 'privacy.html', '404.html'])
    assert.deepEqual(order(fs.readFileSync(path.join(__dirname, '..', file), 'utf8')), order(html), `${file} has the same tabs in the same order`);
  assert.doesNotMatch(html, /iPhone app/);
  for (const href of ['/updates.html', '/stats.html', '/changelog.html', '/about.html', '/contact.html'])
    assert.match(html.slice(html.indexOf('class="page-links"')), new RegExp(`href="${href.replace(/[.]/g, '\\.')}"`), `${href} is listed in the header`);
  assert.match(U.header('Explore'), /href="\/"\s+aria-current="page"/, 'old page names still mark the map tab');
});

test('secondary pages carry the same visibility tier and current page in both header menus', () => {
  const html = U.header('Changelog');
  const inline = html.match(/<nav class="page-links"[^>]*>(.*?)<\/nav>/)[1];
  const overflow = html.match(/<div class="more-list">(.*?)<\/div>/)[1];
  assert.equal(overflow, inline);
  const tierByPath = Object.fromEntries([...inline.matchAll(/href="([^"]+)" data-nav-tier="([^"]+)"/g)]
    .map(([, href, tier]) => [href, tier]));
  assert.deepEqual(tierByPath, {
    '/updates.html': 'tablet',
    '/stats.html': 'desktop',
    '/changelog.html': 'desktop',
    '/about.html': 'tablet',
    '/contact.html': 'wide',
  });
  assert.match(inline, /href="\/changelog\.html"[^>]+aria-current="page"/);
});

test('gallery and browse pages list every listed place and type', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'spotter-redesign-'));
  try {
    buildPages(dir, [place('alpha-space', 'Space'), place('bravo-outpost', 'Outpost'), place('gone', 'Space', { listed: false })]);
    const gallery = fs.readFileSync(path.join(dir, 'locations/index.html'), 'utf8');
    assert.equal((gallery.match(/class="gallery-card /g) || []).length, 2);
    assert.match(gallery, /2 places across North America/);
    assert.match(gallery, /src="\/js\/gallery\.js"/);
    const browse = fs.readFileSync(path.join(dir, 'regions/index.html'), 'utf8');
    assert.match(browse, /<h1>Browse<\/h1>/);
    assert.match(browse, /href="\/\?type=Outpost"/);
    assert.match(browse, /href="\/regions\/ca\/"/);
    assert.doesNotMatch(browse + gallery, /class="eyebrow"/);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('labels use title case, with short joining words in lowercase and units left alone', () => {
  const { titleCase } = require('../js/location-model.js');
  assert.equal(titleCase('Plan your visit'), 'Plan Your Visit');
  assert.equal(titleCase('Time-of-use rates'), 'Time-of-Use Rates');
  assert.equal(titleCase('Open to Other EVs'), 'Open to Other EVs');
  assert.equal(titleCase('Permit filed · No update since Apr 2025'), 'Permit Filed · No Update Since Apr 2025');
  assert.equal(titleCase('Average peak power (kW)'), 'Average Peak Power (kW)');
  assert.equal(titleCase('Syncing with iCloud'), 'Syncing With iCloud');
  assert.equal(titleCase('Back to the map'), 'Back to the Map');
  // Every tab, heading and button on the static pages follows it.
  for (const file of ['index.html', 'saved.html', 'trips.html', 'about.html', 'contact.html', 'stats.html', 'privacy.html', '404.html', 'offline.html']) {
    const html = fs.readFileSync(path.join(__dirname, '..', file), 'utf8');
    for (const [, tag, text] of html.matchAll(/<(h[1-4]|button|label|summary|option|th)\b[^>]*>([^<]{3,60})<\/\1>/g)) {
      const label = text.trim();
      if (!label || /[.!?]$/.test(label) || label.includes('${')) continue;
      assert.equal(label, titleCase(label), `${file}: <${tag}> “${label}”`);
    }
  }
});
