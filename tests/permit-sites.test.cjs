'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const M = require('../js/location-model.js');
const U = require('../js/components.js');
const { informationFor } = require('../scripts/ios-place-information.cjs');
const api = () => import('../scripts/refresh-coming-soon.mjs');
const permits = () => import('../scripts/permit-sites.mjs');

const site = (overrides = {}) => ({ city: 'Bozeman', state: 'MT', address: '100 Main St', stage: 'permit-filed', reportedOn: '2026-10-20',
  sourceUrl: 'https://x.com/rantracker/status/1', lat: 45.68, lng: -111.04, coordinateSource: 'test geocode', sourceName: 'RAN Tracker',
  sourceProfile: 'https://x.com/rantracker', ...overrides });
const announcement = { city: 'Bozeman', state: 'MT', latitude: 45.67, longitude: -111.05 };

test('the permit file is validated before anything is published', async () => {
  const { validatePermitSites } = await permits();
  const file = s => ({ schemaVersion: 1, source: { name: 'RAN Tracker', url: 'https://x.com/rantracker' }, sites: [s] });
  assert.doesNotThrow(() => validatePermitSites(file(site())));
  for (const bad of [site({ stage: 'rumored' }), site({ sourceUrl: 'https://example.com/post' }), site({ lat: undefined }),
    site({ address: ' ' }), site({ state: 'XX' }), site({ reportedOn: 'Oct 20' })]) assert.throws(() => validatePermitSites(file(bad)));
  assert.throws(() => validatePermitSites({ ...file(site()), sites: [site(), site()] }), /Duplicate/);
  assert.equal(require('../data/permit-sites.json').schemaVersion, 1);
});

test('a permit for an announced city pins the announcement at the permit address', async () => {
  const { mergePlanned } = await api();
  const [p] = mergePlanned([], [announcement], '2026-10-23', [], {}, { permits: [site()] });
  assert.equal(p.planningSource, 'rivian-coming-soon');
  assert.equal(p.coordinatePrecision, 'permit-address');
  assert.deepEqual([p.lat, p.lng], [45.68, -111.04]);
  assert.equal(p.permit.stageLabel, 'Permit filed');
  assert.equal(p.permit.sourceUrl, 'https://x.com/rantracker/status/1');
  assert.ok(M.isMapped(p));
  assert.equal(M.getDirectionsUrl(p), null);
  assert.equal(M.chargingSummary(p), 'Coming Soon · Permit filed');
});

test('a permit Rivian hasn’t announced is listed on its own and keeps its identity once announced', async () => {
  const { mergePlanned } = await api();
  const [permitOnly] = mergePlanned([], [], '2026-10-23', [], {}, { permits: [site()] });
  assert.equal(permitOnly.planningSource, 'permit-filing');
  assert.equal(permitOnly.status, 'planned');
  assert.match(permitOnly.sourceId, /^PERMIT-MT-bozeman-/);
  const html = U.chargingDetails(permitOnly);
  assert.match(html, /Coming Soon · Permit filed/);
  assert.match(html, /hasn’t announced Bozeman, MT/);
  assert.match(html, /100 Main St/);
  assert.match(html, /https:\/\/x\.com\/rantracker\/status\/1/);
  // Rivian later announces the city: one record, same ID and link, now an announcement.
  const later = mergePlanned([], [announcement], '2026-11-01', [permitOnly], {}, { permits: [site()] });
  assert.equal(later.length, 1);
  assert.equal(later[0].id, permitOnly.id);
  assert.equal(later[0].slug, permitOnly.slug);
  assert.equal(later[0].planningSource, 'rivian-coming-soon');
  assert.equal(later[0].firstSeen, '2026-10-23');
});

test('two filings in one announced city stay separate and leave the announcement generic', async () => {
  const { mergePlanned } = await api();
  const merged = mergePlanned([], [announcement], '2026-10-23', [], {}, { permits: [site(), site({ address: '9 Oak Ave', sourceUrl: 'https://x.com/rantracker/status/2' })] });
  assert.equal(merged.length, 3);
  assert.equal(merged.find(p => p.planningSource === 'rivian-coming-soon').permit, undefined);
  assert.equal(merged.filter(p => p.planningSource === 'permit-filing').length, 2);
});

test('a permit-only site is promoted when its station opens, and drops out if removed from the file', async () => {
  const { mergePlanned } = await api();
  const [permitOnly] = mergePlanned([], [], '2026-10-23', [], {}, { permits: [site()] });
  const station = { ...permitOnly, id: 9, slug: 'ran-bozeman-station', sourceId: 'US-RIV-L9', planningSource: undefined, permit: undefined, status: 'unknown',
    address: '100 Main St, Bozeman, MT', coordinatePrecision: 'map-pin', chargerCount: 6, maxKw: 300, firstSeen: '2026-12-01' };
  const report = {}, [opened] = mergePlanned([station], [], '2026-12-01', [permitOnly], report, { permits: [site()] });
  assert.equal(opened.id, permitOnly.id);
  assert.equal(opened.sourceId, 'US-RIV-L9');
  assert.equal(report.promoted.length, 1);
  const removed = mergePlanned([], [], '2026-10-24', [permitOnly], {}, { permits: [] }).find(p => p.id === permitOnly.id);
  assert.equal(removed.listed, false);
});

test('refreshing permits after a promotion keeps distinct local permits only', async () => {
  const { mergePlanned, retainedComingSoonRows } = await api();
  const permit = site();
  const earlier = mergePlanned([], [announcement], '2026-10-23', [], {}, { permits: [permit] });
  const station = { ...earlier[0], id: 9, slug: 'ran-bozeman-station', sourceId: 'US-RIV-L9',
    planningSource: undefined, permit: undefined, status: 'unknown',
    address: '100 Main Street, Bozeman, MT', displayAddress: '100 Main Street',
    coordinatePrecision: 'map-pin', chargerCount: 6, firstSeen: '2026-12-01' };
  const published = mergePlanned([station], [announcement], '2026-12-01', earlier, {}, { permits: [permit] });
  const [promoted] = published;
  assert.equal(promoted.id, earlier[0].id);
  assert.equal(published.length, 1);

  const separatePermit = site({ address: '102 Main St', sourceUrl: 'https://x.com/rantracker/status/2' });
  const records = mergePlanned(published, retainedComingSoonRows(published), '2026-12-02', published, {},
    { retained: true, permits: [permit, separatePermit] });
  assert.deepEqual(records.filter(p => p.status === 'planned').map(p => p.permit.address), [separatePermit.address]);
  assert.deepEqual(records.find(p => p.sourceId === station.sourceId), promoted);
});

test('promoted permits keep their identity when a shopping center uses different addresses or pins', async () => {
  const { mergePlanned, retainedComingSoonRows } = await api();
  const permit = site();
  const earlier = mergePlanned([], [announcement], '2026-10-23', [], {}, { permits: [permit] });
  const [permitOnly] = mergePlanned([], [], '2026-10-23', [], {}, { permits: [permit] });
  const separatePermit = site({ address: '102 Main St', reportedOn: '2026-12-02' });

  for (const facts of [{ address: '100 Main Street', lat: 45.684 }, { address: '200 Market Ave', lat: 45.6801 }]) {
    const station = { ...earlier[0], ...facts, id: 9, slug: 'ran-bozeman-station', sourceId: 'US-RIV-L9',
      planningSource: undefined, permit: undefined, status: 'unknown',
      coordinatePrecision: 'map-pin', chargerCount: 6, firstSeen: '2026-12-01' };
    const [published] = mergePlanned([station], [announcement], '2026-12-01', earlier, {}, { permits: [permit] });
    assert.equal(published.id, earlier[0].id);
    assert.equal(published.promotion.permitSourceId, permitOnly.sourceId);

    // A saved refresh may already have promoted the city without recording the permit identity.
    const { permitSourceId, ...oldPromotion } = published.promotion;
    for (const existing of [published, { ...published, promotion: oldPromotion }]) {
      const records = mergePlanned([existing], retainedComingSoonRows([existing]), '2026-12-02', [existing], {},
        { retained: true, permits: [permit, separatePermit] });
      assert.deepEqual(records.filter(p => p.status === 'planned').map(p => p.permit.address), [separatePermit.address]);
      assert.deepEqual(records.find(p => p.sourceId === station.sourceId), published);
    }
  }
});

test('the app gets the permit facts, source link, and pin', async () => {
  const { mergePlanned } = await api();
  const [p] = mergePlanned([], [], '2026-10-23', [], {}, { permits: [site()] });
  const [section] = informationFor(p);
  assert.equal(section.title, 'Site status');
  assert.equal(section.sourceURL, 'https://x.com/rantracker/status/1');
  assert.deepEqual(section.facts.find(f => f.title === 'Status'), { title: 'Status', value: 'Permit filed' });
  assert.deepEqual(section.facts.find(f => f.title === 'Address'), { title: 'Address', value: '100 Main St' });
});

test('adding a permit site through the helper validates and replaces the same address', async () => {
  const { upsertSite } = await import('../scripts/add-permit-site.mjs');
  const empty = { schemaVersion: 1, source: { name: 'RAN Tracker', url: 'https://x.com/rantracker' }, sites: [] };
  const { sourceName, sourceProfile, ...entry } = site();
  const once = upsertSite(empty, entry);
  const twice = upsertSite(once, { ...entry, stage: 'permit-approved' });
  assert.equal(twice.sites.length, 1);
  assert.equal(twice.sites[0].stage, 'permit-approved');
  assert.throws(() => upsertSite(empty, { ...entry, stage: 'rumored' }));
});

test('old reports read as no recent update, and reported-open sites say Rivian doesn’t list them', async () => {
  const { mergePlanned } = await api();
  const [old] = mergePlanned([], [], '2026-10-23', [], {}, { permits: [site({ reportedOn: '2023-06-07' })] });
  assert.equal(old.permit.stalled, true);
  assert.equal(M.permitLabel(old), 'Permit filed · No update since Jun 2023');
  assert.match(U.chargingDetails(old), /No update since June 7, 2023/);
  const [recent] = mergePlanned([], [], '2026-10-23', [], {}, { permits: [site({ reportedOn: '2026-01-01' })] });
  assert.equal(recent.permit.stalled, undefined);
  const [open] = mergePlanned([], [], '2026-10-23', [], {}, { permits: [site({ stage: 'reported-open', reportedOn: '2026-05-08' })] });
  assert.equal(M.permitLabel(open), 'Reported open · Not on Rivian’s map');
  assert.match(U.chargingDetails(open), /Rivian’s charging map doesn’t list it/);
  const [named] = mergePlanned([], [], '2026-10-23', [], {}, { permits: [site({ siteName: 'Palisades Village', addressNote: 'main address of Palisades Village' })] });
  assert.match(U.chargingDetails(named), /Palisades Village[\s\S]*main address of Palisades Village/);
});

test('funding-awarded sites explain NEVI funding, and map-only sites cite the tracker’s map', async () => {
  const { mergePlanned } = await api(), { validatePermitSites } = await permits();
  const mapUrl = 'https://www.google.com/maps/d/viewer?mid=example';
  const file = s => ({ schemaVersion: 1, source: { name: 'RAN Tracker', url: 'https://x.com/rantracker', mapUrl }, sites: [s] });
  assert.doesNotThrow(() => validatePermitSites(file(site({ stage: 'funding-awarded', sourceUrl: mapUrl }))));
  assert.throws(() => validatePermitSites({ ...file(site()), source: { name: 'RAN Tracker', url: 'https://x.com/rantracker', mapUrl: 'https://example.com/map' } }));
  const [p] = mergePlanned([], [], '2026-10-23', [], {}, { permits: [site({ stage: 'funding-awarded', sourceUrl: mapUrl, fromMap: true })] });
  assert.equal(M.permitLabel(p), 'Coming Soon · Funding awarded');
  const html = U.chargingDetails(p);
  assert.match(html, /NEVI/);
  assert.match(html, /RAN Tracker’s map/);
});

test('the published inventory includes every change in the permit file', async () => {
  // Fails when data/permit-sites.json changes without `npm run refresh:permits`, which would leave
  // the change unpublished until the next daily refresh.
  const { applyPermitSites } = await import('../scripts/apply-permit-sites.mjs'), { loadPermitSites } = await permits();
  const published = require('../data/charging.json');
  const facts = list => list.filter(p => p.status === 'planned').map(p => JSON.stringify([p.sourceId, p.lat, p.lng, p.coordinatePrecision,
    p.permit && [p.permit.stage, p.permit.address, p.permit.reportedOn, p.permit.sourceUrl, p.permit.siteName, p.permit.addressNote]])).sort();
  assert.deepEqual(facts(published), facts(applyPermitSites(published, loadPermitSites().sites, new Date().toISOString().slice(0, 10))),
    'Run npm run refresh:permits && npm run build, then commit the data files');
});

test('applying permit sites leaves operating stations and announcement dates alone', async () => {
  const { applyPermitSites } = await import('../scripts/apply-permit-sites.mjs');
  const published = require('../data/charging.json');
  const applied = applyPermitSites(published, [], '2099-01-01');
  const operating = list => list.filter(p => p.status !== 'planned');
  assert.deepEqual(operating(applied), operating(published));
  for (const p of applied.filter(p => p.planningSource === 'rivian-coming-soon'))
    assert.equal(p.lastVerified, published.find(o => o.sourceId === p.sourceId).lastVerified);
});

test('a report from someone other than the tracker credits them', async () => {
  const { loadPermitSites, validatePermitSites } = await permits();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'permits-'));
  const file = path.join(dir, 'permit-sites.json');
  const source = { name: 'RAN Tracker', url: 'https://x.com/rantracker' };
  const own = { city: 'Las Vegas', state: 'NV', address: '5990 Centennial Center Blvd', stage: 'under-construction', reportedOn: '2026-12-19',
    sourceUrl: 'https://x.com/Scott_Allison/status/2134316596617425224', lat: 36.27, lng: -115.26, coordinateSource: 'test geocode',
    sourceName: 'Scott Allison', sourceProfile: 'https://x.com/Scott_Allison' };
  const { sourceName, sourceProfile, ...tracker } = { ...own, city: 'Henderson', address: '1 Main St', sourceUrl: 'https://x.com/rantracker/status/2' };
  fs.writeFileSync(file, JSON.stringify({ schemaVersion: 1, source, sites: [own, tracker] }));
  const loaded = loadPermitSites(file).sites;
  assert.deepEqual(loaded.map(s => [s.city, s.sourceName, s.sourceProfile]), [
    ['Las Vegas', 'Scott Allison', 'https://x.com/Scott_Allison'], ['Henderson', 'RAN Tracker', 'https://x.com/rantracker']]);
  assert.throws(() => validatePermitSites({ schemaVersion: 1, source, sites: [{ ...own, sourceProfile: undefined }] }), /go together/);
  assert.throws(() => validatePermitSites({ schemaVersion: 1, source, sites: [{ ...own, sourceProfile: 'https://example.com/x' }] }), /X profile/);
});
