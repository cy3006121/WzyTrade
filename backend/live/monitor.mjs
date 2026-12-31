// Consecutive, confirmed publications. The receipt intentionally contains
// no symbol prices, individual orders or server credentials. This supports
// a later independent GitHub audit, never a claim of a live browser test.
import {sectors} from '../../research/horizons/live-trends.mjs';
import listings from '../../lib/listings.json' with {type:'json'};
const ids=Object.keys(sectors);
const sizes=ids.map(id=>listings.filter(s=>s.sector===sectors[id]).length);
const minute=60000;

export function observation(tape,health){
  const {asOf,updatedAt,groups,quality:q}=tape, all=groups.all, mark=health?.market;
  const time=Date.parse(updatedAt),checked=Date.parse(mark?.checkedAt);
  if(!Number.isFinite(time)||!Number.isFinite(checked)||checked<time||checked-time>=2*minute||
     mark.asOf!==asOf||!['ok','degraded'].includes(mark.status))throw Error('Inconsistent publication');
  const parts=ids.map(id=>groups[id]);
  const complete=Object.keys(groups).length===12&&all.total===617&&all.count===617&&
    parts.every((g,i)=>g?.count===sizes[i]&&g.total===sizes[i]&&Number.isFinite(g.changePct)&&
      [g.up,g.down,g.flat].every(n=>Number.isInteger(n)&&n>=0)&&g.up+g.flat+g.down===g.count)&&
    ['up','down','flat','count'].every(k=>parts.reduce((a,g)=>a+g[k],0)===all[k])&&
    Math.abs(parts.reduce((a,g)=>a+g.count*g.changePct,0)/617-all.changePct)<=.0000011;
  const age=time-Date.parse(all.at);
  const ok=complete&&mark.status==='ok'&&q?.grade==='full'&&q.stale===0&&q.missing.length===0&&
    q.unchangedCycles<2&&age>=0&&age<=15*minute;
  return {at:updatedAt,checkedAt:mark.checkedAt,count:all.count,stale:q.stale,
    state:ok?'OK':mark.status==='ok'?'CHECK_FAILED':mark.reason,
    sectors:ok?parts.map(g=>g.changePct):[]};
}

export function evidence(report,session,now){
  if(report?.schema!==1||report.asOf!==session.day||!Array.isArray(report.samples)||
     report.samples.length>100||!report.samples.length)throw Error('Missing observations');
  let streak=0,best=0,valid=0,last=-Infinity,prev=null,firstPass=null;
  for(const row of report.samples){
    const at=Date.parse(row.at),checked=Date.parse(row.checkedAt);
    if(!(at>=session.open&&at<session.close&&at>last&&checked>=at&&checked-at<2*minute&&checked<=now)||
       !Number.isInteger(row.count)||row.count<0||row.count>617||!Number.isInteger(row.stale)||row.stale<0||
       row.stale>row.count||!Array.isArray(row.sectors))throw Error('Invalid observations');
    const ok=row.state==='OK';
    if(ok&&(row.stale||row.count!==617||row.sectors.length!==11||!row.sectors.every(Number.isFinite)))
      throw Error('Incomplete observations');
    if(ok)valid++;
    const changed=ok&&prev&&row.sectors.some((x,i)=>x!==prev.sectors[i]);
    streak=changed&&at-last>=3*minute&&at-last<=8*minute?streak+1:0;
    if(streak>=2)firstPass??=row.at;
    best=Math.max(best,streak);
    last=at;
    prev=ok?row:null;
  }
  return {samples:report.samples.length,valid,best,firstPass};
}

export async function recordPublication(store,tape,now){
  const at=Date.parse(tape.updatedAt),session={day:tape.asOf,open:Date.parse(tape.openAt),close:Date.parse(tape.closeAt)};
  if(at>=session.close)return null;
  const path='checks/'+tape.asOf+'.json';
  const [saved,health,prior]=await Promise.all([store.read('market.json'),store.read('health.json'),store.read(path)]);
  if(saved?.updatedAt!==tape.updatedAt||JSON.stringify(saved.groups)!==JSON.stringify(tape.groups)||
    JSON.stringify(saved.quality)!==JSON.stringify(tape.quality)||saved.asOf!==tape.asOf)throw Error('Readback failed');
  const report=prior??{schema:1,asOf:tape.asOf,samples:[]};
  report.samples.push(observation(saved,health));
  report.summary=evidence(report,session,now());
  await store.write(path,report);
  return report.summary;
}
