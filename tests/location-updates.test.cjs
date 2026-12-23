const test=require('node:test'),assert=require('node:assert/strict');
const {publicEntry,append}=require('../scripts/update-location-feed.cjs');
const {renderFeed}=require('../scripts/build-location-updates.cjs');
const {cleanFeed}=require('../js/location-update-feed.js');
const dynamicViews=require('../js/dynamic-views.js')(require('../js/location-model.js'),require('../js/components.js'),null);
const event=(changes=[],kind='changed')=>({eventId:'a'.repeat(64),id:'test',name:'Test Station',type:'Rivian Adventure Network',city:'Test',state:'CA',url:'https://rivspotter.com/locations/test/',kind,changes});
const options={date:'2026-10-21',sourceDates:{places:'2026-10-21',charging:'2026-10-21'}};
const empty=()=>({schemaVersion:1,days:[]});
test('public updates omit map pin and precision changes, including pin-only entries',()=>{
 const pins=[{field:'Map pin',before:[1,2],after:[3,4]},{field:'Pin precision',before:'city',after:'exact'}];
 assert.equal(publicEntry(event(pins)),null);
 const entry=publicEntry(event([...pins,{field:'Charger count',before:4,after:8}]));
 assert.deepEqual(entry.lines,['Charger count: 8 (previously 4).']);
 const feed=append(empty(),[event(pins)],options);assert.equal(feed.days.length,0);assert.equal(feed.latestCheck.date,options.date);
});
test('average power and ambiguous check-ins do not create public updates',()=>{
 const changes=[
  {field:'Average peak power (kW)',before:194,after:195},
  {field:'Reported charger condition',before:'unknown',after:'operational'},
  {field:'Reported charger condition',before:'offline',after:'inoperable'}
 ];
 assert.equal(publicEntry(event(changes)),null);
 const mixed=publicEntry(event([...changes,{field:'Maximum power (kW)',before:200,after:300},
  {field:'Connector types',before:'4 CCS',after:'4 NACS'}]));
 assert.deepEqual(mixed.lines,['Maximum power (kW): 300 (previously 200).','Connector types: 4 NACS (previously 4 CCS).']);
 assert.equal(mixed.chargerReport,false);
 for(const [before,after] of [['operational','offline'],['inoperable','operational']]) {
  const entry=publicEntry(event([{field:'Reported charger condition',before,after}]));
  assert.equal(entry.chargerReport,true);
  assert.match(entry.lines[0],/^Charger update:/);
 }
});
test('public updates keep rating-only changes and keep ratings in mixed updates',()=>{
 const rating={field:'Rating',before:'A',after:'B'};
 const power={field:'Average peak power (kW)',before:194,after:195};
 const hours={field:'Charging hours',after:'24 hours'};
 const ratingOnly=publicEntry(event([rating]));
 assert.deepEqual(ratingOnly.lines,['Rating: B (previously A).']);
 const mixed=publicEntry(event([power,rating,hours]));
 assert.deepEqual(mixed.lines,['Rating: B (previously A).','Charging hours: 24 hours — details added.']);
 const feed=append(empty(),[event([rating,power])],options);
 assert.deepEqual(cleanFeed(feed),feed);
 for(const render of [renderFeed,dynamicViews.renderFeed]) {
  assert.match(render(feed),/Rating: B \(previously A\)\./);
  assert.doesNotMatch(render(feed),/Average peak power/);
 }
});
test('individual charger configuration is public while observation metadata is private',()=>{
 const old={name:'1A',connector:'CCS',powerKw:300,observedAt:'2026-10-21'};
 const reread={...old,observedAt:'2026-10-22',availability:'unknown'};
 const change=after=>event([{field:'Individual chargers',before:[old],after:[after]}]);
 assert.equal(publicEntry(change(reread)),null);
 assert.match(publicEntry(change({...reread,connector:'NACS'})).lines[0],/^Charger 1A: NACS/);
});
test('both renderers filter cached history and distinguish an empty latest day from no filter matches',()=>{
 const feed=append(empty(),[event([{field:'Visiting hours',after:'9am–5pm'}])],options);
 const [day]=feed.days,[entry]=day.entries;
 const latest={...options,date:'2026-10-22'};
 const noisy={...feed,latestCheck:latest,days:[
  {date:latest.date,entries:[{...entry,chargerReport:true,lines:['Average peak power (kW): 195.','Charger update: Unknown (previously operational).']}]},
  {...day,entries:[{...entry,lines:[...entry.lines,'Average peak power (kW): 195 (previously 194).']}]}
 ]};
 assert.deepEqual(cleanFeed(noisy).days,[day]);
 assert.deepEqual(append(noisy,[],latest).days,[day]);
 for(const render of [renderFeed,dynamicViews.renderFeed]) {
  const html=render(noisy);
  assert.match(html,/No notable changes in the latest check\./);
  assert.match(html,/Visiting hours: 9am–5pm/);
  assert.doesNotMatch(html,/id="day-2026-10-22"|Average peak power|Charger update/);
 }
});
test('daily public feed deduplicates events without discarding history',()=>{
 const one=append(empty(),[event([{field:'Charger count',before:4,after:8}])],options);
 assert.deepEqual(append(one,[event([{field:'Charger count',before:4,after:8}])],options),one);
 const back=append(append(one,[event([{field:'Charger count',before:8,after:4}])].map(e=>({...e,eventId:'b'.repeat(64)})),options),[event([{field:'Charger count',before:4,after:8}])],options);
 assert.deepEqual(back.days[0].entries.map(e=>e.id),['a'.repeat(64),'b'.repeat(64),'a'.repeat(64)],'the same change after another one is recorded again, in order');
 const two=append(one,[],{...options,date:'2026-10-22'});assert.equal(two.days.length,1);assert.equal(two.latestCheck.date,'2026-10-22');
 assert.throws(()=>append(two,[],options),/backward/);
});
test('a charger count that keeps alternating stops being posted',()=>{
 const flip=(before,after,id)=>({...event([{field:'Charger count',before,after}]),eventId:id.repeat(64)});
 let feed=empty();
 for(const [day,e] of [['20',flip(10,8,'a')],['21',flip(8,10,'b')],['22',flip(10,8,'a')],['23',flip(8,10,'b')],['24',flip(10,8,'a')],['25',flip(8,10,'b')]])feed=append(feed,[e],{...options,date:'2026-10-'+day});
 assert.equal(feed.days.flatMap(d=>d.entries).length,4);
 const other=append(feed,[flip(10,12,'c')],{...options,date:'2026-10-26'});
 assert.equal(other.days.flatMap(d=>d.entries).length,5,'a new count is still posted');
});
test('coming soon and opening events survive pin exclusion',()=>{
 const added={...event([],'added'),details:{'Location status':'planned'}};
 assert.equal(publicEntry(added).kind,'coming-soon');
 assert.equal(publicEntry(event([],'now-active')).kind,'now-active');
});
test('public feed allowlists fields and blocks foreign links',()=>{
 const e={...event([],'added'),email:'private@example.com',snapshot:{secret:true},details:{Address:'123 Main St'}};
 const entry=publicEntry(e);assert.ok(!JSON.stringify(entry).includes('private'));assert.ok(!('snapshot' in entry));assert.equal(entry.url,'/locations/test/');
 assert.throws(()=>publicEntry({...e,url:'https://evil.example/locations/test/'}),/Invalid/);
});
test('rendered feed escapes source text, preserves details and offers filters',()=>{
 const e=event([{field:'Visiting hours',before:null,after:'<script>alert(1)</script>'}]);
 const html=renderFeed(append(empty(),[e],options));
 assert.ok(html.includes('&lt;script&gt;'));assert.ok(!html.includes('<script>alert'));
 assert.ok(html.includes('update-search'));assert.ok(html.includes('update-type'));assert.ok(html.includes('/changelog.html'));
});
test('seeded public feed has no suppressed updates, empty days, or private delivery data',()=>{
 const feed=require('../data/location-updates.json');
 assert.deepEqual(cleanFeed(feed),feed);
 assert(feed.days.some(day=>day.entries.some(entry=>entry.lines.length===1&&entry.lines[0].startsWith('Rating: '))));
 assert.ok(!/zak@|submissionId|alreadySent|send-response/.test(JSON.stringify(feed)));
});

test('the Updates page shows each location once a day with its latest change, like the digest', () => {
  const {renderFeed} = require('../js/location-update-feed.js');
  const base = {locationId: '9', name: 'Corte Madera, CA', type: 'Rivian Adventure Network', city: 'Corte Madera', region: 'CA', url: '/locations/corte-madera/', kind: 'changed'};
  const feed = {schemaVersion: 1, latestCheck: {date: '2026-12-16', sourceDates: {places: '2026-12-16', charging: '2026-12-16'}}, days: [{date: '2026-12-16', entries: [
    {...base, id: 'a'.repeat(64), lines: ['Charger count: 10 (previously 8).', 'Rating: A (previously B).']},
    {...base, id: 'b'.repeat(64), lines: ['Charger count: 8 (previously 10).']}]}]};
  const M = {escapeHtml: s => String(s).replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`), formatDate: d => d};
  const html = renderFeed(M, feed);
  assert.equal(html.match(/data-update-card/g).length, 1);
  assert.match(html, /1 location in the latest report/);
  assert.match(html, /Charger count: 8 \(previously 10\)\. Changed twice\./);
  assert.match(html, /Rating: A \(previously B\)\./);
});

test('merged update cards follow recorded order, keep shared labels and lists, and keep the charger-report notice', () => {
  const {mergeEntries} = require('../js/location-update-feed.js');
  const base = {locationId: '5', name: 'X', type: 'Rivian Adventure Network', url: '/locations/x/', kind: 'changed'};
  const day = entries => [{date: '2026-12-16', entries: entries.map((lines, i) => ({...base, id: String(i).repeat(64), lines}))}];
  assert.deepEqual(mergeEntries(day([['Rating: A — details added.'], ['Rating: No longer published (previously A).'], ['Rating: B — details added.']]))[0].lines, ['Rating: B — details added. Changed 3 times.']);
  // Two fields share the Special hours label, and list changes add up: every line stays.
  assert.equal(mergeEntries(day([['Special hours: Closed Dec 25 (previously open).', 'Special hours: Holiday hours apply (previously none).']]))[0].lines.length, 2);
  assert.equal(mergeEntries(day([['Services: Added Tire service.'], ['Services: no longer lists Car wash.']]))[0].lines.length, 2);
  // The latest entry names the card, so a rename shows the new name.
  const renamed = mergeEntries([{date: '2026-12-16', entries: [{...base, id: 'a'.repeat(64), name: 'Zeta', lines: ['Rating: A (previously B).']}, {...base, id: 'b'.repeat(64), name: 'Alpha', lines: ['Name: Alpha (previously Zeta).']}]}])[0];
  assert.equal(renamed.name, 'Alpha');
  // A charger report merged into an entry that had none still carries the availability notice.
  assert.equal(mergeEntries(day([['Rating: A (previously B).'], ['Charger update: Offline (previously operational).']]))[0].chargerReport, true);
});

test('the checked-in feed lists repeated same-day changes in the order they happened', () => {
  // Each repeat's "previously" must match the location's line before it, so last-entry-wins is right.
  const feed = require('../data/location-updates.json');
  for (const day of feed.days) {
    const byLocation = new Map();
    for (const entry of day.entries) for (const line of entry.lines) {
      const m = line.match(/^((?:Charging prices: [^:]+|Charger count|Rating)): (.*) \(previously (.*)\)\.$/);
      if (!m) continue;
      const key = `${entry.kind}:${entry.locationId}:${m[1]}`;
      if (byLocation.has(key)) assert.equal(m[3], byLocation.get(key), `${day.date} ${entry.name} ${m[1]}`);
      byLocation.set(key, m[2]);
    }
  }
});
