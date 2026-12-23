/* Show one page for a station Rivian lists twice at the same address.

   Rivian sometimes gives a station a new ID and keeps the old one on its map for a while. When the
   station network has dropped one of two listings at the same address and still lists the other,
   the dropped one is folded in: the older page keeps its ID and link, and every other ID and link
   for the station redirects to it. */
const street=p=>String(p.address||'').toLowerCase().replace(/,?\s*\b(?:suite|ste|unit)\s+[\w-]+/g,'').replace(/[^a-z0-9]+/g,' ').trim();
const near=(a,b)=>Math.abs(a.lat-b.lat)<0.001&&Math.abs(a.lng-b.lng)<0.0015;
const operating=p=>p.listed!==false&&p.status!=='planned';

export function mergeRelisted(records,stations,prior=[]){
 const station=new Map(stations.map(s=>[s.sourceId,s]));
 const already=new Map(prior.flatMap(p=>(p.mergedSourceIds||[]).map(id=>[id,p.sourceId])));
 const listedByNetwork=p=>{const s=station.get(p.sourceId);return !!s&&s.networkListed!==false;};
 const result=[...records];
 for(const dropped of records.filter(operating)){
  const matches=result.filter(p=>p!==dropped&&operating(p)&&p.type===dropped.type&&street(p)&&street(p)===street(dropped)&&near(p,dropped));
  if(matches.length!==1)continue;
  const [current]=matches;
  // Merged on an earlier refresh and still on Rivian's map: the page already has its links.
  if(already.get(dropped.sourceId)===current.sourceId){result.splice(result.indexOf(dropped),1);continue;}
  // Only merge on evidence that the ID was replaced; two live stations can share an address.
  if(!(station.has(dropped.sourceId)&&!listedByNetwork(dropped)&&listedByNetwork(current)))continue;
  const older=dropped.firstSeen<current.firstSeen?dropped:current,newer=older===dropped?current:dropped;
  const promotion=older.promotion||newer.promotion;
  const merged={...current,id:older.id,slug:older.slug,firstSeen:older.firstSeen,
   legacyIds:[...new Set([...(older.legacyIds||[]),...(newer.legacyIds||[]),newer.id])].filter(id=>id!==older.id),
   legacySlugs:[...new Set([...(older.legacySlugs||[]),...(newer.legacySlugs||[]),newer.slug])].filter(slug=>slug!==older.slug),
   ...(promotion?{promotion}:{}),mergedSourceIds:[...new Set([...(current.mergedSourceIds||[]),dropped.sourceId])].sort()};
  result[result.indexOf(current)]=merged;result.splice(result.indexOf(dropped),1);
 }
 return result;
}
