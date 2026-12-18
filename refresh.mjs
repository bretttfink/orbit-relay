const sources={main:'https://game.planetarion.com/botfiles/',winter:'https://winter.planetarion.com/botfiles/'};
const fmt=n=>n.toLocaleString('en-US');
const cad=8*3600000;
const nplan=s=>Object.values(s.groups).flat().length;
const sameWorld=(a,b)=>a&&b&&(a.id&&b.id?a.id===b.id:a.name===b.name&&a.race===b.race);
function listing(raw,label){
  const s=raw.trim();
  if(s.length>2000000||!s.startsWith('Content: Planetarion '+label+' Listing')||!s.endsWith('\nEndOfPlanetarionDumpFile'))throw Error(label+' file missing or incomplete');
  const tick=Number(s.match(/^Tick:\s*(\d+)\s*$/m)?.[1]);
  if(!Number.isSafeInteger(tick)||!s.includes('Format: '))throw Error('Missing tick or format');
  const rows=s.slice(s.indexOf('\n',s.indexOf('Format: '))).trim().split(/\r?\n/).slice(0,-1).filter(v=>v.trim()).map(v=>v.split('\t'));
  if(!rows.length||rows.length>12000) throw Error('Invalid row count');
  return {tick,rows};
}
function snapshot(pl,gl,source,checked=Date.now()){
  function num(x){if(!/^\d+$/.test(x)||!Number.isSafeInteger(+x))throw Error('Invalid number');return +x}
  function name(s){if(!/^".*"$/.test(s))throw Error('Missing name');return s.slice(1,-1).slice(0,95)}
  if(!Object.hasOwn(sources,source))throw Error('Unknown game');
  const p=listing(pl,'Planet'),g=listing(gl,'Galaxy');
  if(g.tick!==p.tick)throw Error('Planet and galaxy files are from different ticks');
  const groups={},galaxies={},seen=new Set();
  for(const [x,y,n,size,score,value,xp] of g.rows){
    const k=num(x)+':'+num(y);
    if(galaxies[k])throw Error('Duplicate galaxy');
    galaxies[k]={name:name(n),size:num(size),score:num(score),value:num(value),xp:num(xp)};
  }
  for(const [id,x,y,z,n,ruler,race,size,score,value,xp,special] of p.rows){
    const k=num(x)+':'+num(y), coord=k+':'+num(z);
    if(!galaxies[k]||seen.has(coord)||!id||!race) throw Error('Unknown or repeated coordinate');
    seen.add(coord);
    (groups[k]??=[]).push({z:+z,id,name:name(n),ruler:name(ruler),special:special?name(special):" ",race:race.slice(0,10),size:num(size),score:num(score),value:num(value),xp:num(xp)});
  }
  return {source,checked,tick:p.tick,groups,galaxies};
}
function addTick(history,next){
  let last=history.at(-1);
  if(!last)return [next];
  if(last.source!==next.source)throw Error('Cannot combine game servers');
  const before=Object.values(last.groups).flat(),after=Object.values(next.groups).flat();
  const useId=before.every(a=>a.id)&&after.every(a=>a.id);const known=new Set(before.map(a=>useId?a.id:a.name+'|'+a.race));
  const shared=after.filter(a=>known.has(useId?a.id:a.name+'|'+a.race)).length;
  if(after.length<before.length*.45&&next.tick>=last.tick)throw Error('Incomplete listing');
  if(shared<Math.min(before.length,after.length)*.15) {
    if(next.tick<=last.tick&&next.checked>last.checked)return [next];
    throw Error('Unrecognized round');
  }
  if(next.tick<last.tick)throw Error('Public file is behind the saved tick');
  if(next.tick===last.tick)return [...history.slice(0,-1),next];
  return [...history,next].slice(-18);
}
async function getPair(key){
  const pair=await Promise.all(['planet','galaxy'].map(async k=>{
    const r=await fetch(sources[key]+k+'_listing.txt',{credentials:'omit',referrerPolicy:'no-referrer',cache:'no-store',redirect:'error',signal:AbortSignal.timeout(16000)});
    if(!r.ok)throw Error('Public file unavailable');
    return r.text();
  }));
  return snapshot(...pair,key);
}

import {readFileSync,writeFileSync,mkdirSync,existsSync} from 'node:fs';
import {Script} from 'node:vm';
const template=readFileSync('index.html','utf8');
const start='/*ATLAS_START*/',end='/*ATLAS_END*/';
const [head,body]=template.split(start);
const [seed,tail]=body.split(end);
if(!tail||tail.includes(end)) throw Error('Check data boundaries');
const history='.history/atlas.json';
let data=JSON.parse(seed);
if(existsSync(history)){
 const saved=JSON.parse(readFileSync(history,'utf8'));
 if(saved.main?.length&&saved.winter?.length&&saved.alliances?.winter&&saved.alliances?.main)data=saved;
}
data.sync={};
for(const game of ['main','winter']){
 const attempted=Date.now();
 try{
  const map=await getPair(game);
  if(!nplan(map)||Object.keys(map.groups).length<1)throw Error('Empty round');
  const old=data[game].at(-1);
  data[game]=addTick(data[game],map);
  if(map.tick<old.tick)data.alliances[game]={tick:0,rows:[]};
  data.sync[game]={attempted,failed:false};
  console.log(game,'tick',map.tick,nplan(map),'planets');
  try{
   const res=await fetch(sources[game]+'alliance_listing.txt',{credentials:'omit',redirect:'error',signal:AbortSignal.timeout(15000)});
   if(!res.ok)throw Error('Unavailable');
   const a=listing(await res.text(),'Alliance');
   if(a.tick!==map.tick||!a.rows.every(r=>r.length===8&&r.every((c,i)=>i===1?/^".+"$/.test(c):/^\d+$/.test(c))))throw Error('Unmatched rankings');
   data.alliances[game]={tick:a.tick,rows:a.rows.map(r=>r.map((v,i)=>i===1?v.slice(1,-1):v))};
  }catch{console.warn(game,'Alliance rankings retained separately.')}
 }catch(err){
  data.sync[game]={attempted,failed:true};
  console.warn(game,'Retaining public tick',data[game].at(-1).tick,err.name);
 }
}
const json=JSON.stringify(data).replaceAll('<','\\u003c');
const html=head+start+json+end+tail;
new Script(html.split('<script>')[1].split('</script>')[0]);
mkdirSync('.history',{recursive:true});mkdirSync('public',{recursive:true});
writeFileSync(history,json);
writeFileSync('public/index.html',html);
