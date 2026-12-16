'use strict';
// The saved reader-facing digest is the only source of content in this template.
const fs = require('node:fs');
const escape = s => String(s).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;').replace(/'/g,'&#39;');
function inline(s) {
 const token=/\[([^\]]+)\]\((https:\/\/[^\s)]+)\)|\*\*([^*]+)\*\*/g;let out='',end=0,m;
 while((m=token.exec(s))){out+=escape(s.slice(end,m.index));if(m[1]){let u;try{u=new URL(m[2]);}catch{}out+=u&&u.protocol==='https:'?`<a href="${escape(u.href)}" style="color:#9dd7ab;text-decoration:underline">${escape(m[1])}</a>`:escape(m[1]);}else out+=`<strong>${escape(m[3])}</strong>`;end=token.lastIndex;}
 return out+escape(s.slice(end));
}
function parse(text){
 const result={brand:'RivSpotter',intro:[],sections:[],footer:[]};let section=null,item=null,footer=false;
 for(const line of text.replace(/\r\n/g,'\n').split('\n')){
  if(!line.trim())continue;
  if(line.startsWith('# ')){result.brand=line.slice(2);continue;}
  if(line.startsWith('## ')){section={name:line.slice(3),items:[]};result.sections.push(section);item=null;continue;}
  if(line.startsWith('### ')){if(!section){section={name:'Location updates',items:[]};result.sections.push(section);}item={name:line.slice(4),type:'',details:[],link:''};section.items.push(item);continue;}
  if(item){const link=line.match(/^\[View location\]\((https:\/\/[^\s)]+)\)$/);if(link){item.link=link[1];item=null;continue;}if(!item.type)item.type=line;else item.details.push(line);continue;}
  if(/^\[Explore the map\]\(/.test(line))footer=true;
  if(footer)result.footer.push(line);else if(!section)result.intro.push(line);else result.footer.push(line);
 }
 return result;
}
function locationType(item) {
 return item.type.split(' · ')[0].trim();
}
function groupLocations(sections) {
 const network = {name: 'Rivian Adventure Network', sections: []};
 const demoAndSpaces = {name: 'Demo Centers & Spaces', sections: []};
 const other = {name: 'Other locations', sections: []};
 const demoAndSpaceTypes = new Set(['Demo Center', 'Service and Demo Center', 'Service + Demo Center', 'Space']);
 for (const section of sections) {
  const locationsByGroup = new Map();
  for (const item of section.items) {
   const type = locationType(item);
   let group = other;
   if (type === 'Rivian Adventure Network' || type === 'RAN') group = network;
   else if (demoAndSpaceTypes.has(type)) group = demoAndSpaces;
   if (!locationsByGroup.has(group)) locationsByGroup.set(group, []);
   locationsByGroup.get(group).push(item);
  }
  for (const [group, items] of locationsByGroup) {
   group.sections.push({name: section.name, items});
  }
 }
 return [network, demoAndSpaces, other].filter(group => group.sections.length);
}
function renderLocationSummary(groups) {
 const rows = groups.map(group => {
  const count = group.sections.reduce((total, section) => total + section.items.length, 0);
  return `<tr>
   <th scope="row" align="left" style="padding:12px;border-bottom:1px solid #3d4a40;font-size:14px"><span style="color:#b0d9b5">${inline(group.name)}</span></th>
   <td align="right" style="padding:12px;border-bottom:1px solid #3d4a40;color:#ecf4ed;font-size:16px;font-weight:700">${count}</td>
  </tr>`;
 }).join('');
 return `<table aria-label="By location type" width="100%" cellpadding="0" cellspacing="0" style="margin:20px 0 0;background:#223128;border:1px solid #3d4a40;border-radius:8px">
  <thead><tr><th scope="col" align="left" style="padding:10px 12px;color:#b4c9b8;font-size:11px;letter-spacing:1px">BY LOCATION TYPE</th><th scope="col" align="right" style="padding:10px 12px;color:#b4c9b8;font-size:11px;letter-spacing:1px">COUNT</th></tr></thead>
  <tbody>${rows}</tbody>
 </table>`;
}
function render(text){
 if(typeof text!=='string'||!text.trim())throw Error('A saved digest body is required');
 const d = parse(text);
 const groups = groupLocations(d.sections);
 const count = d.sections.reduce((total, section) => total + section.items.length, 0);
 const newCount = d.sections.filter(section => section.name === 'Added to the map')
  .reduce((total, section) => total + section.items.length, 0);
 const tag=(name,count)=>`<span style="display:inline-block;background:#2c3d32;border-radius:16px;padding:6px 10px;margin:0 5px 6px 0;color:#d5e6d9;font-size:12px">${inline(name)} <strong>${count}</strong></span>`;
 const stat=(number,label)=>`<td width="33%" style="padding:14px 5px;text-align:center;border:1px solid #3d4a40;border-radius:8px;color:#ecf4ed"><strong style="font-size:23px">${number}</strong><br><span style="font-size:10px;letter-spacing:1px;color:#b4c9b8">${label}</span></td>`;
 const header=`<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#284b36;border-radius:10px"><tr><td style="padding:18px 20px;color:#fff;font-size:19px;font-weight:800;letter-spacing:.3px">${inline(d.brand)}</td><td align="right" style="padding:18px 20px;color:#dceadf;font-size:12px">${d.intro.length?inline(d.intro[0]):''}</td></tr></table>`;
 let content=header+d.intro.slice(1).map(t=>`<p style="color:#d3e1d5;font-size:14px;line-height:1.5;margin:18px 0">${inline(t)}</p>`).join('');
 if (count) {
  content += `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:16px 0"><tr>${stat(count,'LOCATIONS')}${stat(newCount,'NEWLY LISTED')}${stat(count-newCount,'OTHER UPDATES')}</tr></table>`;
  content += renderLocationSummary(groups);
  content += `<p style="color:#acc0b0;font-size:11px;font-weight:700;letter-spacing:1px;margin:20px 0 9px">BY CHANGE</p>${d.sections.filter(section => section.items.length).map(section => tag(section.name, section.items.length)).join('')}`;
 }
 for (const group of groups) {
  content += `<h2 style="font-size:18px;color:#ecf4ed;margin:28px 0 8px">${inline(group.name)}</h2>`;
  for (const section of group.sections) {
   content += `<h3 style="font-size:13px;color:#b4c9b8;margin:12px 0 8px">${inline(section.name)}</h3>`;
   for (const item of section.items) {
    const label = inline(item.type);
    const details = item.details.map(line =>
     `<p style="margin:6px 0;color:#c7d6c9;font-size:13px;line-height:1.5">${inline(line.replace(/^- /,'• '))}</p>`
    ).join('');
    const link = item.link
     ? `<p style="margin:12px 0 0;font-size:13px;font-weight:700">${inline(`[View location](${item.link})`)}</p>`
     : '';
    content += `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:0 0 9px;border:1px solid #3b4740;border-left:4px solid #8fc69a;border-radius:8px;background:#1e2822"><tr><td style="padding:14px 16px"><p style="margin:0 0 5px;color:#a8d6b2;font-size:11px;font-weight:700;letter-spacing:.4px">${label}</p><h4 style="margin:0 0 7px;color:#f2f7f2;font-size:16px;line-height:1.3">${inline(item.name)}</h4>${details}${link}</td></tr></table>`;
   }
  }
 }
 if(d.footer.length)content+=`<div style="text-align:center;padding:18px 6px 0;color:#aebfb2;font-size:12px;line-height:1.6">${d.footer.map(x=>{const match=x.match(/^\[Explore the map\]\((https:\/\/[^\s)]+)\)$/);return match?`<p style="margin:20px 0"><a href="${escape(match[1])}" style="display:inline-block;padding:12px 20px;border-radius:22px;background:#b0d9b5;color:#15281b;font-size:14px;font-weight:700;text-decoration:none">Explore the map &rarr;</a></p>`:`<p style="margin:10px 0">${inline(x)}</p>`;}).join('')}</div>`;
 return `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head><body style="margin:0;background:#101713;font-family:Arial,Helvetica,sans-serif"><table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background:#101713"><tr><td align="center" style="padding:20px 10px"><table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="max-width:680px;background:#17211b;border:1px solid #35443a;border-radius:14px"><tr><td style="padding:20px">${content}</td></tr></table></td></tr></table></body></html>`;
}
module.exports={render,inline,parse};
if(require.main===module){if(process.argv.length!==3)throw Error('Usage: node email-template.cjs /path/to/email.md');process.stdout.write(render(fs.readFileSync(process.argv[2],'utf8')));}
