'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const ROOT=path.resolve(__dirname,'..');
const api=require('../scripts/refresh-locations.cjs');
const {render}=require('../scripts/generate-data.cjs');
const load=file=>JSON.parse(fs.readFileSync(path.join(ROOT,'data',file),'utf8'));
const fixture='<h1>Plan your next visit</h1><article><h3><template id="P:3"></template></h3><p>1230 Brea Mall</p><p>Brea, CA 92821</p><p>(657) 413-4079\nMon–Sat: 10am–8pm\nSun: Closed</p><a href="/demo-drive/book?locationId=test">Book</a></article><div hidden id="S:3"><a href="/spaces/brea">Brea, CA</a></div>';
test('parse streamed headings and entity-decoded facts without executing embedded code',()=>{const [x]=api.parseDirectory(fixture,{minimum:1});assert.equal(x.name,'Brea, CA');assert.equal(x.slug,'brea');assert.equal(x.bookingUrl,'https://rivian.com/demo-drive/book?locationId=test');assert.match(x.publishedText,/657/);});
test('abort for unresolved headings, incomplete snapshots and duplicate directory links',()=>{assert.throws(()=>api.parseDirectory(fixture),/Incomplete/);assert.throws(()=>api.parseDirectory(fixture.replace('id="S:3"','id="S:4"'),{minimum:1}),/Unresolved/);assert.throws(()=>api.parseDirectory(fixture+fixture,{minimum:1}),/Duplicate/);assert.throws(()=>api.parseDirectory(fixture.replace('Plan your next visit','Error'),{minimum:1}),/heading/);});
test('directory fetch retries invalid or failed responses but never accepts incomplete data',async()=>{
 let calls=0;const waits=[];
 const result=await api.fetchDirectory({get:async()=>{calls++;if(calls===1)return '<html>temporary error</html>';if(calls===2)throw Error('HTTP 503');return fixture;},wait:async ms=>waits.push(ms),minimum:1});
 assert.equal(result.raw[0].slug,'brea');assert.equal(calls,3);assert.deepEqual(waits,[5000,15000]);
 calls=0;await assert.rejects(api.fetchDirectory({get:async()=>{calls++;return '<html>error</html>';},wait:async()=>{},minimum:1}),/Directory heading missing/);assert.equal(calls,3);
 calls=0;await assert.rejects(api.fetchDirectory({get:async()=>{calls++;throw Object.assign(Error('rate limited'),{status:429});},wait:async()=>{},minimum:1}),/rate limited/);assert.equal(calls,1);
});
test('safe official URLs reject executable schemes and misleading hosts',()=>{for(const u of ['javascript:alert(1)','https://rivian.com.attacker.test/x','http://rivian.com/x','https://user@rivian.com/x'])assert.throws(()=>api.officialUrl(u));assert.equal(api.officialUrl('/spaces/brea'),'https://rivian.com/spaces/brea');});
test('normalize equivalent published street notation without matching city-only placeholders',()=>{assert(api.sameAddress('4398 112 Ave SE','4398 112th Avenue SE'));assert(api.sameAddress('N59 W13500 Manhardt Drive, Suite 100','N59 W 13500 Manhardt Drive'));assert(api.sameAddress('7340 South Kyrene Road Suite 111','Suite 111, 7340 South Kyrene Road'));assert(api.sameAddress('6955 NW 52nd St','6955 Northwest 52nd Street'));assert(api.sameAddress('3275 E Winslow Ave S# 100','3275 East Winslow Avenue'));assert(!api.sameAddress('Phoenix, AZ','Phoenix, AZ'));assert(!api.sameAddress('123 Main St','124 Main Street'));assert(!api.sameAddress('123 Main St','123 Other Street'));});
test('keep general and service schedules separate and date exceptions exact',()=>{const x=api.hoursFields('(587) 407-1920\nClosed on 10/12\nGeneral hours\nMon–Sat: 9am–5pm\nSun: Closed\nService hours\nMon–Fri: 8am–5pm\nSat–Sun: Closed');assert.equal(x.hours,'Mon–Sat: 9am–5pm\nSun: Closed');assert.equal(x.serviceHours,'Mon–Fri: 8am–5pm\nSat–Sun: Closed');assert.deepEqual(x.hoursExceptions,['Closed on 10/12']);});
test('withhold stale detail coordinates when current street address differs',()=>{const r=api.directoryRecord({slug:'test',name:'Scottsdale, AZ',address:'15051 N Kierland Blvd',cityLine:'Scottsdale, AZ 85254',publishedText:'Mon–Sun: 10am–8pm',sourceUrl:'https://rivian.com/spaces/test'}, {faq:[],business:{address:{streetAddress:'6502 E Monte Cristo Ave',addressRegion:'AZ'},geo:{latitude:33.63,longitude:-111.93}}}, [],'2026-10-14');assert.equal(r.lat,null);assert.equal(r.lng,null);assert.equal(r.verificationStatus,'needs-review');assert.equal(r.coordinatePrecision,'unknown');});
test('stable IDs, duplicate aliases and unmatched legacy facts remain bounded',()=>{const legacy=[{id:4,name:'Place',state:'CA',city:'Town',address:'123 Main St',lat:1,lng:2,hours:'invented'},{id:8,name:'Duplicate',state:'CA',address:'123 Main Street'},{id:10,name:'Unknown',state:'CA',address:'900 Old Rd',lat:3,lng:4,hours:'old'}];const r=api.reconcile([{slug:'new',address:'123 Main St',city:'Town',state:'CA',capabilities:['service']}],legacy,'2026-10-14');assert.equal(r.records[0].id,4);assert.deepEqual(r.records[0].legacyIds,[8]);const old=r.records.find(x=>x.id===10);assert.equal(old.hours,null);assert.equal(old.lastVerified,null);assert.equal(old.lat,null);assert.equal(old.verificationStatus,'needs-review');assert.equal(old.legacySnapshot.hours,'old');});
test('browser dataset equals canonical inventory byte-for-byte under deterministic rendering',()=>{const records=load('locations.json');assert.equal(fs.readFileSync(path.join(ROOT,'js/locations.js'),'utf8'),render(records));assert.deepEqual(require('../js/locations.js'),records);});
test('all official directory records are present once with evidence and current source date',()=>{const records=load('locations.json'),summary=load('refresh-summary.json');const official=records.filter(x=>x.sourceKind==='directory');assert.equal(official.length,summary.directoryCount);assert(summary.directoryCount>=100);assert.deepEqual(official.map(x=>x.slug).sort(),summary.directorySlugs.slice().sort());for(const raw of summary.officialDirectory){const x=official.find(x=>x.slug===raw.slug);assert.equal(x.sourceUrl,raw.sourceUrl);if(x.retainedDetail){assert.ok(x.lastVerified<=summary.date);continue;}assert.equal(x.listedAddress??x.address,raw.address);if(x.listedAddress)assert.match(x.notes.join(' '),/directory lists/);assert.equal(x.lastVerified,summary.date);}assert.equal(summary.detailSources.length,summary.directoryCount);});
test('all historical browser IDs remain accessible as canonical IDs or aliases',()=>{const records=load('locations.json'),history=load('location-history.json');const ids=records.flatMap(x=>[x.id,...(x.legacyIds||[])]);assert.equal(new Set(ids).size,ids.length);for(const old of history.baseline.browser)assert(ids.includes(old.id),`Missing old ID ${old.id}`);assert.equal(new Set(records.map(x=>x.slug)).size,records.length);});
test('coordinates are authoritative address matches, never inherited legacy guesses',()=>{const records=load('locations.json');for(const x of records){if(x.coordinatePrecision==='exact'){assert.equal(typeof x.lat,'number');assert.equal(typeof x.lng,'number');assert.match(x.coordinateSource,/^https:\/\/rivian\.com\/spaces\//);assert.notEqual(x.sourceKind,'legacy');}else if(x.coordinatePrecision==='map-pin'){assert.equal(typeof x.lat,'number');assert.equal(typeof x.lng,'number');if(x.coordinateMethod==='listed-address'){const pin=require('../scripts/listed-address-pins.json')[x.slug];assert(pin);assert.equal(x.coordinateSource,pin.source);assert.equal(x.address,pin.address);assert.equal(x.city,pin.city);assert.equal(x.state,pin.state);assert.equal(x.country,pin.country);assert.equal(x.lat,pin.lat);assert.equal(x.lng,pin.lng);}else{assert.equal(x.coordinateSource,x.officialDirectionsUrl);assert.match(x.coordinateSource,/^https:\/\/maps\.app\.goo\.gl\//);}}else{assert.equal(x.lat,null);assert.equal(x.lng,null);}}});
test('supplemental service schedules and planned states do not become general opening hours',()=>{const records=load('locations.json');const service=records.filter(x=>x.sourceKind==='service-map');assert(service.length>30);for(const x of service){assert.equal(x.hours,null);assert.deepEqual(x.capabilities,['service']);assert.equal(x.bookingUrl,null);assert.equal(x.sourceUrl,'https://rivian.com/spaces/calgary-service-demo-center');}});
test('every current field follows schema and all action/source URLs use safe official hosts',()=>{const records=load('locations.json');for(const x of records){for(const k of ['slug','name','type','state','country','address','city','coordinatePrecision','timezone','hours','serviceHours','phone','services','capabilities','status','rivianUrl','bookingUrl','sourceUrl','lastVerified','verificationStatus','notes','hoursExceptions'])assert(k in x,`${x.id} missing ${k}`);assert(['verified','needs-review'].includes(x.verificationStatus));assert(['open','planned','temporarily-closed','closed','unknown'].includes(x.status));assert(x.capabilities.every(c=>['see-vehicles','demo-drive','service','outpost','charging'].includes(c)));assert.doesNotThrow(()=>new Intl.DateTimeFormat('en',{timeZone:x.timezone}));for(const k of ['rivianUrl','bookingUrl','sourceUrl'])if(x[k])assert.equal(api.officialUrl(x[k]),x[k]);assert(!x.photoUrl);if(x.sourceKind==='legacy'){assert.equal(x.lastVerified,null);assert.equal(x.status,'unknown');assert.equal(x.hours,null);}}});

test('Rocklin source-supported service and charging capabilities are independent of headline wording',()=>{const x=api.directoryRecord(require('./fixtures/directory-edge-inputs.json').find(x=>x.slug==='rocklin-service-demo-center'),{faq:[]},[],'2026-10-14');assert.equal(x.type,'Demo Center');assert(x.capabilities.includes('service'));assert(x.capabilities.includes('charging'));assert.equal(x.serviceStatus,'open');assert.equal(x.chargingHours,'Open 24/7');assert.equal(x.chargingPhone,'(833) 748-4267');assert(!x.serviceHours.includes('RAN'));assert(!x.serviceHours.includes('24/7'));});
test('Miramar visitor/demo operations remain open while service is explicitly upcoming',()=>{const x=api.directoryRecord(require('./fixtures/directory-edge-inputs.json').find(x=>x.slug==='miramar-service-demo-center'),{faq:[]},[],'2026-10-14');assert.equal(x.status,'open');assert.equal(x.serviceStatus,'planned');assert.equal(x.hours,'Mon–Sun: 9:00am–7:00pm');assert.equal(x.serviceHours,null);assert(!x.capabilities.includes('service'));assert(x.capabilities.includes('demo-drive'));assert(x.services.includes('Service coming soon'));assert(!x.services.includes('Service appointments'));});
test('source verification and coordinate unknown are explicitly distinguished',()=>{const x=api.directoryRecord(require('./fixtures/directory-edge-inputs.json').find(x=>x.slug==='joshua-tree'),{faq:[]},[],'2026-10-14');assert.equal(x.coordinatePrecision,'unknown');assert.equal(x.verificationStatus,'verified');assert.match(x.verificationNote,/matching coordinate point is not available/);});

test('a coming-soon notice under service hours keeps visiting and demo drives open',()=>{
 const url='https://rivian.com/spaces/pompano-beach-service-demo-center';
 const raw={slug:'pompano-beach-service-demo-center',name:'Pompano Beach Service and Demo Center',
  address:'311 Racetrack Loop Suite 1100',cityLine:'Pompano Beach, FL 33069',
  bookingUrl:'https://rivian.com/demo-drive/book?locationId=test',sourceUrl:url};
 for (const serviceNotice of ['Service hours\nComing Soon!', 'Service hours: Coming Soon!']) {
  const publishedText='General hours\nMon–Sun: 9am–6pm\n\n'+serviceNotice;
  const result=api.directoryRecord({...raw,publishedText},{faq:[],badges:['Service appointments']},[],'2026-12-04');
  assert.equal(result.status,'open');
  assert.equal(result.serviceStatus,'planned');
  assert.equal(result.hours,'Mon–Sun: 9am–6pm');
  assert.equal(result.serviceHours,null);
  assert(result.capabilities.includes('demo-drive'));
  assert(!result.capabilities.includes('service'));
 }
});

test('a location title badge overrides advance operating schedules',()=>{
 const url='https://rivian.com/spaces/ventura-service-demo-center';
 const raw={slug:'ventura-service-demo-center',name:'Ventura Service and Demo Center',
  address:'6404 Auto Center Drive',cityLine:'Ventura, CA 93003',
  publishedText:'Mon–Sun: 9am–6pm\nService hours\nMon–Fri: 9am–6pm',sourceUrl:url};
 const html='<main><div><p>Coming Soon!</p></div><div><h1>Ventura, CA</h1></div></main>';
 const planned=api.directoryRecord(raw,api.parseDetail(html,url),[],'2026-12-03');
 assert.equal(planned.status,'planned');
 assert.equal(planned.serviceStatus,'planned');
 assert.equal(planned.serviceHours,'Mon–Fri: 9am–6pm');
 assert(!planned.capabilities.includes('service'));
 const unrelated='<main><div><h1>Ventura, CA</h1></div><aside><p>Coming Soon!</p></aside></main>';
 const open=api.directoryRecord(raw,api.parseDetail(unrelated,url),[],'2026-12-03');
 assert.equal(open.status,'open');
 assert.equal(open.serviceStatus,'open');
});

test('a Space can publish its coming-soon badge in the description after its title hero',()=>{
 const url='https://rivian.com/spaces/washington-dc';
 const hero='<section data-ga-section="hero"><div><h1>Washington, DC</h1></div></section>';
 const badge='<div class="rounded-micro"><div></div><div><p>Coming soon!</p></div></div>';
 const description='<section data-ga-section="hero-description"><div>'+badge+'<p>Plan a visit.</p></div></section>';
 assert.equal(api.parseDetail(hero+description,url).comingSoon,true);
 assert.equal(api.parseDetail(hero+description.replace('hero-description','events'),url).comingSoon,false);
 assert.equal(api.parseDetail(hero+description.replace('Coming soon!','Service coming soon!'),url).comingSoon,false);
});

test('Flight payload delimiters inside CSS and escaped text do not truncate service map data',()=>{
 const feature={type:'Feature',properties:{name:'Test service center'},geometry:{type:'Point',coordinates:[-120,40]}};
 const row='4f:'+JSON.stringify({className:'[body:has([data-footer-hidden])]:hidden',note:'Quoted "text" and a backslash \\ before ])',serviceCenterGeoJson:{features:[feature]}})+'\n';
 const push=payload=>'<script>self.__next_f.push('+JSON.stringify([1,payload])+')</script>';
 const html='<script>(self.__next_f=self.__next_f||[]).push([0])</script>'+push(row.slice(0,100))+push(row.slice(100));
 assert.deepEqual(api.parseDetail(html,'https://rivian.com/spaces/test').features,[feature]);
});
test('multiple Flight chunks in one script retain complete JSON and ignore other channels',()=>{
 const feature={properties:{name:'Brackets ] and parentheses ) in a name'}};
 const row='a:'+JSON.stringify({serviceCenterGeoJson:{features:[feature]}})+'\n';
 const html='<script>self.__next_f.push([0]);self.__next_f.push([2,null]);self.__next_f.push( '+JSON.stringify([1,row])+' );</script>';
 assert.deepEqual(api.parseDetail(html,'https://rivian.com/spaces/test').features,[feature]);
});
test('malformed Flight data fails with the page URL instead of silently losing service locations',()=>{
 const url='https://rivian.com/spaces/test';
 for(const payload of ['[1,"unfinished','[1,"bad\\q"]','[1,{}]','[1,"ok"] + malicious()']){
  assert.throws(()=>api.parseDetail('<script>self.__next_f.push('+payload+')</script>',url),e=>/official Flight/.test(e.message)&&e.message.includes(url));
 }
});

test('new locations cannot reuse IDs reserved by historical aliases across refreshes',()=>{
 const legacy=[{id:152,slug:'charlotte',name:'Charlotte',city:'Charlotte',state:'NC',address:'9309 Monroe Road',legacyIds:[163]},{id:162,slug:'existing',name:'Existing',city:'Town',state:'CA',address:'50 Old Road'}];
 const makeRecords=()=>[{slug:'charlotte',name:'Charlotte',city:'Charlotte',state:'NC',address:'9309 Monroe Road',capabilities:['service']},{slug:'new-place',name:'New place',city:'Town',state:'CA',address:'100 Main Street',capabilities:[]}];
 for(const matched of [true,false]){
  const records=makeRecords().filter(x=>matched||x.slug!=='charlotte');
  const first=api.reconcile(records,legacy,'2026-11-03').records;
  assert.equal(first.find(x=>x.slug==='new-place').id,164);
  assert.deepEqual(first.find(x=>x.id===152).legacyIds,[163]);
  const second=api.reconcile(makeRecords(),first,'2026-11-04').records;
  assert.equal(second.find(x=>x.slug==='new-place').id,164);
  assert.deepEqual(second.find(x=>x.id===152).legacyIds,[163]);
  const ids=second.flatMap(x=>[x.id,...(x.legacyIds||[])]);
  assert.equal(new Set(ids).size,ids.length);
 }
});
