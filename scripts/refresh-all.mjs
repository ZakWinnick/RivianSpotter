import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {fileURLToPath} from 'node:url';
import {createRequire} from 'node:module';
import {refreshCharging,validateRefresh} from './refresh-charging.mjs';
const require=createRequire(import.meta.url), ROOT=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
const {refresh}=require('./refresh-locations.cjs');
const M=require('../js/location-model.js');
const load=file=>JSON.parse(fs.readFileSync(file,'utf8'));
export function validateSnapshot(places, summary, chargers, priorPlaces, priorChargers) {
  const previous=priorPlaces.filter(p=>p.sourceKind==='directory').length;
  if(summary.directoryCount<100 || summary.directoryCount<previous*0.85) throw Error('Official directory unexpectedly lost more than 15% of its listings');
  if(places.filter(p=>p.sourceKind==='directory').length!==summary.directoryCount) throw Error('Directory count mismatch');
  validateRefresh(chargers,priorChargers);
  const all=[...places,...chargers];
  for(const key of ['id','slug']) if(new Set(all.map(p=>p[key])).size!==all.length) throw Error(`Duplicate location ${key}`);
  for(const key of ['id','slug']) {
    const values=all.flatMap(p=>[p[key],...(p[key==='id'?'legacyIds':'legacySlugs']||[])]);
    if(new Set(values).size!==values.length)throw Error(`Conflicting location ${key} alias`);
  }
  for(const p of places) {
    if(p.sourceKind==='legacy')continue;
    // A record kept from the last release after its detail page failed retains its original date.
    if(!p.name||!p.state||!p.address||(p.retainedDetail?!p.lastVerified:p.lastVerified!==summary.date)) throw Error('Incomplete location record');
    if(!M.getOfficialLink(p))throw Error('Missing official location destination');
  }
  for(const p of chargers) if(p.listed!==false && (!M.isMapped(p)||(p.status!=='planned'&&!M.getDirectionsUrl(p))))throw Error('Unusable charging station map pin');
}
// Record when each listing was last confirmed by its source, so pages can show a time as well as a
// date now that the refresh runs more than once a day. A record kept from an earlier check keeps
// that check's time; one with no known time shows only its date.
export function stampCheckTimes(records, prior, {date, checkedAt, fresh=()=>true}) {
  const old=new Map(prior.map(p=>[p.slug,p]));
  for(const p of records) {
    if(p.lastVerified===date&&fresh(p)) {p.lastVerifiedAt=checkedAt;continue;}
    const o=old.get(p.slug);
    if(o?.lastVerifiedAt&&o.lastVerified===p.lastVerified)p.lastVerifiedAt=o.lastVerifiedAt;else delete p.lastVerifiedAt;
  }
  return records;
}
export async function refreshAll({cacheDir}={}) {
  const stage=fs.mkdtempSync(path.join(os.tmpdir(),'spotter-refresh-'));
  try {
    const date=new Date().toISOString().slice(0,10);
    const summary=await refresh({date,outputDir:stage});
    const placesCheckedAt=new Date().toISOString();
    const chargingSummary=await refreshCharging({date,outputDir:stage,cacheDir});
    const chargersCheckedAt=new Date().toISOString();
    const places=stampCheckTimes(load(path.join(stage,'data/locations.json')),load(path.join(ROOT,'data/locations.json')),{date,checkedAt:placesCheckedAt,fresh:p=>!p.retainedDetail});
    // A coming-soon list kept from the last run was not checked again.
    const chargers=stampCheckTimes(load(path.join(stage,'data/charging.json')),load(path.join(ROOT,'data/charging.json')),{date,checkedAt:chargersCheckedAt,fresh:p=>!(chargingSummary.comingSoon?.retained&&p.planningSource==='rivian-coming-soon')});
    for(const [file,data] of [['locations.json',places],['charging.json',chargers]]) fs.writeFileSync(path.join(stage,'data',file),JSON.stringify(data,null,2)+'\n');
    validateSnapshot(places,summary,chargers,load(path.join(ROOT,'data/locations.json')),load(path.join(ROOT,'data/charging.json')));
    for(const file of ['locations.json','refresh-summary.json','location-history.json','charging.json','charging-summary.json']) fs.copyFileSync(path.join(stage,'data',file),path.join(ROOT,'data',file));
    require('./generate-data.cjs').generate(ROOT);require('./generate-charging.cjs').generate(ROOT);
    console.log(`Validated refresh: ${places.length} places and ${chargers.filter(p=>p.listed!==false).length} charging stations`);
  } finally {fs.rmSync(stage,{recursive:true,force:true});}
}
if(process.argv[1]===fileURLToPath(import.meta.url)) {
  const i=process.argv.indexOf('--cache-dir');
  refreshAll({cacheDir:i<0?undefined:process.argv[i+1]}).catch(e=>{console.error(e);process.exitCode=1;});
}
