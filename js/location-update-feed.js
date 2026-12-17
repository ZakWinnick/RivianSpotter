/* Shared public Updates filtering and rendering for current and cached feeds. */
(function(root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.SpotterLocationUpdates = factory();
})(typeof globalThis !== 'undefined' ? globalThis : this, function() {
'use strict';

const noise = new Set(['Average peak power (kW)', 'Map pin', 'Pin precision', 'Map location']);
const visitorFields = new Set([
  'Name', 'Location type', 'Address', 'City', 'State or province', 'Country', 'Postal code',
  'Local time zone', 'Visiting hours', 'Service hours', 'Charging hours', 'Charger access hours',
  'Hours exceptions', 'Dated hours exceptions', 'Phone', 'Services', 'Visit options',
  'Location status', 'Service status', 'Official page', 'Booking link', 'Directions link',
  'Charger count', 'Maximum power (kW)', 'Connector types', 'Individual chargers',
  'Rivian-only access', 'Reported vehicle access', 'Site features', 'Pricing', 'Idle fee', 'Rating'
]);
const stopped = value => /^(?:offline|inoperable)$/i.test(value || '');

function meaningfulChange({field, before, after}) {
  if (field !== 'Reported charger condition') return visitorFields.has(field);
  return (stopped(after) && !stopped(before)) ||
    (stopped(before) && /^operational$/i.test(after || ''));
}

function meaningfulLine(line) {
  const label = line.split(':', 1)[0];
  if (noise.has(label)) return false;
  if (label !== 'Charger update') return true;
  // Older feeds contain rendered sentences instead of structured status changes.
  const status = line.match(/^Charger update: (.*?)(?: \(previously (.*?)\))?\.$/i);
  if (!status) return false;
  const [, current, previous] = status;
  return meaningfulChange({
    field: 'Reported charger condition',
    before: previous,
    after: current === 'Reported as working again' ? 'operational' : current
  });
}

function cleanEntry(entry) {
  const lines = entry.lines.filter(meaningfulLine);
  if (entry.kind === 'changed' && !lines.length) return null;
  return {...entry, lines, chargerReport: lines.some(line => line.startsWith('Charger update:'))};
}

function cleanFeed(feed) {
  return {...feed, days: feed.days
    .map(day => ({...day, entries: day.entries.map(cleanEntry).filter(Boolean)}))
    .filter(day => day.entries.length)};
}

/** The part of an update line that names what changed ("Charger update", "Charging prices: Charging"). */
const topic = line => (line.match(/^(Charging prices: [^:]+|[^:]+):/) || [null, line])[1];
/** "Charger update: Offline (previously operational)." -> {value: 'offline', previous: 'operational'};
 *  "Rating: A — details added." -> {value: 'a', previous: null}. Anything else has no value. */
const status = v => /^reported (?:as working again|operational)$/.test(v) ? 'operational' : v;
function values(line) {
  const m = line.match(/^(?:Charging prices: [^:]+|[^:]+): (.*?)(?: \(previously (.*)\)| — (details added))?\.$/);
  if (!m || (!m[2] && !m[3] && !/^Charger update:/.test(line))) return {};
  return {value: status(m[1].toLowerCase()), previous: m[2] ? status(m[2].toLowerCase()) : null};
}
/** Labels shared by more than one field ("Special hours" covers two), so their lines aren't
 *  successive values of one thing. */
const SHARED = new Set(['Special hours']);
/** A feed day lists its entries by name, not by time. When one topic changed more than once that
 *  day, put the changes in order by following each one's "previously" back to the one before. */
function chain(group, known) {
  const left = [...group], ordered = [];
  let ambiguous = false;
  while (left.length) {
    const last = ordered.length ? ordered[ordered.length - 1].value : known;
    let i = last === undefined ? -1 : left.findIndex(o => o.previous === last);
    if (i < 0) i = left.findIndex(o => !left.some(p => p !== o && p.value !== undefined && p.value === o.previous));
    // Changes that undo each other (8 to 10, 10 to 8) with nothing before them can't be put in order.
    if (i < 0 && !ordered.length && left.length > 1) ambiguous = true;
    ordered.push(...left.splice(Math.max(i, 0), 1));
  }
  ordered.ambiguous = ambiguous;
  return ordered;
}
/** One entry per location and kind: a digest covering several days would otherwise list a place
 *  once per day. Each topic keeps its latest line (and a price keeps its own schedule), noting
 *  when it changed more than once. */
function mergeEntries(days, note = (times, from) => `Changed ${times === 2 ? 'twice' : `${times} times`}.`) {
  const merged = new Map();
  for (const day of [...days].sort((a, b) => a.date.localeCompare(b.date))) {
    for (const e of day.entries) {
      const key = `${e.kind}:${e.locationId}`;
      const m = merged.get(key) || {...e, topics: new Map()};
      Object.assign(m, {name: e.name, type: e.type, city: e.city, region: e.region, url: e.url});
      let parent = null;
      const seen = new Set();
      for (const line of e.lines) {
        // A pricing schedule belongs to the price line just before it.
        if (/^Current schedule/.test(line) && parent) { parent.schedule = line; continue; }
        const t = topic(line);
        if (!m.topics.has(t)) m.topics.set(t, []);
        parent = {date: day.date, line, schedule: null, ...values(line)};
        // Two lines with one label in one entry are different fields: keep every line of that label.
        if (seen.has(t) || SHARED.has(t)) m.topics.get(t).separate = true;
        seen.add(t);
        m.topics.get(t).push(parent);
      }
      merged.set(key, m);
    }
  }
  return [...merged.values()].map(({topics, ...e}) => ({...e, lines: [...topics.values()].flatMap(all => {
    // Lines that aren't one value replacing another (lists, shared labels) are all kept.
    if (all.separate || all.some(o => o.value === undefined)) {
      return [...new Set(all.flatMap(o => o.schedule ? [o.line, o.schedule] : [o.line]))];
    }
    let known, ordered = [], unsure = false;
    for (const date of [...new Set(all.map(o => o.date))]) {
      const day = chain(all.filter(o => o.date === date), known);
      unsure = day.ambiguous;
      ordered.push(...day);
      known = ordered[ordered.length - 1].value;
    }
    const latest = ordered[ordered.length - 1], times = ordered.length;
    if (unsure) {
      // Say what moved without claiming where it ended.
      const shown = [...new Set(ordered.map(o => /^Charger update:/.test(o.line) ? o.value
        : o.line.match(/^(?:Charging prices: [^:]+|[^:]+): (.*) \(previously /)?.[1]).filter(Boolean))];
      return [`${topic(latest.line)}: went back and forth between ${shown.join(' and ')}. ${note(times, ordered[0].date)}`];
    }
    const line = times > 1 ? `${latest.line} ${note(times, ordered[0].date)}` : latest.line;
    return latest.schedule ? [line, latest.schedule] : [line];
  })})).map(e => ({...e, chargerReport: e.lines.some(line => line.startsWith('Charger update:'))}))
    .sort((a, b) => a.name.localeCompare(b.name));
}

const labels = {
  added: 'Added to the Map', 'coming-soon': 'Coming Soon', 'now-active': 'Now Active',
  changed: 'Details Updated', relisted: 'Back on the Map', 'no-longer-listed': 'No Longer Listed'
};

function renderFeed(M, feed) {
  const e=M.escapeHtml;
  feed=cleanFeed(feed);
  // One card per location and kind each day, as in the email digest.
  feed={...feed,days:feed.days.map(day=>({...day,entries:mergeEntries([day])}))};
  const entries=feed.days.flatMap(d=>d.entries),types=[...new Set(entries.map(x=>x.type))].sort();
  const latest=feed.latestCheck;
  const locationDate=latest && [latest.sourceDates.places,latest.sourceDates.charging].filter(Boolean).sort()[0];
  const freshness=locationDate?`Latest location information: <time datetime="${e(locationDate)}">${M.formatDate(locationDate)}</time>.`:'The first location report is on its way.';
  const detailDate=latest?.sourceDates.chargingDetails;
  const coverage=latest?.partialDetails?' Some charging details retain their last available information.':'';
  const count=feed.days[0]?new Set(feed.days[0].entries.map(x=>x.locationId)).size:0;
  const defaultResult=!latest
    ? 'No recorded changes yet.'
    : feed.days[0]?.date!==latest.date
      ? 'No notable changes in the latest check.'
      : `${count} location${count===1?'':'s'} in the latest report`;
  function card(entry) {
    const url=/^\/locations\/[a-z0-9-]+\/$/.test(entry.url)?entry.url:'/locations/';
    const summaries=entry.lines.filter(line=>!line.startsWith('Current schedule (local time):'));
    const extra=[...summaries.slice(3),...entry.lines.filter(line=>line.startsWith('Current schedule (local time):'))];
    const lines=summaries.slice(0,3).map(line=>`<li>${e(line)}</li>`);
    const rest=extra.length?`<details class="update-more"><summary>All Changes (${entry.lines.length})</summary><ul>${extra.map(line=>`<li>${e(line)}</li>`).join('')}</ul></details>`:'';
    const kind=labels[entry.kind] || 'Details Updated';
    return `<article class="location-update" data-update-card data-type="${e(entry.type)}" data-kind="${e(entry.kind)}" data-search="${e([entry.name,entry.city,entry.region,entry.type].join(' ').toLowerCase())}"><div class="update-card-top"><span class="update-kind update-kind-${e(entry.kind)}">${kind}</span><span class="update-type">${e(entry.type)}</span></div><h3><a href="${e(url)}">${e(entry.name)}</a></h3>${entry.city&&!entry.name.includes(entry.city)?`<p class="update-locality">${e([entry.city,entry.region].filter(Boolean).join(', '))}</p>`:''}<ul>${lines.slice(0,3).join('')}</ul>${rest}${entry.chargerReport?'<p class="update-caveat">Reported at the daily check; not live charger availability.</p>':''}<a class="update-location-link" href="${e(url)}">View location <span aria-hidden="true">→</span></a></article>`;
  }
  return `<header class="page-header updates-header"><h1>Location Updates</h1><p>New places, coming-soon announcements, and changes to the stops you know.</p></header><div class="updates-intro"><p>${freshness}${detailDate&&detailDate!==locationDate?` Charging details: ${M.formatDate(detailDate)}.`:''}${coverage} Checked daily.</p><a href="/">Open the Map</a></div><div class="updates-toolbar" data-update-controls hidden><div class="form-field"><label for="update-search">Find a Location</label><input id="update-search" type="search" placeholder="City, state, or location" autocomplete="off"></div><div class="form-field"><label for="update-type">Location Type</label><select id="update-type"><option value="">All Location Types</option>${types.map(type=>`<option value="${e(type)}">${e(type)}</option>`).join('')}</select></div><div class="form-field"><label for="update-kind">Show</label><select id="update-kind"><option value="">All Changes</option>${Object.entries(labels).map(([kind,label])=>`<option value="${kind}">${label}</option>`).join('')}</select></div><button type="button" class="button" id="update-reset">Reset</button></div><p class="updates-result" id="update-results" role="status" aria-live="polite" data-default-result="${e(defaultResult)}">${e(defaultResult)}</p><div class="updates-timeline">${feed.days.map(day=>`<section class="updates-day" data-update-day id="day-${e(day.date)}"><div class="updates-date"><h2><time datetime="${e(day.date)}">${M.formatDate(day.date)}</time></h2><span>${new Set(day.entries.map(x=>x.locationId)).size} locations</span><a href="#day-${e(day.date)}" aria-label="Link to ${M.formatDate(day.date)} report">#</a></div><div class="updates-grid">${day.entries.map(card).join('')}</div></section>`).join('')}</div><p class="notice" id="updates-empty" hidden>No updates match these filters. Try another location or reset your filters.</p><p class="updates-note">Dates show when changes were recorded on RivSpotter. A newly listed location may already be open. Looking for website improvements? <a href="/changelog.html">Read the changelog.</a></p>`;
}

return {cleanEntry, cleanFeed, meaningfulChange, mergeEntries, renderFeed};
});
