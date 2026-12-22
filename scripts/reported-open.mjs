/* Open a site as soon as the station network list reports it operational, without waiting for
   Rivian's map. The station joins the operating inventory, so a matching Coming Soon page keeps
   its link and becomes the open station's page. Once Rivian's map lists the station, the map's
   record is used instead. */
import {normalize} from './refresh-charging.mjs';

// Every fact an open listing needs; a station still missing one waits for the next refresh.
const complete=s=>/^US-RIV-L\d+$/.test(s.sourceId||'')&&/^\d/.test(s.address||'')&&/^.+,\s*[A-Z]{2}$/.test(s.name||'')&&s.chargerCount>0&&Number.isFinite(s.lat)&&Number.isFinite(s.lng);

export function withReportedOpen(active,stations,date,prior=[]){
 const listed=new Set(active.map(p=>p.sourceId)),old=new Map(prior.map(p=>[p.sourceId,p]));
 const added=stations.filter(s=>{
  if(listed.has(s.sourceId)||s.networkListed===false||!complete(s))return false;
  const before=old.get(s.sourceId);
  // A station the map has listed before is left to the map, so one Rivian removes isn't held open.
  // One opened here stays open through a later outage, which its page reports separately.
  return before?!!before.reportedOpen:/^operational$/i.test(s.reportedStatus||'');
 }).map(s=>{
  const [,city,state]=s.name.match(/^(.+),\s*([A-Z]{2})$/),before=old.get(s.sourceId);
  const rivianOnly=/all evs/i.test(s.access||'')?false:/rivian/i.test(s.access||'')?true:null;
  const record=normalize({properties:{id:s.sourceId,network:'Rivian Adventure Network',name:s.name,address:s.address,city,state,count:s.chargerCount,maxkw:s.maxKw??null,rivianonly:rivianOnly},geometry:{coordinates:[s.lng,s.lat]}},date,before);
  return record&&{...record,coordinateSource:'Station network list',reportedOpen:before?.reportedOpen||date};
 }).filter(Boolean);
 return [...active,...added];
}
