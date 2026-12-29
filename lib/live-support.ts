import {closeUrl,knownVersion,parseTrends,type Publication} from './live-feed';
import {isSession,sessionTimes,preceding} from './session-clock';
import type {Period} from './horizon-data';

const dates=(v:string)=>isSession(v);
const stamp=(s:string,now:number)=>typeof s==='string'&&Number.isFinite(Date.parse(s))&&Date.parse(s)<=now+60_000;
export type HealthItem={
  asOf:string;checkedAt:string;status:'ok'|'degraded'|'failed';reason:string;attempts:number;
};
export type Health={schema:1;updatedAt:string;market?:HealthItem;close?:HealthItem};
export function parseHealth(value:unknown,now=Date.now()):Health{
  const data=value as Health;
  if(data?.schema!==1||!stamp(data.updatedAt,now))throw Error('health');
  const safe:Health={schema:1,updatedAt:data.updatedAt};
  for(const key of ['market','close'] as const){
    if(!data[key])continue;
    const {asOf,checkedAt,status,reason,attempts}=data[key]!;
    if(!dates(asOf)||!stamp(checkedAt,now)||!['ok','degraded','failed'].includes(status)||
      !Number.isInteger(attempts)||attempts<0||typeof reason!=='string'||reason.length>100)throw Error('check');
    safe[key]={asOf,checkedAt,status,reason,attempts};
  }
  if(!safe.market&&!safe.close)throw Error('empty health');
  return safe;
}
export type Stat={n:number;sessions:number;missing:number;late:number;unavailable:number;mae:number|null;baselineMae:number|null;hitRate:number|null;ic:number|null};
export type Forward={schema:1;asOf:string;periods:Record<Period,Stat&{
  drift:'pending'|'watch'|'stable';recent:Stat;previous:Stat;
  model:string|null; weightsSha256:string|null;
}>};
function parseStat(input:Stat) {
  const {n,sessions,missing,late,unavailable,mae,baselineMae,hitRate,ic}=input;
  if(![n,sessions,missing,late,unavailable].every(x=>Number.isSafeInteger(x)&&x>=0)||
    ![mae,baselineMae,hitRate].every(x=>n?typeof x==='number'&&Number.isFinite(x)&&x>=0:x===null)||
    (hitRate!==null&&hitRate>100)||(ic!==null&&(!Number.isFinite(ic)||Math.abs(ic)>1)))throw Error('statistics');
  return {n,sessions,missing,late,unavailable,mae,baselineMae,hitRate,ic};
}
export function parseForward(value:unknown,now=Date.now()):Forward{
  const data=value as Forward;
  const exchange=sessionTimes(data.asOf);
  if(data?.schema!==1||!exchange||exchange.close>now)throw Error('settlement day');
  const periods={} as Forward['periods'];
  for(const key of ['short','medium','long'] as const){
    const item=data.periods[key];
    const {drift,model,weightsSha256}=item;
    if(model===null?weightsSha256!==null||item.n>0:!model||model.length>64||
      typeof model!=='string'||!weightsSha256||!/^[a-f0-9]{64}$/.test(weightsSha256))throw Error('model');
    if(!['pending','watch','stable'].includes(drift))throw Error('drift');
    const recent=parseStat(item.recent),previous=parseStat(item.previous);
    const expected=recent.sessions<20?'pending':recent.mae!>recent.baselineMae!||
      (recent.ic!==null&&recent.ic<0)?'watch':'stable';
    if(drift!==expected||recent.sessions+previous.sessions>item.sessions||recent.n+previous.n>item.n||
      recent.sessions>20||previous.sessions>20||item.sessions>252)throw Error('windows');
    periods[key]={...parseStat(item),drift,recent,previous,model,weightsSha256};
  }
  return {schema:1,asOf:data.asOf,periods};
}
type Entry={asOf:string;revision:number;publishedAt:string;path:string};
export function historyPaths(input:unknown,through:string,now=Date.now()){
  const {schema,entries}=input as {schema:number;entries:Entry[]};
  if(schema!==1||!Array.isArray(entries)||entries.length>10000)throw Error('manifest');
  const days=new Map<string,Entry>();
  let last='',sequence=0;
  for(const {asOf,revision,publishedAt,path} of entries){
    if(last!==asOf)sequence=0;
    if(!dates(asOf)||!Number.isSafeInteger(revision)||revision<1||!stamp(publishedAt,now)||
      asOf<last||revision!==++sequence||Date.parse(publishedAt)<sessionTimes(asOf)!.close+45*60000||
      path!=='history/'+asOf+'/r'+revision+'.json')throw Error('archive path');
    last=asOf;
    // Use the first publication for turning-point reminders and historical review.
    if(asOf<through&&revision===1)days.set(asOf,{asOf,revision,publishedAt,path});
  }
  return Array.from(days.values()).sort((a,b)=>b.asOf.localeCompare(a.asOf)).map(item=>(
    {...item,url:closeUrl.replace('close.json',item.path)}));
}

export type Lean=Pick<Publication,'asOf'|'source'|'closeAt'|'trends'|'revision'|'publishedAt'|'version'|'sessions'> & {counts:Record<Period,number>};
export function parseLean(value:unknown,now=Date.now()):Lean{
  const {asOf,source,closeAt,sessions,trends,revision,publishedAt,counts,version}=value as Publication&Lean;
  if(!trends||!Array.isArray(sessions)||sessions.length!==253||sessions.at(-1)!==asOf||
    !sessions.every((d,i)=>dates(d)&&(!i||preceding(d)===sessions[i-1]))||sessionTimes(asOf)?.close!==Date.parse(closeAt)||
    Date.parse(closeAt)+45*60000>now||!publishedAt||!stamp(publishedAt,now)||!Number.isInteger(revision)||
    !knownVersion(version)||Date.parse(publishedAt)<Date.parse(closeAt)+45*60000||
    !revision||revision<1||typeof source!=='string'||source.length>100||
    ![counts.short,counts.medium,counts.long].every(n=>Number.isInteger(n)&&n>=556&&n<=617))throw Error('trends');
  return {asOf,source,closeAt,trends:parseTrends(trends,sessions),revision,publishedAt,counts,version,sessions};
}
