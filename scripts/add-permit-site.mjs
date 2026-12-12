#!/usr/bin/env node
/* Add (or update) a permit site in data/permit-sites.json from a RAN Tracker post.

   node scripts/add-permit-site.mjs --city Jackson --state WY --address "520 West Broadway" \
     --stage permit-filed --reported 2026-10-20 --source https://x.com/rantracker/status/123

   The pin comes from geocoding the permit address with OpenStreetMap Nominatim. Pass --lat and
   --lng instead to enter coordinates yourself. Updating a site already in the file keeps its pin
   when --lat and --lng are omitted. A reported-open post can add an opening report with
   --chargers --connector --trailer-friendly --rivian-price --other-price and --nearby or
   --amenities. Optional: --max-kw --trailer-stalls --idle-fee --access --working --payment
   --opening-source.
   Then run `npm run refresh:permits` so merging publishes it. */
import fs from 'node:fs';
import {PERMIT_FILE,STAGES,validatePermitSites} from './permit-sites.mjs';

const CANADA=new Set('AB BC MB NB NL NS NT NU ON PE QC SK YT'.split(' '));

export async function geocode({address,city,state},fetchImpl=fetch){
  const query=new URLSearchParams({street:address,city,state,country:CANADA.has(state)?'Canada':'United States',format:'jsonv2',limit:'1'});
  const r=await fetchImpl(`https://nominatim.openstreetmap.org/search?${query}`,{headers:{'User-Agent':'RivSpotter permit curation (support@rivspotter.com)'},signal:AbortSignal.timeout(20000)});
  if(!r.ok)throw Error(`Geocoding failed: HTTP ${r.status}`);
  const [hit]=await r.json();
  if(!hit)return null;
  return {lat:Math.round(Number(hit.lat)*1e6)/1e6,lng:Math.round(Number(hit.lon)*1e6)/1e6,coordinateSource:'OpenStreetMap Nominatim geocode of the permit address (© OpenStreetMap contributors)'};
}

export function upsertSite(data,site){
  const same=s=>s.state===site.state&&s.city.trim().toLowerCase()===site.city.trim().toLowerCase()&&s.address.trim().toLowerCase()===site.address.trim().toLowerCase();
  // An update keeps the pin, address note, and earlier report when this call doesn't replace them.
  const sites=data.sites.some(same)?data.sites.map(s=>same(s)?{...s,...site}:s):[...data.sites,site];
  return validatePermitSites({...data,sites:sites.sort((a,b)=>a.state.localeCompare(b.state)||a.city.localeCompare(b.city)||a.address.localeCompare(b.address))});
}

const list=text=>text.split(',').map(item=>item.trim()).filter(Boolean);
export function openingFromFlags(value){
  const chargers=value('--chargers'),connector=value('--connector'),trailer=value('--trailer-friendly'),rivian=value('--rivian-price'),other=value('--other-price'),nearby=value('--nearby'),amenities=value('--amenities');
  const given=[chargers,connector,trailer,rivian,other];
  if(!given.some(Boolean)&&!nearby&&!amenities)return undefined;
  if(!given.every(Boolean)||(!nearby&&!amenities))throw Error('An opening report needs --chargers --connector --trailer-friendly --rivian-price --other-price and --nearby or --amenities');
  const money=amount=>/^\$\d+\.\d{2}$/.test(amount)?amount:/^\d+\.\d{2}$/.test(amount)?`$${amount}`:null;
  const rivianPrice=money(rivian),otherPrice=money(other);
  if(!rivianPrice||!otherPrice)throw Error('Prices must look like 0.54 or $0.54');
  const opening={chargers:Number(chargers),connector,trailerFriendly:Number(trailer),rates:{Rivian:rivianPrice,'Other EVs':otherPrice},...(nearby?{nearby:list(nearby)}:{}),...(amenities?{amenities:list(amenities)}:{})};
  if(value('--max-kw'))opening.maxKw=Number(value('--max-kw'));
  if(value('--trailer-stalls'))opening.trailerStalls=list(value('--trailer-stalls'));
  if(value('--idle-fee'))opening.idleFee=value('--idle-fee');
  if(value('--access'))opening.access=value('--access');
  if(value('--working'))opening.working=value('--working');
  if(value('--payment'))opening.payment=value('--payment');
  if(value('--opening-source'))opening.sourceUrl=value('--opening-source');
  return opening;
}

async function main(){
  const args=process.argv.slice(2),value=flag=>{const i=args.indexOf(flag);return i<0?undefined:args[i+1];};
  const site={city:value('--city'),state:value('--state')?.toUpperCase(),address:value('--address'),stage:value('--stage'),reportedOn:value('--reported'),sourceUrl:value('--source')};
  if(Object.values(site).some(v=>!v))throw Error(`Usage: --city --state --address --stage (${Object.keys(STAGES).join('|')}) --reported YYYY-MM-DD --source <post URL> [--lat --lng] [--chargers --connector --trailer-friendly --rivian-price --other-price --nearby]`);
  const opening=openingFromFlags(value);
  const data=JSON.parse(fs.readFileSync(PERMIT_FILE,'utf8'));
  const existing=data.sites.find(s=>s.state===site.state&&s.city.trim().toLowerCase()===site.city.trim().toLowerCase()&&s.address.trim().toLowerCase()===site.address.trim().toLowerCase());
  let pin;
  if(value('--lat')&&value('--lng')){
    const lat=Number(value('--lat')),lng=Number(value('--lng'));
    const samePin=existing&&existing.lat===lat&&existing.lng===lng;
    pin={lat,lng,coordinateSource:samePin?existing.coordinateSource:'Entered manually from the permit address'};
  }else if(existing)pin={};
  else pin=await geocode(site);
  if(!pin)throw Error(`Couldn’t find “${site.address}, ${site.city}, ${site.state}” on the map. Check the address, or pass --lat and --lng.`);
  const saved=upsertSite(data,{...site,...(opening?{opening}:{}),...pin});
  fs.writeFileSync(PERMIT_FILE,JSON.stringify(saved,null,2)+'\n');
  const kept=saved.sites.find(s=>s.state===site.state&&s.city.trim().toLowerCase()===site.city.trim().toLowerCase()&&s.address.trim().toLowerCase()===site.address.trim().toLowerCase());
  console.log(`Saved ${site.city}, ${site.state} (${STAGES[site.stage]}) at ${kept.lat}, ${kept.lng}. Run npm run refresh:permits to publish it with your change.`);
}
if(process.argv[1]&&import.meta.url.endsWith(process.argv[1].split('/').pop()))main().catch(e=>{console.error(e.message);process.exitCode=1;});
