// Wait through the first complete five-minute collection cycle after SQL cutover.
import {createHash} from 'node:crypto';
import {setTimeout as wait} from 'node:timers/promises';
const root='https://yrxbzteencnzfxtiwvwf.supabase.co/storage/v1/object/public/wzytrade-live-public/';
const website='https://cy3006121.github.io/WzyTrade/';
const deadline=Math.min(Date.now()+12*60_000,Date.parse('2026-12-29T20:35Z'));
async function get(path){
  const r=await fetch(path,{redirect:'error',cache:'no-cache',signal:AbortSignal.timeout(15000)});
  if(!r.ok)throw Error('not ready');
  return r;
}
if(Date.now()<Date.parse('2026-12-29T15:19Z'))throw Error('Outside rollout window');
let pageReady=false;
for(;;){
  if(Date.now()>=deadline)throw Error('New Pages + current full market/health were not available together');
  try{
    if(!pageReady)pageReady=createHash('sha256').update(new Uint8Array(await (await get(website)).arrayBuffer()))
      .digest('hex')==='967963c761b2113f2a9e5dfcc3c421d36679a601b9a1ef5c792656e038068c95';
    const health=(await (await get(root+'health.json')).json()).market;
    const data=await (await get(root+'market.json')).json();
    if(pageReady&&data.quality?.grade==='full'&&data.groups.all.count===617&&data.asOf==='2026-12-29'&&
      data.quality.stale===0&&health?.asOf===data.asOf&&health.status==='ok'&&
      Date.parse(data.updatedAt)>Date.now()-6*60_000&&Date.parse(health.checkedAt)>=Date.parse(data.updatedAt)-60_000)break;
  }catch{}
  await wait(30000);
}
console.log('New site and first complete health-checked cycle detected.');
