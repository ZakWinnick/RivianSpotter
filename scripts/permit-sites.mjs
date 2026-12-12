/* Rivian Adventure Network sites found in public permit filings, curated by hand from RAN
   Tracker (https://x.com/rantracker) posts in data/permit-sites.json. These are not Rivian
   announcements; every entry links the post it came from. */
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
const ROOT=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
export const PERMIT_FILE=path.join(ROOT,'data/permit-sites.json');
export const STAGES={'funding-awarded':'Funding awarded','permit-filed':'Permit filed','permit-approved':'Permit approved','under-construction':'Under construction',
 // A post that names the site without a stage (often "added to Rivian's map"), or calls it open
 // although Rivian's charging map doesn't list it.
 reported:'Reported','reported-open':'Reported open'};
// A site with no update for this long is shown as "No update since …" rather than coming soon.
export const STALLED_MONTHS=18;
const STATES=new Set('AL AK AZ AR CA CO CT DE DC FL GA HI ID IL IN IA KS KY LA ME MD MA MI MN MS MO MT NE NV NH NJ NM NY NC ND OH OK OR PA RI SC SD TN TX UT VT VA WA WV WI WY AB BC MB NB NL NS NT NU ON PE QC SK YT'.split(' '));

export function validatePermitSites(data){
 if(data?.schemaVersion!==1||!Array.isArray(data.sites))throw Error('Invalid permit-sites.json');
 const source=data.source||{};
 if(typeof source.name!=='string'||!source.name||!/^https:\/\/(x|twitter)\.com\//.test(source.url||''))throw Error('permit-sites.json needs a source name and X profile URL');
 // The tracker's own map, cited by sites known only from the map (no individual post).
 if(source.mapUrl!=null&&!/^https:\/\/(www\.)?google\.com\/maps\//.test(source.mapUrl))throw Error('source.mapUrl must be a Google Maps link');
 const keys=new Set();
 for(const s of data.sites){
  const where=`${s.city}, ${s.state}`;
  if(typeof s.city!=='string'||!s.city.trim()||!STATES.has(s.state))throw Error(`Permit site needs a city and US state or Canadian province: ${where}`);
  if(typeof s.address!=='string'||!s.address.trim())throw Error(`Permit site needs the filed street address: ${where}`);
  if(!STAGES[s.stage])throw Error(`Permit site stage must be one of ${Object.keys(STAGES).join(', ')}: ${where}`);
  if(!/^\d{4}-\d{2}-\d{2}$/.test(s.reportedOn||''))throw Error(`Permit site needs reportedOn (YYYY-MM-DD): ${where}`);
  const url=new URL(s.sourceUrl||'about:blank');
  const fromMap=source.mapUrl&&s.sourceUrl===source.mapUrl;
  if(!fromMap&&(url.protocol!=='https:'||!['x.com','twitter.com'].includes(url.hostname)||!url.pathname.includes('/status/')))throw Error(`Permit site needs the source post URL on X, or the tracker's map: ${where}`);
  if(!Number.isFinite(s.lat)||!Number.isFinite(s.lng)||Math.abs(s.lat)>85||Math.abs(s.lng)>180)throw Error(`Permit site needs coordinates for the permit address (run scripts/add-permit-site.mjs): ${where}`);
  if(typeof s.coordinateSource!=='string'||!s.coordinateSource)throw Error(`Permit site needs coordinateSource: ${where}`);
  if(s.firstReported!=null&&!/^\d{4}-\d{2}-\d{2}$/.test(s.firstReported))throw Error(`firstReported must be YYYY-MM-DD: ${where}`);
  if(s.addressNote!=null&&typeof s.addressNote!=='string')throw Error(`addressNote must be text: ${where}`);
  validateOpening(s,where);
  const key=`${s.state}:${s.city.trim().toLowerCase()}:${s.address.trim().toLowerCase()}`;
  if(keys.has(key))throw Error(`Duplicate permit site: ${s.address}, ${where}`);keys.add(key);
 }
 return data;
}

export function loadPermitSites(file=PERMIT_FILE){
 if(!fs.existsSync(file))return {source:null,sites:[]};
 const data=validatePermitSites(JSON.parse(fs.readFileSync(file,'utf8')));
 return {source:data.source,sites:data.sites.map(s=>({...s,city:s.city.trim(),address:s.address.trim(),sourceName:data.source.name,sourceProfile:data.source.url,...(data.source.mapUrl&&s.sourceUrl===data.source.mapUrl?{fromMap:true}:{})}))};
}

// The permit facts shown with a coming-soon site.
export function permitDetails(site,date=new Date().toISOString().slice(0,10)){
 const cutoff=new Date(date+'T00:00:00Z');cutoff.setUTCMonth(cutoff.getUTCMonth()-STALLED_MONTHS);
 const stalled=site.reportedOn<cutoff.toISOString().slice(0,10);
 return {stage:site.stage,stageLabel:STAGES[site.stage],address:site.address,reportedOn:site.reportedOn,sourceUrl:site.sourceUrl,sourceName:site.sourceName,sourceProfile:site.sourceProfile,
  ...(site.siteName?{siteName:site.siteName}:{}),...(site.addressNote?{addressNote:site.addressNote}:{}),...(site.firstReported?{firstReported:site.firstReported}:{}),
  ...(site.opening?{opening:site.opening}:{}),
  ...(site.fromMap?{fromMap:true}:{}),...(stalled?{stalled:true}:{})};
}

// Facts a report states about a station it says is open, when Rivian's map still doesn't list it.
const OPENING_KEYS=new Set(['chargers','connector','maxKw','trailerFriendly','trailerStalls','rates','idleFee','access','working','payment','nearby','amenities','sourceUrl']);
const CONNECTORS=new Set(['NACS','CCS','J1772']);
const SHORT=/^https:\/\/(?:evroamer|rivianroamer)\.com\/charging\/sites\/US-RIV-L\d+$/;
function words(list,label,where){
 if(!Array.isArray(list)||!list.length||list.length>8||list.some(item=>typeof item!=='string'||!item.trim()||item.length>40))throw Error(`${label} must list the amenities from the source: ${where}`);
}
function validateOpening(s,where){
 if(s.opening==null)return;
 if(s.stage!=='reported-open')throw Error(`An opening report belongs on a reported-open site: ${where}`);
 const o=s.opening;
 if(!o||typeof o!=='object'||Array.isArray(o))throw Error(`opening must be an object: ${where}`);
 for(const key of Object.keys(o))if(!OPENING_KEYS.has(key))throw Error(`opening.${key} is not a stated opening fact: ${where}`);
 if(!Number.isInteger(o.chargers)||o.chargers<1||o.chargers>64)throw Error(`opening.chargers must be a count from the source: ${where}`);
 if(!CONNECTORS.has(o.connector))throw Error(`opening.connector must be NACS, CCS, or J1772: ${where}`);
 if(o.maxKw!=null&&(!Number.isInteger(o.maxKw)||o.maxKw<1||o.maxKw>2000))throw Error(`opening.maxKw must be a rated kilowatt figure from the source: ${where}`);
 if(!Number.isInteger(o.trailerFriendly)||o.trailerFriendly<0||o.trailerFriendly>o.chargers)throw Error(`opening.trailerFriendly must be a count no higher than the chargers: ${where}`);
 if(o.trailerStalls!=null){
  if(!Array.isArray(o.trailerStalls)||o.trailerStalls.length!==o.trailerFriendly||o.trailerStalls.some(name=>typeof name!=='string'||!/^[0-9]{1,2}[A-Z]$/.test(name))||new Set(o.trailerStalls).size!==o.trailerStalls.length)throw Error(`opening.trailerStalls must name each trailer-friendly stall: ${where}`);
 }
 const rates=o.rates;
 if(!rates||typeof rates!=='object'||Array.isArray(rates)||Object.keys(rates).sort().join('|')!=='Other EVs|Rivian')throw Error(`opening.rates needs Rivian and Other EVs prices: ${where}`);
 if(!/^\$\d+\.\d{2}$/.test(rates.Rivian)||!/^\$\d+\.\d{2}$/.test(rates['Other EVs']))throw Error(`opening prices must look like $0.54: ${where}`);
 if(o.nearby==null&&o.amenities==null)throw Error(`opening needs nearby amenities or site amenities from the source: ${where}`);
 if(o.nearby!=null)words(o.nearby,'opening.nearby',where);
 if(o.amenities!=null)words(o.amenities,'opening.amenities',where);
 for(const [key,limit] of [['idleFee',80],['access',80],['payment',120]])if(o[key]!=null&&(typeof o[key]!=='string'||!o[key].trim()||o[key].length>limit))throw Error(`opening.${key} must be the source text: ${where}`);
 if(o.working!=null){const match=/^(\d+) of (\d+)$/.exec(o.working);if(!match||Number(match[2])!==o.chargers||Number(match[1])>o.chargers)throw Error(`opening.working must be the source’s reported working count: ${where}`);}
 if(o.sourceUrl!=null&&!SHORT.test(o.sourceUrl))throw Error(`opening.sourceUrl must be the Roamer site page: ${where}`);
}
