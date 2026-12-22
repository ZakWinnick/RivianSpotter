const {test}=require('node:test'),assert=require('node:assert/strict');
const M=require('../js/location-model.js'),U=require('../js/components.js'),api=require('../scripts/refresh-roamer.cjs'),refresh=require('../scripts/refresh-locations.cjs');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const row=(id,name,status='Operational')=>`<article><a href="/charging/sites/${id}">${name}</a><div><span>All EVs</span><span>${status}</span><span>Reliability B</span></div><p>6 chargers</p><p>4 NACS, 2 CCS</p><p>205 kW avg peak</p><dl><dt>Rivian</dt><dd>$0.40</dd><dt>Other EVs</dt><dd>$0.49</dd></dl></article>`;
function network(status='Operational'){return `<span class="text-lime-500">B:100%</span><div data-cluster-map-markers-value='${JSON.stringify([{url:'/charging/sites/US-RIV-L123',coordinates:[37,-120]}])}'></div>`+row('US-RIV-L123','A Place',status);}
test('mode, category and capability filters keep charging and mixed-purpose places distinct',()=>{
 const records=[{id:1,type:'RAN',sourceKind:'charging-map',capabilities:['charging']},{id:2,type:'Waypoint',sourceKind:'charging-map'},{id:3,type:'Demo Center',capabilities:['demo-drive','service']},{id:4,type:'Service Center',capabilities:['service']}];
 assert.deepEqual(M.filterLocations(records,{mode:'charge'}).map(p=>p.id),[1,2]);
 assert.deepEqual(M.filterLocations(records,{mode:'visit',intent:'service'}).map(p=>p.id),[3,4]);
 assert.deepEqual(M.filterLocations(records,{mode:'charge',type:'Waypoint'}).map(p=>p.id),[2]);
});
test('public network parser keeps prices, connectors, power and grades without inventing availability',()=>{
 const [r]=api.parseNetwork(network(),{minimum:1});
 assert.equal(r.sourceUrl,'https://evroamer.com/charging/sites/US-RIV-L123');
 assert.equal(r.connectorSummary,'4 NACS, 2 CCS');assert.equal(r.rates.Rivian,'$0.40');assert.equal(r.averagePeakKw,205);assert.equal(r.reliabilityGrade,'B');assert.equal(r.reliabilityTone,'lime');assert(!('available' in r));
 assert.throws(()=>api.parseNetwork(network()),/Incomplete/);assert.throws(()=>api.parseNetwork(network()+row('US-RIV-L123','Duplicate'),{minimum:1}),/duplicate/);
 assert.throws(()=>api.parseNetwork(network().replace('coordinates','badCoordinates'),{minimum:1}));
});
test('Roamer enrichment joins exact source IDs and does not replace official specs or coordinates',()=>{
 const c={id:1,type:'RAN',sourceKind:'charging-map',sourceId:'same',lat:37,lng:-120,maxKw:300};
 const [p]=M.combineLocations([],[c],[{sourceId:'same',maxKw:350,lat:40,lng:-70}]);assert.equal(p.maxKw,300);assert.equal(p.lat,37);assert.equal(p.roamer.maxKw,350);
 assert.equal(M.combineLocations([],[c],[{sourceId:'different'}])[0].roamer,null);
});
test('rendered snapshot distinguishes daily issues from live availability and escapes imported text',()=>{
 const r={...api.parseNetwork(network('Inoperable'),{minimum:1})[0],observedAt:'2026-10-14T18:00:00Z',connectorSummary:'<script>bad</script>'};
 const html=U.roamerDetails(r);assert.match(html,/Reported Charger Issue/);assert.match(html,/Oct 14, 2026/);assert.match(html,/205 kW/);assert.match(html,/\$0.40/);assert.doesNotMatch(html,/<script>/);
 assert.doesNotMatch(U.roamerDetails({...r,reportedStatus:'Unknown'}),/Reported Charger Issue/);
 assert.doesNotMatch(U.roamerDetails({...r,reportedStatus:'Operational'}),/Reported Charger Issue|Operational/);
 assert.equal(U.roamerDetails({...r,sourceUrl:'https://evil.example'}),'');
});
test('official Outpost directions pins survive refresh only while address and link still match',()=>{
 const pins=require('../scripts/location-coordinate-pins.json');
 for(const [slug,pin] of Object.entries(pins)){
  const raw={slug,name:pin.name,address:pin.address,cityLine:`Town, ${pin.state} 12345`,publishedText:'Mon-Sun: 9am-5pm',sourceUrl:pin.source};
  const detail={faq:[],directionsUrl:pin.directions};
  const p=refresh.directoryRecord(raw,detail,[],'2026-10-15');assert.equal(p.lat,pin.lat);assert.equal(p.coordinatePrecision,'map-pin');
  assert.equal(refresh.directoryRecord({...raw,address:'999 Different Street'},detail,[],'2026-10-15').lat,null);
  assert.equal(refresh.directoryRecord(raw,{...detail,directionsUrl:'https://maps.app.goo.gl/changed'},[],'2026-10-15').lat,null);
 }
});
test('daily importer honors persisted cooldown without making any network requests',async()=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'roamer-test-')),output=path.join(dir,'snapshot.json');
 const old={stations:[],nextRequestAfter:new Date(Date.now()+86400000).toISOString()};fs.writeFileSync(output,JSON.stringify(old));const original=global.fetch;global.fetch=()=>{throw Error('Network must not be called');};
 try{assert.deepEqual(await api.refresh({output,cacheDir:path.join(dir,'cache')}),old);}finally{global.fetch=original;fs.rmSync(dir,{recursive:true,force:true});}
});

test('detail parser retains individual power, connectors and features but rejects incomplete port tables',()=>{
 const html=`<main><h1>Example Station</h1><div class="text-center"><div><div>1</div><div>Stations</div></div><div><div>300</div><div>Max kW</div></div><div><div>24/7</div><div>Hours</div></div></div><div class="mt-3"><span>Trailer OK</span></div><span>Idle</span><span>$0.50/min (after 10m)</span><table><tbody><tr><td>1A</td><td>300 kW</td><td>NACS</td><td><span data-tooltip-content-value="Credit card reader">Card</span></td></tr></tbody></table></main>`;
 const d=api.parseDetail(html);assert.equal(d.maxKw,300);assert.equal(d.hours,'24/7');assert.deepEqual(d.amenities,['Trailer OK']);assert.equal(d.detailRates.Idle,'$0.50/min (after 10m)');assert.deepEqual(d.chargers,[{name:'1A',powerKw:300,connector:'NACS',features:[{label:'Card',description:'Credit card reader'}]}]);
 assert.throws(()=>api.parseDetail(html.replace('<div>1</div>','<div>2</div>')),/Incomplete/);
 for(const status of ['Unknown','Coming Soon','Operational'])assert.equal(U.hasReportedIssue(status),false);
 for(const status of ['Inoperable','Maintenance','Out of Service'])assert.equal(U.hasReportedIssue(status),true);
});

test('daily snapshots detect grade, pricing and issue changes, preserve older details, and reject inventory loss',async()=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'roamer-changes-')),output=path.join(dir,'snapshot.json'),cacheDir=path.join(dir,'cache');fs.mkdirSync(cacheDir);
 const markers=Array.from({length:100},(_,i)=>({url:`/charging/sites/US-RIV-L${i}`,coordinates:[37,-120]}));
 const html=`<div data-cluster-map-markers-value='${JSON.stringify(markers)}'></div>`+markers.map((m,i)=>row(m.url.split('/').pop(),`Station ${i}`,i===0?'Maintenance':'Operational')).join('');
 fs.writeFileSync(path.join(cacheDir,'network.html'),html);
 const stations=api.parseNetwork(html);stations[0].reportedStatus='Operational';stations[0].reliabilityGrade='A';stations[0].rates.Rivian='$0.30';stations[0].hours='24/7';stations[0].detailsObservedAt='2026-01-01T00:00:00Z';
 fs.writeFileSync(output,JSON.stringify({stations,changes:[]}));
 try{
  const result=await api.refresh({output,cacheDir,cacheOnly:true});
  assert.deepEqual(result.changes.map(c=>c.field),['reportedStatus','reliabilityGrade','rates']);assert.equal(result.stations[0].hours,'24/7');assert.equal(result.stations[0].detailsObservedAt,'2026-01-01T00:00:00Z');
  assert.equal((await api.refresh({output,cacheDir,cacheOnly:true})).changes.length,3,'same snapshot does not duplicate changes');
  const prior={stations:[...result.stations,...Array.from({length:50},(_,i)=>({...result.stations[0],sourceId:`US-RIV-L${i+100}`}))]};fs.writeFileSync(output,JSON.stringify(prior));
  await assert.rejects(api.refresh({output,cacheDir,cacheOnly:true}),/inventory loss/);assert.deepEqual(JSON.parse(fs.readFileSync(output)),prior);
 }finally{fs.rmSync(dir,{recursive:true,force:true});}
});

test('HTTP rate limiting stops immediately and persists cooldown while retaining facts',async()=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'roamer-backoff-')),output=path.join(dir,'snapshot.json'),original=global.fetch;
 const old={stations:[{sourceId:'test',hours:'24/7'}],observedAt:'2026-01-01T00:00:00Z'};fs.writeFileSync(output,JSON.stringify(old));let calls=0;
 global.fetch=async()=>{calls++;return {ok:false,status:429,headers:new Headers({'retry-after':'172800'})};};
 try{await assert.rejects(api.refresh({output}),/429/);const retained=JSON.parse(fs.readFileSync(output));assert.deepEqual(retained.stations,old.stations);assert.equal(retained.observedAt,old.observedAt);assert(Date.parse(retained.nextRequestAfter)>Date.now()+47*3600000);await api.refresh({output});assert.equal(calls,1);}finally{global.fetch=original;fs.rmSync(dir,{recursive:true,force:true});}
});

test('RAN cards keep the same information sections for full, partial and unmatched sites',()=>{
 const partial=api.parseNetwork(network(),{minimum:1})[0];
 const full={...partial,hours:'24/7',amenities:['Trailer OK'],detailsObservedAt:'2026-10-14',detailRates:{Idle:'$0.50/min'},chargers:[{name:'1A',connector:'NACS',powerKw:300,features:[]}]};
 for(const roamer of [full,partial,null]){
  const html=U.chargingDetails({type:'RAN',roamer,chargerCount:6,maxKw:300});
  for(const label of ['Connectors','Pricing per kWh','Average Peak Power','Charging Hours','Idle Fee','Site Features','Individual Chargers'])assert(html.includes(label),label);
  if(!roamer?.chargers)assert(html.includes('Individual charger details are not available yet.'));
 }
 assert.doesNotMatch(U.chargingDetails({type:'Waypoint',chargerCount:2,maxKw:11}),/Individual Chargers/);
});

const detailFixture='<main><h1>Station</h1><div class="text-center"><div><div>1</div><div>Stations</div></div><div><div>300</div><div>Max kW</div></div></div><table><tbody><tr><td>1A</td><td>300 kW</td><td>NACS</td><td></td></tr></tbody></table></main>';
const detailFor=url=>`<body data-navigation-page="charging_sites:show:${url.split('/').pop()}">${detailFixture}</body>`;
function detailImportFixture(){
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'roamer-coverage-')),cacheDir=path.join(dir,'cache'),output=path.join(dir,'snapshot.json');fs.mkdirSync(cacheDir);
 const markers=Array.from({length:100},(_,i)=>({url:`/charging/sites/US-RIV-L${i}`,coordinates:[37,-120]}));
 fs.writeFileSync(path.join(cacheDir,'network.html'),`<div data-cluster-map-markers-value='${JSON.stringify(markers)}'></div>`+markers.map((m,i)=>row(m.url.split('/').pop(),`Station ${i}`)).join(''));
 return {dir,cacheDir,output};
}
test('detail coverage goes beyond six pages, checkpoints each success and resumes missing sites first',async()=>{
 const f=detailImportFixture(),calls=[],pauses=[];
 const fetchImpl=async url=>{const saved=JSON.parse(fs.readFileSync(f.output));assert.equal(saved.detailCount,calls.length);calls.push(url);return new Response(detailFor(url));};
 try{
  const first=await api.refresh({...f,maxDetails:8,fetchImpl,pause:async ms=>pauses.push(ms)});
  assert.equal(first.detailCount,8);assert.equal(first.missingDetailIds.length,92);assert.equal(pauses.length,7);assert(pauses.every(ms=>ms===15000));
  const next=await api.refresh({...f,cacheDir:path.join(f.dir,'next'),maxDetails:0,cacheOnly:true}).catch(()=>null);
  assert.equal(next,null); // No cached network cannot replace the saved coverage.
  fs.mkdirSync(path.join(f.dir,'resume'));fs.copyFileSync(path.join(f.cacheDir,'network.html'),path.join(f.dir,'resume/network.html'));
  const resumed=await api.refresh({...f,cacheDir:path.join(f.dir,'resume'),maxDetails:2,fetchImpl,pause:async()=>{}});
  assert.equal(resumed.detailCount,10);assert(calls[8].endsWith('/US-RIV-L8'));assert(calls[9].endsWith('/US-RIV-L9'));
 }finally{fs.rmSync(f.dir,{recursive:true,force:true});}
});
test('detail rate limiting preserves partial progress and stops subsequent requests',async()=>{
 const f=detailImportFixture();let calls=0;
 try{
  const result=await api.refresh({...f,fetchImpl:async url=>++calls===3?new Response('',{status:429,headers:{'Retry-After':'172800'}}):new Response(detailFor(url)),pause:async()=>{}});
  assert.equal(calls,3);assert.equal(result.detailCount,2);assert.equal(result.rateLimited,true);assert(Date.parse(result.nextRequestAfter)>Date.now()+47*3600000);
  const again=await api.refresh({...f,fetchImpl:async()=>{throw Error('Must honor cooldown');}});assert.equal(again.detailCount,2);
 }finally{fs.rmSync(f.dir,{recursive:true,force:true});}
});

test('default daily pass attempts every station detail instead of stopping at six',async()=>{
 const f=detailImportFixture();let calls=0;
 try{
  const result=await api.refresh({...f,fetchImpl:async url=>{calls++;return new Response(detailFor(url));},pause:async()=>{}});
  assert.equal(calls,100);assert.equal(result.detailCount,100);assert.deepEqual(result.missingDetailIds,[]);
 }finally{fs.rmSync(f.dir,{recursive:true,force:true});}
});


test('official sites absent from network listing are checked directly every day, including previously complete sites',async()=>{
 const f=detailImportFixture(),sourceId='US-RIV-L999',officialStations=[{type:'RAN',listed:true,sourceId,name:'New Place',lat:37,lng:-120}];
 const calls=[];
 const fetchImpl=async url=>{calls.push(url);return new Response(detailFor(url).replace('</main>','<span>Energy</span><span>$0.59/kWh</span><span>Idle</span><span>$0.50/min</span></main>'));};
 try{
  const first=await api.refresh({...f,officialStations,fetchImpl,pause:async()=>{}});
  assert.equal(calls.length,101);
  assert.ok(calls.every(url=>new URL(url).hostname==='evroamer.com'));
  assert.ok(calls.includes('https://evroamer.com/charging/sites/'+sourceId));
  assert.equal(first.networkCount,100);assert.equal(first.coverage.officialStationCount,1);assert.equal(first.coverage.checkedCount,1);assert.equal(first.coverage.freshDetailCount,1);
  const station=first.stations.find(s=>s.sourceId===sourceId);
  assert.equal(station.networkListed,false);assert.equal(station.connectorSummary,'1 NACS');assert.equal(station.detailRates.Energy,'$0.59/kWh');
  const html=U.roamerDetails(station);assert.match(html,/Energy/);assert.match(html,/\$0.59<small>\/kWh/);assert.doesNotMatch(html,/\/kWh<small>/);
  const nextCache=path.join(f.dir,'next');fs.mkdirSync(nextCache);fs.copyFileSync(path.join(f.cacheDir,'network.html'),path.join(nextCache,'network.html'));
  calls.length=0;
  const next=await api.refresh({...f,cacheDir:nextCache,officialStations,fetchImpl,pause:async()=>{}});
  assert.equal(calls.length,101,'complete records must also be fetched again');assert.equal(next.coverage.checkedCount,1);
 }finally{fs.rmSync(f.dir,{recursive:true,force:true});}
});

test('unlisted detail failures retain dated facts and expose missing, stale and unchecked official coverage',async()=>{
 const f=detailImportFixture(),sourceId='US-RIV-L999',officialStations=[{type:'RAN',sourceId,name:'Missing'},{type:'RAN',sourceId:'US-RIV-L998',name:'New'}];
 const oldStation={sourceId,hours:'24/7',chargers:[{name:'1A',connector:'CCS',powerKw:300}],detailsObservedAt:'2020-01-01T00:00:00Z'};
 fs.writeFileSync(f.output,JSON.stringify({networkCount:100,stations:[oldStation]}));
 try{
  const result=await api.refresh({...f,officialStations,fetchImpl:async()=>new Response('',{status:404}),pause:async()=>{}});
  assert.deepEqual(result.coverage.missingDetailIds,['US-RIV-L998']);assert.deepEqual(result.coverage.staleDetailIds,[sourceId]);assert.equal(result.coverage.checkedCount,0);
  assert.equal(result.stations.find(s=>s.sourceId===sourceId).detailsObservedAt,oldStation.detailsObservedAt);
  assert.equal(result.coverage.detailCount,1);assert.equal(result.coverage.freshDetailCount,0);
 }finally{fs.rmSync(f.dir,{recursive:true,force:true});}
});

test('detail identity prevents attaching the wrong station and newer detail pricing wins',()=>{
 assert.throws(()=>api.parseDetail(detailFor('/US-RIV-L1'),{sourceId:'US-RIV-L2'}),/identity mismatch/);
 assert.throws(()=>api.parseDetail(detailFixture,{sourceId:'US-RIV-L2'}),/identity mismatch/);
 const r={sourceUrl:'https://rivianroamer.com/charging/sites/US-RIV-L1',observedAt:'2026-10-15T00:00:00Z',detailsObservedAt:'2026-10-15T01:00:00Z',rates:{Rivian:'$0.30'},detailRates:{Rivian:'$0.38/kWh'}};
 assert.match(U.roamerDetails(r),/\$0.38<small>/);assert.doesNotMatch(U.roamerDetails(r),/\$0.30/);
 r.observedAt='2026-10-16T00:00:00Z';assert.match(U.roamerDetails(r),/\$0.30<small>/);
});

test('a newer network condition supersedes an older detail warning',()=>{
 const r={sourceUrl:'https://rivianroamer.com/charging/sites/US-RIV-L1',observedAt:'2026-10-16T00:00:00Z',detailsObservedAt:'2026-10-15T00:00:00Z',reportedStatus:'Operational',detailReportedStatus:'Offline'};
 assert.doesNotMatch(U.roamerDetails(r),/Reported Charger Issue/);
 r.detailsObservedAt='2026-10-16T01:00:00Z';assert.match(U.roamerDetails(r),/Reported Charger Issue/);
});
test('repeated invalid station pages stop detail requests and retain coverage warnings',async()=>{
 const f=detailImportFixture();let calls=0;
 try {
  const result=await api.refresh({...f,fetchImpl:async url=>{calls++;return new Response(detailFor(url).replace('<div>1</div>','<div>2</div>'));},pause:async()=>{}});
  assert.equal(calls,3);assert.equal(result.detailErrors.length,3);assert.equal(result.detailCount,0);
 } finally {fs.rmSync(f.dir,{recursive:true,force:true});}
});
test('redesigned public detail pages parse explicit uniform charger details without inventing missing fields',()=>{
 const html=`<body data-navigation-page="charging_sites:show:US-RIV-L123"><main><h1>Example</h1><div><div><p>per kWh for a Rivian</p><div>$0.58</div></div></div><section><h2>Chargers</h2><p>2 NACS, each rated to 300 kW</p><div><div title="1A, Working"><span>1A</span></div><div title="1B, Working, trailer friendly"><span>1B</span></div></div></section><section><h2>Details</h2><dl><div><dt>Rated to</dt><dd>300 kW</dd></div></dl></section></main></body>`;
 const d=api.parseDetail(html,{sourceId:'US-RIV-L123'});assert.equal(d.chargerCount,2);assert.equal(d.connectorSummary,'2 NACS');assert.deepEqual(d.chargers.map(x=>[x.name,x.connector,x.powerKw]),[['1A','NACS',300],['1B','NACS',300]]);assert(!Object.hasOwn(d,'hours'));assert.throws(()=>api.parseDetail(html.replace('2 NACS, each rated','2 CCS, 2 NACS, each rated'),{sourceId:'US-RIV-L123'}),/Incomplete/);assert.throws(()=>api.parseDetail(html,{sourceId:'US-RIV-L999'}),/identity mismatch/);
});
test('redesigned tiles retain previously published charger features the new view omits',()=>{
 const old={chargers:[{name:'1A',connector:'NACS',powerKw:300,features:[{label:'Card',description:'Credit card reader'}]}],detailRates:{Idle:'$0.50/min (after 10m)'}};
 const update={partialChargerFeatures:true,chargers:[{name:'1A',connector:'NACS',powerKw:300,features:[]}],detailRates:{Rivian:'$0.58'}};
 const merged=api.mergePartialDetail(old,update);assert.deepEqual(merged.chargers[0].features,old.chargers[0].features);assert.equal(merged.detailRates.Idle,old.detailRates.Idle);assert.equal(merged.detailRates.Rivian,'$0.58');
});

test('redesigned mixed connector tiles match the published counts and identify each charger',()=>{
 const html=`<body data-navigation-page="charging_sites:show:US-RIV-L123"><main><h1>Example</h1><section><h2>Chargers</h2><p>2 CCS and 1 NACS, each rated to 300 kW</p><div><div title="1A, Working, CCS"></div><div title="1B, Working, CCS · trailer friendly"></div><div title="2A, Working, NACS"></div></div></section></main></body>`;
 const d=api.parseDetail(html,{sourceId:'US-RIV-L123'});assert.equal(d.connectorSummary,'2 CCS, 1 NACS');assert.deepEqual(d.chargers.map(x=>x.connector),['CCS','CCS','NACS']);assert.equal(d.chargers[1].features[0].label,'trailer friendly');assert.throws(()=>api.parseDetail(html.replace('Working, NACS','Working, CCS'),{sourceId:'US-RIV-L123'}),/Incomplete/);assert.throws(()=>api.parseDetail(html.replace('Working, NACS','Working'),{sourceId:'US-RIV-L123'}),/Incomplete/);
});

test('redesigned details preserve site trailer access when any published tile is trailer friendly',()=>{
 const html=`<body data-navigation-page="charging_sites:show:US-RIV-L123"><main><h1>Example</h1><section><h2>Chargers</h2><p>2 CCS, each rated to 300 kW</p><div title="1A, Working, CCS · trailer friendly"></div><div title="1B, Working, CCS"></div></section><section><h2>Details</h2><dl><dt>Amenities</dt><dd>Restroom and Food</dd></dl></section></main></body>`;
 const d=api.parseDetail(html,{sourceId:'US-RIV-L123'});assert(d.amenities.includes('Trailer OK'));assert(d.amenities.includes('Restroom'));
});

test('a Roamer station at a coming-soon site joins that site by location and stops the refresh warning', () => {
  const planned = {id: 1, sourceId: 'RIVIAN-PLANNED-IL-oak-brook', name: 'Oak Brook, IL', type: 'RAN', city: 'Oak Brook', state: 'IL', country: 'US', status: 'planned', lat: 41.850097, lng: -87.95292, coordinatePrecision: 'permit-address', sourceKind: 'charging-map'};
  const listed = {id: 2, sourceId: 'US-RIV-L1', name: 'Chicago, IL', type: 'RAN', city: 'Chicago', state: 'IL', country: 'US', status: 'open', lat: 41.88, lng: -87.63, coordinatePrecision: 'map-pin', sourceKind: 'charging-map'};
  const near = {sourceId: 'US-RIV-L6476414993163849482', name: 'Oak Brook, IL', sourceUrl: 'https://evroamer.com/charging/sites/US-RIV-L6476414993163849482', lat: 41.8482458, lng: -87.9486398, reportedStatus: 'Operational', chargerCount: 10, connectorSummary: '10 NACS'};
  const far = {sourceId: 'US-RIV-L999', name: 'Somewhere, IL', lat: 40.1, lng: -88.2, reportedStatus: 'Operational'};
  const matches = M.roamerNearbyMatches([planned, listed], [near, far]);
  assert.equal(matches.get(planned.sourceId).sourceId, near.sourceId);
  assert.equal(matches.size, 1, 'a station more than half a mile away stays unmatched');
  const place = M.combineLocations([], [planned, listed], [near, far]).find(p => p.id === 1);
  assert.equal(place.roamer.matchedBy, 'location');
  const html = U.chargingDetails(place);
  assert.match(html, /A station here is reported as operational, with 10 chargers/);
  assert.doesNotMatch(html.replace(/evroamer\.com|roamer-details/g, ''), /roamer/i, 'public copy never names the data source');
  assert.doesNotMatch(html, /station details have not been published/);

  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'warnings-'));
  fs.mkdirSync(path.join(root, 'data'));
  fs.writeFileSync(path.join(root, 'data/charging.json'), JSON.stringify([planned, listed]));
  fs.writeFileSync(path.join(root, 'data/roamer.json'), JSON.stringify({stations: [near, far]}));
  const warnings = require('../scripts/report-refresh-warnings.cjs').unmatchedRoamerStations(root);
  assert.equal(warnings.length, 1);
  assert.match(warnings[0], /Somewhere, IL/);
});

test('public text never names the charging-network data source', () => {
  for (const file of ['data/permit-sites.json', 'data/charging.json', 'data/locations.json']) {
    const text = fs.readFileSync(path.join(__dirname, '..', file), 'utf8');
    assert.doesNotMatch(text, /rivian roamer/i, `${file} names the data source in public text`);
  }
  assert.doesNotMatch(fs.readFileSync(path.join(__dirname, '../js/components.js'), 'utf8').replace(/\/\/.*$/gm, ''), /`[^`]*rivian roamer/i);
});
test('the extra daily runs fetch only stations that have no details yet',async()=>{
 const f=detailImportFixture(),calls=[];
 const fetchImpl=async url=>{calls.push(url);return new Response(detailFor(url));};
 try{
  await api.refresh({...f,maxDetails:5,fetchImpl,pause:async()=>{}});
  calls.length=0;fs.mkdirSync(path.join(f.dir,'midday'));fs.copyFileSync(path.join(f.cacheDir,'network.html'),path.join(f.dir,'midday/network.html'));
  const midday=await api.refresh({...f,cacheDir:path.join(f.dir,'midday'),missingOnly:true,maxDetails:3,fetchImpl,pause:async()=>{}});
  assert.equal(midday.detailCount,8);assert.deepEqual(calls.map(u=>u.split('/').pop()),['US-RIV-L5','US-RIV-L6','US-RIV-L7']);
 }finally{fs.rmSync(f.dir,{recursive:true,force:true});}
});

test('a city-center coming-soon pin pairs with the one station named for that city, within 10 km', () => {
  const planned = {id: 1, sourceId: 'RIVIAN-PLANNED-NY-westbury', name: 'Westbury, NY', type: 'RAN', city: 'Westbury', state: 'NY', country: 'US', status: 'planned', lat: 40.7557, lng: -73.5876, coordinatePrecision: 'city', sourceKind: 'charging-map'};
  const station = {sourceId: 'US-RIV-L15767573888211721570', name: 'Westbury, NY', lat: 40.741139, lng: -73.5909544, reportedStatus: 'Operational', chargerCount: 16, connectorSummary: '16 NACS'};
  const elsewhere = {sourceId: 'US-RIV-L2', name: 'Valley Stream, NY', lat: 40.66, lng: -73.70, reportedStatus: 'Operational'};
  assert.ok(M.distanceMiles ? M.distanceMiles(planned, station) > 0.5 : true);
  assert.equal(M.roamerNearbyMatches([planned], [station, elsewhere]).get(planned.sourceId).sourceId, station.sourceId);
  // A second station named for the city makes it ambiguous, so neither pairs.
  assert.equal(M.roamerNearbyMatches([planned], [station, {...station, sourceId: 'US-RIV-L3', lat: 40.72}]).size, 0);
  // A separate permit site in the same city makes it ambiguous too, even when neither pin is near.
  const permitSite = {...planned, id: 3, sourceId: 'PERMIT-NY-westbury-1', coordinatePrecision: 'permit-address', lat: 40.78, lng: -73.55};
  assert.equal(M.roamerNearbyMatches([planned, permitSite], [station]).size, 0);
  // A station already on Rivian's map is never borrowed.
  const listed = {id: 2, sourceId: station.sourceId, name: 'Westbury, NY', type: 'RAN', city: 'Westbury', state: 'NY', status: 'open', lat: station.lat, lng: station.lng, coordinatePrecision: 'map-pin'};
  assert.equal(M.roamerNearbyMatches([planned, listed], [station]).size, 0);
  // A same-named station more than 10 km away stays unmatched, and an exact pin still needs half a mile.
  assert.equal(M.roamerNearbyMatches([planned], [{...station, lat: 40.9}]).size, 0);
  assert.equal(M.roamerNearbyMatches([{...planned, coordinatePrecision: 'permit-address'}], [station]).size, 0);
  const place = M.combineLocations([], [planned], [station]).find(p => p.id === 1);
  assert.match(U.chargingDetails(place), /A station here is reported as operational, with 16 chargers/);
});

const listRow=(id,name,{status='Operational',note='',chargers='6 chargers',types='3 NACS, 3 CCS',peak='<span>Avg peak power</span> 169 kW'}={})=>`<tr><th scope="row"><a href="/charging/sites/${id}">${name}</a></th><td><span>${status}</span>${note?`<div><span>${note}</span></div>`:''}</td><td>All EVs</td><td>${chargers.replace(' chargers','<span> chargers</span>')} <span>${types}</span></td><td>${peak}</td><td><span>Rate / kWh</span><dl><dt>Rivian</dt><dd>$0.35-0.47</dd><dt>Other EVs</dt><dd>$0.37-0.55</dd></dl></td><td><span>First tracked</span> <time>Dec 22, 2026</time></td><td></td></tr>`;
const listPage=(rows,ids,heads=['Location','Status','Access','Chargers','Avg peak power','Rate / kWh','First tracked'])=>`<div data-cluster-map-markers-value='${JSON.stringify(ids.map(id=>({url:'/charging/sites/'+id,coordinates:[40.7,-73.5]})))}'></div><table><thead><tr>${heads.map(h=>`<th>${h}<span>${h}</span></th>`).join('')}</tr></thead><tbody>${rows.join('')}</tbody></table>`;
test('the station list reads from a table, keeping the main status apart from its note',()=>{
 const ids=['US-RIV-L1','US-RIV-L2'];
 const html=listPage([listRow(ids[0],'Astoria, OR',{note:'1 out of service'}),listRow(ids[1],'Westbury, NY',{status:'Inoperable',chargers:'16 chargers',types:'16 NACS',peak:'<span>Unavailable</span>'})],ids);
 const [a,w]=api.parseNetwork(html,{minimum:2});
 assert.deepEqual({...a},{sourceId:'US-RIV-L1',name:'Astoria, OR',sourceUrl:'https://evroamer.com/charging/sites/US-RIV-L1',lat:40.7,lng:-73.5,reportedStatus:'Operational',access:'All EVs',reliabilityGrade:null,chargerCount:6,connectorSummary:'3 NACS, 3 CCS',averagePeakKw:169,rates:{Rivian:'$0.35-0.47','Other EVs':'$0.37-0.55'},firstTracked:'Dec 22, 2026',reliabilityTone:null});
 assert.equal(w.reportedStatus,'Inoperable');assert.equal(w.chargerCount,16);assert.equal(w.averagePeakKw,null);
 assert.throws(()=>api.parseNetwork(html),/Incomplete/);
 assert.throws(()=>api.parseNetwork(listPage([listRow(ids[0],'A, OR'),listRow(ids[0],'A, OR')],ids),{minimum:1}),/duplicate/);
 assert.throws(()=>api.parseNetwork(html.replace(/<th>Status.*?<\/th>/,''),{minimum:1}),/missing a column/);
});

const tile=(name,condition,...notes)=>`<li><div><span>${name}</span><span>${condition}</span></div>${notes.length?`<p>${notes.map((n,i)=>`<span><span>·</span><span>${i?'<span>, </span>':''}${n}</span></span>`).join('')}</p>`:''}</li>`;
const stationPage=(tiles,summary,prices,grade='A')=>`<body data-navigation-page="charging_sites:show:US-RIV-L1"><main><div><h1>Astoria, OR</h1><p><span></span><span> Open to all EVs <span>at 55 Basin St, Astoria , OR 97103, USA</span></span></p></div><div>${prices}<p>Idle fee $0.50 a minute after 10 minutes</p></div><div><div><h2>Chargers</h2><p>${summary}</p></div><ul>${tiles.join('')}</ul></div><div><h2>Details</h2><dl><dt>Paying</dt><dd>Plug &amp; Charge or a card at the charger</dd></dl><dl><dt>Amenities</dt><dd>Coffee and food</dd></dl><dl><dt>Reliability</dt><dd>${grade}</dd></dl></div></main></body>`;
const popover=(id,range,label,periods)=>`<div><button popovertarget="${id}"><span><span>${range}</span><span>${label}</span></span></button><div popover aria-labelledby="${id}_title"><div><h3>Rates</h3><div>${periods.map(([when,rate])=>`<div><span>${when}</span><span>${rate}</span></div>`).join('')}</div></div></div></div>`;
test('station pages read charger lists, time-of-day prices, address and grade',()=>{
 const tiles=[tile('1A','Working','NACS'),tile('1B','Out of service','CCS','trailer friendly')],id={sourceId:'US-RIV-L1'};
 const prices=popover('rivian_rates','$0.35–0.47','per kWh for a Rivian',[['Mon-Fri 9:00am-4:00pm','$0.47'],['Sat-Sun 10:00pm-9:00am','$0.35']]);
 const d=api.parseDetail(stationPage(tiles,'1 NACS and 1 CCS, each rated to 300 kW',prices),id);
 assert.equal(d.detailRates.Rivian,'$0.35–0.47 Time-of-Use Rates Mon-Fri 9:00am-4:00pm$0.47 Sat-Sun 10:00pm-9:00am$0.35');
 assert.equal(U.parseRate(d.detailRates.Rivian).periods.length,2);assert.equal(d.detailRates.Idle,'$0.50/min (after 10m)');
 assert.equal(d.address,'55 Basin St, Astoria, OR 97103, USA');assert.equal(d.reliabilityGrade,'A');assert.equal(d.detailReportedStatus,null);
 assert.deepEqual(d.chargers.map(c=>[c.name,c.connector,c.features.length]),[['1A','NACS',0],['1B','CCS',1]]);assert(d.amenities.includes('Trailer OK'));
 const out=api.parseDetail(stationPage([tile('1A','Out of service')],'1 NACS, each rated to 300 kW','<div><div>$0.44</div><p>per kWh</p></div>'),id);
 assert.equal(out.detailReportedStatus,'Inoperable');assert.equal(out.detailRates.Energy,'$0.44/kWh');
 assert.throws(()=>api.parseDetail(stationPage(tiles.slice(1),'1 NACS and 1 CCS, each rated to 300 kW',prices),id),/Incomplete/);
});
test('a grade survives a list that no longer shows one',async()=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'roamer-grade-')),output=path.join(dir,'snapshot.json'),cacheDir=path.join(dir,'cache');fs.mkdirSync(cacheDir);
 const ids=Array.from({length:100},(_,i)=>`US-RIV-L${i}`),html=listPage(ids.map(id=>listRow(id,'A, OR')),ids);fs.writeFileSync(path.join(cacheDir,'network.html'),html);
 const stations=api.parseNetwork(html);Object.assign(stations[0],{reliabilityGrade:'B',reliabilityTone:'lime'});fs.writeFileSync(output,JSON.stringify({stations}));
 try{const r=await api.refresh({output,cacheDir,cacheOnly:true});assert.equal(r.stations[0].reliabilityGrade,'B');assert.equal(r.stations[0].reliabilityTone,'lime');assert.deepEqual(r.changes,[]);}finally{fs.rmSync(dir,{recursive:true,force:true});}
});
test('a failed station-details step is reported with the age of the kept snapshot',()=>{
 const {collectWarnings}=require('../scripts/report-refresh-warnings.cjs'),before=process.env.STATION_DETAILS_OUTCOME;
 try{
  process.env.STATION_DETAILS_OUTCOME='failure';assert(collectWarnings().some(w=>/station list could not be read.*from 20\d\d-/.test(w)));
  process.env.STATION_DETAILS_OUTCOME='success';assert(!collectWarnings().some(w=>/station list could not be read/.test(w)));
 }finally{if(before===undefined)delete process.env.STATION_DETAILS_OUTCOME;else process.env.STATION_DETAILS_OUTCOME=before;}
});
test('a station that moves to one price drops its old Rivian and other-EV prices but keeps its idle fee',()=>{
 const previous={chargers:[],detailRates:{Rivian:'$0.50',Other:'$0.55',Idle:'$0.50/min (after 10m)'}},update={partialChargerFeatures:true,chargers:[]};
 assert.deepEqual(api.mergePartialDetail(previous,{...update,detailRates:{Energy:'$0.44/kWh'}}).detailRates,{Idle:'$0.50/min (after 10m)',Energy:'$0.44/kWh'});
 assert.deepEqual(api.mergePartialDetail(previous,{...update,detailRates:{Idle:'$1/min (after 5m)'}}).detailRates,{Rivian:'$0.50',Other:'$0.55',Idle:'$1/min (after 5m)'});
});
