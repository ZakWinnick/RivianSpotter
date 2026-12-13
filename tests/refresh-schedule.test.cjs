const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs');
const M=require('../js/location-model.js');
test('the refresh runs at 5 AM, 1 PM and 7 PM Pacific, with the full Roamer pass only at 5 AM',()=>{
 const yml=fs.readFileSync('.github/workflows/refresh.yml','utf8');
 const crons=[...yml.matchAll(/- cron: '([^']+)'\n\s+timezone: America\/Los_Angeles/g)].map(m=>m[1]);
 assert.deepEqual(crons,['0 5 * * *','0 13 * * *','0 19 * * *']);
 assert.match(yml,/ROAMER_DETAILS: \$\{\{ github\.event_name == 'schedule' && github\.event\.schedule != '0 5 \* \* \*' && 'missing' \|\| 'all' \}\}/);
});
test('location pages show the time a listing was last checked, in Pacific Time',()=>{
 assert.equal(M.sourceLine({lastVerified:'2026-12-14',lastVerifiedAt:'2026-12-14T03:12:00Z'}),'Updated from Rivian · Dec 13, 2026, 7:12 PM PST');
 assert.equal(M.sourceLine({lastVerified:'2026-07-01',lastVerifiedAt:'2026-07-01T20:05:00Z'}),'Updated from Rivian · Jul 1, 2026, 1:05 PM PDT');
 assert.equal(M.sourceLine({lastVerified:'2026-12-13'}),'Updated from Rivian · Dec 13, 2026');
 assert.equal(M.sourceLine({lastVerified:'2026-12-13',lastVerifiedAt:'not a time'}),'Updated from Rivian · Dec 13, 2026');
});
test('only listings confirmed by this run get its time; kept listings keep their own',async()=>{
 const {stampCheckTimes}=await import('../scripts/refresh-all.mjs');
 const prior=[{slug:'a',lastVerified:'2026-12-13',lastVerifiedAt:'2026-12-13T13:20:00Z'},{slug:'b',lastVerified:'2026-12-12',lastVerifiedAt:'2026-12-12T13:20:00Z'},{slug:'c',lastVerified:'2026-12-10'}];
 const records=[{slug:'a',lastVerified:'2026-12-13'},{slug:'b',lastVerified:'2026-12-12',retainedDetail:{}},{slug:'c',lastVerified:'2026-12-10'},{slug:'d',lastVerified:'2026-12-13'}];
 stampCheckTimes(records,prior,{date:'2026-12-13',checkedAt:'2026-12-13T21:40:00Z',fresh:p=>!p.retainedDetail});
 assert.deepEqual(records.map(p=>p.lastVerifiedAt),['2026-12-13T21:40:00Z','2026-12-12T13:20:00Z',undefined,'2026-12-13T21:40:00Z']);
 const kept=[{slug:'a',lastVerified:'2026-12-13',retainedDetail:{}}];
 stampCheckTimes(kept,prior,{date:'2026-12-13',checkedAt:'2026-12-13T21:40:00Z',fresh:p=>!p.retainedDetail});
 assert.equal(kept[0].lastVerifiedAt,'2026-12-13T13:20:00Z');
});
