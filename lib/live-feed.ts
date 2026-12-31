import names from './listings.json';
import archive from './market-trends.json';
import type {Forecast,Period} from './horizon-data';
import {isSession,sessionTimes,preceding,clock} from './session-clock';
import research from './expanded-results.json';
import registry from './model-registry.json';
export const marketUrl = 'https://yrxbzteencnzfxtiwvwf.supabase.co/storage/v1/object/public/wzytrade-live-public/market.json';
export const closeUrl = 'https://yrxbzteencnzfxtiwvwf.supabase.co/storage/v1/object/public/wzytrade-live-public/close.json';
const stocks = new Set(names.map(s=>s.ticker));
type Group = {count:number;total:number;up:number;down:number;flat:number;changePct:number|null;at:string|null};
export const publicResource=(name:'health.json'|'forward.json'|'manifest.json'|'trends.json'|'performance.json'|'charts.json'|'risk.json')=>closeUrl.replace('close.json',name);
export type Quality={grade:'full'|'minor'|'partial'|'limited';fresh:number;delayed:number;stale:number;
  missing:string[];delayedSymbols:string[];staleSymbols:string[];p50Sec:number;p95Sec:number;unchangedCycles:number;weakSectors:string[]};
export type Market = {asOf:string; updatedAt:string; openAt:string; closeAt:string; source:string; groups:Record<string,Group>;quality?:Quality};
export type Actions={splits?:Record<string,{date:string;ratio:number}[]>;splitVerified?:string[];revision?:number;
  historyDays?:string[];historyIncomplete?:boolean};
export type Version={model:string;features:string;weightsSha256:string;inputSha256:string;trainedFrom?:string};
export function knownVersion(version?:Version) {
  return !!version&&version.model===registry.model&&version.features===registry.features&&
    version.weightsSha256===registry.weightsSha256&&/^[0-9a-f]{64}$/.test(version.inputSha256)&&
    (!version.trainedFrom||version.trainedFrom===registry.trainedFrom);
}
export type Publication = {
  asOf:string; source:string; closeAt:string; sessions:string[]; trends:typeof archive|null;
  publishedAt?:string;version?:Version;issues?:Record<string,string>;
  history?:Publication[];
  horizons: Record<Period,{asOf:string;days:number;lookback:number;count:number;rows:Record<string,Forecast[]>}>;
}&Actions;

const dayFormat = new Intl.DateTimeFormat('sv-SE',{timeZone:'America/New_York',year:'numeric',month:'2-digit',day:'2-digit'});
const timeFormat = new Intl.DateTimeFormat('en-GB',{timeZone:'America/New_York',hourCycle:'h23',hour:'2-digit',minute:'2-digit'});
export const marketDay = (time:number) => dayFormat.format(time);
export const marketTime = (iso:string) => timeFormat.format(Date.parse(iso));
function session(day:string) {
  return isSession(day);
}
function instant(value:string) {
  if (typeof value!=='string'||!/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|\+00:00)$/.test(value)||!Number.isFinite(Date.parse(value))||
      new Date(value).toISOString().slice(0,10)!==value.slice(0,10))
    throw Error('time');
  return Date.parse(value);
}
function sourceLabel(value:string) {
  if(typeof value!=='string' || !value.trim() || value.length>100) throw Error('source');
  return value;
}
const positive=(n:number)=>Number.isFinite(n)&&n>0&&n<=Number.MAX_SAFE_INTEGER;

export function parseMarket(value:unknown,now=Date.now()):Market {
  const {asOf,updatedAt,openAt,closeAt,source,groups}=value as Market;
  const published=instant(updatedAt),open=instant(openAt),close=instant(closeAt);
  const actual=sessionTimes(asOf);
  if(!actual||actual.open!==open||actual.close!==close) throw Error('XNYS hours');
  if(!session(asOf)||marketDay(open)!==asOf||marketDay(close)!==asOf||close<=open||
     published<open||published>now+60_000) throw Error('market');
  const clean:Market={asOf,updatedAt,openAt,closeAt,source:sourceLabel(source),groups:{}};
  for(const {id,total} of archive.series.slice(1)) {
    const {count,up,down,flat,changePct,at}=groups[id];
    if(groups[id].total!==total||count<1||count!==up+down+flat||
      ![count,up,down,flat].every(n=>Number.isInteger(n)&&n>=0&&n<=total)) throw Error('breadth');
    if(count>0) {
      if(!Number.isFinite(changePct)||!at||marketDay(instant(at))!==asOf||
          instant(at)<open||instant(at)>close+300_000||instant(at)>published)
        throw Error('change');
    } else if(changePct!==null||at!==null) throw Error('missing');
    clean.groups[id]={count,total,up,down,flat,changePct,at};
  }
  const {all,...sectors}=clean.groups;
  for(const key of ['up','down','flat'] as const)
    if(all.count<556||Object.values(sectors).reduce((n,sector)=>n+sector[key],0)!==all[key]) throw Error('counts');
  const parts=Object.values(sectors);
  const weighted=parts.reduce((n,g)=>n+g.count*g.changePct!,0)/all.count;
  if(Math.abs(weighted-all.changePct!)>0.0000011||
    instant(all.at!)!==Math.min(...parts.map(g=>instant(g.at!)))) throw Error('inconsistent sectors');
  const quality=(value as Market).quality;
  if(quality){
    const {fresh,delayed,stale,p50Sec,p95Sec,unchangedCycles,grade}=quality;
    const weakSectors=Object.keys(sectors).filter(id=>sectors[id].count/sectors[id].total<.9);
    const lists=[quality.missing,quality.staleSymbols,quality.delayedSymbols];
    if(![fresh,delayed,stale,p50Sec,p95Sec,unchangedCycles].every(n=>Number.isSafeInteger(n)&&n>=0)
      ||grade!==(all.count===617?'full':all.count>=611?'minor':all.count>=587?'partial':'limited')
      ||p95Sec<p50Sec||fresh+delayed+stale!==all.count
      ||lists.some((list,i)=>!Array.isArray(list)||list.length!==[617-all.count,stale,delayed][i]||list.some(t=>!stocks.has(t)))
      ||new Set(lists.flat()).size!==lists.flat().length)throw Error('quality');
    clean.quality={fresh,delayed,stale,p50Sec,p95Sec,unchangedCycles,grade,weakSectors,
      missing:lists[0],staleSymbols:lists[1],delayedSymbols:lists[2]};
  }
  return clean;
}

export function marketStatus(data:Market,now=Date.now()){
  const {state,trading,unknown,session}=clock(now);
  const delayed=Date.parse(data.updatedAt)+15*60000<now;
  const age=Math.max(0,Math.min(now,Date.parse(data.closeAt))-Date.parse(data.groups.all.at!));
  const awaiting=state==='盤中'&&!!session&&now<session.open+6*60000&&data.asOf!==trading;
  const outdated=unknown||(!awaiting&&data.asOf!==trading)||(state==='盤中'&&delayed&&!awaiting);
  // A trade can age while a perfectly healthy five-minute batch is on
  // screen. Keep the warning, but distinguish it from a stalled feed.
  const oldTrades=!!data.quality?.stale||age>15*60000;
  const unchanged=state==='盤中'&&(data.quality?.unchangedCycles??0)>=2;
  const stale=outdated||oldTrades||unchanged;
  return {state,awaiting,outdated,oldTrades,unchanged,stale,age};
}

export function parseTrends(data:typeof archive,dates:string[]) {
  if(!Array.isArray(data.dates)||data.dates.length!==64||!Array.isArray(data.series)||data.series.length!==archive.series.length||
    data.dates.some((d,i)=>d!==dates[dates.length-64+i])) throw Error('trend dates');
  const series=archive.series.map(({id,name,total},i)=>{
    const row=data.series[i];
    if(row.id!==id||row.total!==total||!Number.isInteger(row.count)||row.count<1||row.count>total||
       !Array.isArray(row.values)||row.values.length!==64||row.values[0]!==100||!row.values.every(positive)) throw Error('trend');
    return {id,name,total,count:row.count,values:row.values};
  });
  if(series.slice(2).reduce((n,r)=>n+r.count,0)!==series[1].count) throw Error('coverage');
  return {dates:data.dates,series};
}

function parseRow(row:Forecast,day:string):Forecast {
  const {asOf,prediction,volatility,drawdown,intercept,trainedThrough,plan,contributions}=row;
  if(asOf!==day||!session(trainedThrough)||trainedThrough>=day||
     ![prediction,volatility,drawdown,intercept].every(Number.isFinite)||volatility<0||drawdown<0||drawdown>100||
     !Array.isArray(contributions)||contributions.length!==10||
     contributions.some(item=>!Array.isArray(item)||typeof item[0]!=='string'||item[0].length>64||!Number.isFinite(item[1]))||
     Math.abs(prediction-contributions.reduce((n,[,v])=>n+v,intercept))>0.00001) throw Error('forecast');
  const clean:Forecast={asOf,close:null,prediction,volatility,drawdown,intercept,trainedThrough,plan:null,
    contributions:contributions.map(([name,v])=>[name,v])};
  if(Number.isFinite(row.legacy)) clean.legacy=row.legacy;
  if(plan!==null) {
    const {stop,buyLow,buyHigh,tp1,tp2}=plan;
    const levels=[stop,buyLow,buyHigh,tp1,tp2];
    if(!levels.every((p,i)=>positive(p)&&(!i||levels[i-1]<p))) throw Error('levels');
    clean.plan={stop,buyLow,buyHigh,tp1,tp2};
    clean.close=buyHigh;
  }
  return clean;
}

const periods={short:[15,100],medium:[63,150],long:[252,253]};
export function parseClose(value:unknown,now=Date.now()):Publication {
  const {asOf,source,closeAt,sessions,trends,horizons}=value as Publication;
  if(sessionTimes(asOf)?.close!==instant(closeAt)||instant(closeAt)+45*60_000>now) throw Error('not closed');
  if(!session(asOf)||asOf>marketDay(now)||!Array.isArray(sessions)||sessions.length!==253||
      sessions.at(-1)!==asOf||sessions.some((d,i)=>!session(d)||(i&&preceding(d)!==sessions[i-1]))) throw Error('sessions');
  const clean={} as Publication['horizons'];
  const prices=new Map<string,number>();
  for(const period of Object.keys(periods) as Period[]) {
    const series=horizons[period];
    const [days,lookback]=periods[period];
    if(series.days!==days||series.lookback!==lookback||series.asOf!==asOf||!series.rows||Array.isArray(series.rows)||
       series.count<556||series.count!==Object.keys(series.rows).length) throw Error('period');
    const rows:Record<string,Forecast[]>={};
    for(const [ticker,records] of Object.entries(series.rows)) {
      if(!stocks.has(ticker)||!Array.isArray(records)||records.length!==1) throw Error('ticker');
      // Read-only compatibility filter for pre-2.5 publications. The frozen
      // protocol only admits rows within the verified issuer's own history.
      if(String(research.coverage[ticker as keyof typeof research.coverage][0])>sessions[sessions.length-lookback])continue;
      const row=parseRow(records[0],asOf);
      if(row.close!==null) {
        if(prices.has(ticker)&&prices.get(ticker)!==row.close) throw Error('mismatched reference');
        prices.set(ticker,row.close);
      }
      rows[ticker]=[row];
    }
    const count=Object.keys(rows).length;
    if((value as Publication).version&&(count!==series.count||Object.values(rows).some(([row])=>
      row.trainedThrough!==registry[period].trainedThrough||
      row.contributions.some(([name],i)=>name!==registry[period].columns[i]))))throw Error('model mismatch');
    if(count<556)throw Error('verified coverage');
    clean[period]={asOf,days,lookback,count,rows};
  }
  if(!prices.size) throw Error('no predictions');
  const result:Publication={asOf,source:sourceLabel(source),closeAt,sessions,horizons:clean,trends:trends===null?null:parseTrends(trends,sessions)};
  const {revision,publishedAt,version,splits,splitVerified,issues}=value as Publication;
  if(revision!==undefined||publishedAt||version){
    if(!revision||!Number.isSafeInteger(revision)||revision<1||!version||!publishedAt||instant(publishedAt)>now+60000
      ||instant(publishedAt)<instant(closeAt)+45*60000||!knownVersion(version))throw Error('version');
    result.revision=revision; result.publishedAt=publishedAt;
    result.version={model:sourceLabel(version.model),features:sourceLabel(version.features),weightsSha256:version.weightsSha256,
      inputSha256:version.inputSha256,...(version.trainedFrom?{trainedFrom:version.trainedFrom}:{})};
  }
  if(splitVerified||splits){
    if(!Array.isArray(splitVerified)||!splits||new Set(splitVerified).size!==splitVerified.length||
      splitVerified.some(t=>!stocks.has(t)))throw Error('unverified adjustments');
    result.splitVerified=splitVerified;
    result.splits={};
    for(const [ticker,actions] of Object.entries(splits)){
      if(!splitVerified.includes(ticker)||!Array.isArray(actions))throw Error('split');
      result.splits[ticker]=actions.map(({date,ratio},i)=>{
        if(!sessions.includes(date)||!positive(ratio)||(i&&date<=actions[i-1].date))throw Error('adjustment');
        return {date,ratio};
      });
    }
  }
  if(issues)result.issues=Object.fromEntries(Object.entries(issues).filter(([ticker,reason])=>stocks.has(ticker)&&typeof reason==='string'&&reason.length<=80));
  return result;
}
