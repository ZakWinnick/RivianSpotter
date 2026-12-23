const test=require('node:test'),assert=require('node:assert/strict');
const base={type:'RAN',status:'open',listed:true,lat:48.105,lng:-123.379,chargerCount:8};
const old={...base,id:1,slug:'old-page',sourceId:'US-RIV-L1',address:'2737 E HWY 101, SUITE EV, Port Angeles, WA 98362, USA',firstSeen:'2026-10-16',legacyIds:[9],legacySlugs:['older'],promotion:{plannedSourceId:'P'}};
const now={...base,id:2,slug:'new-page',sourceId:'US-RIV-L2',address:'2737 E Hwy 101, Port Angeles, WA 98362, USA',firstSeen:'2026-12-14'};
const stations=[{sourceId:'US-RIV-L1',networkListed:false},{sourceId:'US-RIV-L2',networkListed:true}];

test('a replaced listing at the same address folds into one page that keeps every link',async()=>{
 const {mergeRelisted}=await import('../scripts/merge-relisted.mjs');
 const [page,...rest]=mergeRelisted([old,now],stations);
 assert.equal(rest.length,0);assert.equal(page.sourceId,'US-RIV-L2');assert.equal(page.id,1);assert.equal(page.slug,'old-page');assert.equal(page.firstSeen,'2026-10-16');
 assert.deepEqual(page.legacyIds,[9,2]);assert.deepEqual(page.legacySlugs,['older','new-page']);assert.deepEqual(page.mergedSourceIds,['US-RIV-L1']);
 // The next refresh reads both from the map again, by now without the old one in the station list.
 const again=mergeRelisted([{...old,id:77,slug:'again',firstSeen:'2026-12-23',legacyIds:undefined,legacySlugs:undefined,promotion:undefined},page],[stations[1]],[page]);
 assert.equal(again.length,1);assert.equal(again[0].id,1);assert.equal(again[0].slug,'old-page');assert.deepEqual(again[0].legacySlugs,['older','new-page']);
});
test('two live stations at one address, or different addresses, stay separate',async()=>{
 const {mergeRelisted}=await import('../scripts/merge-relisted.mjs');
 assert.equal(mergeRelisted([old,now],stations.map(s=>({...s,networkListed:true}))).length,2);
 assert.equal(mergeRelisted([old,{...now,address:'1 Other St, Port Angeles, WA 98362, USA'}],stations).length,2);
 assert.equal(mergeRelisted([old,{...now,type:'Waypoint'}],stations).length,2);
});
