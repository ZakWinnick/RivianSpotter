const test=require('node:test'),assert=require('node:assert/strict');
const station={sourceId:'US-RIV-L42',name:'San Jose, CA',reportedStatus:'Operational',networkListed:true,access:'All EVs',address:'675 Coleman Avenue, San Jose, CA 95110, USA',lat:37.3414596,lng:-121.9108126,chargerCount:15,maxKw:300};
const row={city:'San Jose',state:'CA',latitude:37.3382,longitude:-121.8863};
const load=async()=>({r:await import('../scripts/reported-open.mjs'),m:await import('../scripts/refresh-coming-soon.mjs')});

test('a station reported operational opens its Coming Soon page before the map lists it',async()=>{
 const {r,m}=await load(),planned=m.plannedRecords([row],'2026-10-16');
 const run=(active,prior,date,s=station)=>m.mergePlanned(r.withReportedOpen(active,[s],date,prior),[row],date,prior,{});
 const first=run([],planned,'2026-12-22'),[open]=first;
 assert.equal(first.length,1);assert.equal(open.status,'open');assert.equal(open.slug,planned[0].slug);assert.equal(open.id,planned[0].id);
 assert.equal(open.chargerCount,15);assert.equal(open.displayAddress,'675 Coleman Avenue');assert.equal(open.rivianOnly,false);assert.equal(open.reportedOpen,'2026-12-22');
 // Later refreshes keep it open, even through an outage.
 const second=run([],first,'2026-12-23',{...station,reportedStatus:'Inoperable'});
 assert.equal(second.length,1);assert.equal(second[0].status,'open');assert.equal(second[0].slug,open.slug);assert.equal(second[0].reportedOpen,'2026-12-22');
 // Once the map lists it, the map's record is used on the same page.
 const listed={...open,chargerCount:16};delete listed.reportedOpen;delete listed.promotion;
 const third=run([listed],first,'2026-12-24');
 assert.equal(third.length,1);assert.equal(third[0].chargerCount,16);assert.equal(third[0].slug,open.slug);assert.equal(third[0].reportedOpen,undefined);
 // If the map later drops it, the station list doesn't hold it open.
 const [gone]=run([],third,'2027-02-01');
 assert.equal(gone.listed,false);assert.equal(gone.status,'unknown');
});
test('only operational, listed stations with full details open a site',async()=>{
 const {r}=await load(),opens=s=>r.withReportedOpen([],[{...station,...s}],'2026-12-22').length;
 assert.equal(opens({}),1);
 for(const s of [{reportedStatus:'Inoperable'},{reportedStatus:null},{networkListed:false},{address:null},{address:'San Jose, CA'},{chargerCount:null}])assert.equal(opens(s),0,JSON.stringify(s));
});
test('re-applying the inventory keeps every page\u2019s last-checked time',async()=>{
 const {applyPermitSites}=await import('../scripts/apply-permit-sites.mjs'),{loadPermitSites}=await import('../scripts/permit-sites.mjs');
 const at='2026-12-22T19:59:33.420Z',prior=require('../data/charging.json').map(p=>({...p,lastVerifiedAt:at}));
 const records=applyPermitSites(prior,loadPermitSites().sites,'2026-12-22',require('../data/roamer.json').stations);
 const known=new Set(prior.map(p=>p.id));
 assert.deepEqual(records.filter(p=>known.has(p.id)&&p.lastVerifiedAt!==at).map(p=>p.slug),[]);
});

test('a station opened before Rivian lists it is not credited to Rivian',()=>{
 const M=require('../js/location-model.js');
 assert.match(M.sourceLine({lastVerified:'2026-12-22',reportedOpen:'2026-12-22'}),/^Updated · /);
 assert.match(M.sourceLine({lastVerified:'2026-12-22'}),/^Updated from Rivian · /);
});
