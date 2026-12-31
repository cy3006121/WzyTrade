import {symbols,inferClose} from '../../research/horizons/live.mjs';
import {dailyIdentity,fields,firstSession,validOHLCV} from '../../research/horizons/bar-policy.mjs';
import models from '../../research/horizons/models.json' with {type:'json'};
import {parseStagedQuotes,groupQuotes,quoteQuality} from '../../scripts/quotes.mjs';

const allowed=new Set([...symbols,'SPY']);
const iso=t=>new Date(t).toISOString();
const day=t=>iso(t).slice(0,10);
const minutes=n=>n*60000;

export function calendarStatus(rows,now) {
  const sessions=rows.map(({session_date,opens_at,closes_at})=>
    ({day:session_date,openAt:iso(opens_at),closeAt:iso(closes_at)}));
  if(sessions.some((s,i)=>s.day!==s.openAt.slice(0,10)||s.day!==s.closeAt.slice(0,10)||
    s.openAt>=s.closeAt||(i&&sessions[i-1].day>=s.day)))throw Error('Calendar unavailable');
  const closed=sessions.filter(s=>Date.parse(s.closeAt)<=now);
  const upcoming=sessions.slice(closed.length);
  if(!closed.length||!upcoming.length)throw Error('Calendar unavailable');
  const due=closed.filter(s=>Date.parse(s.closeAt)+minutes(45)<=now).at(-1);
  return {previous:closed.at(-1).day,expected:due?.day??null,sessions:[...closed.slice(-7),...upcoming.slice(0,10)]};
}

// Yahoo quote arrays are already split-adjusted. Keep the action timeline
// solely for comparing a previously saved reference with today's basis.
function splitEvents(row,days,since) {
  if(row.events!==undefined&&(!row.events||typeof row.events!=='object'||Array.isArray(row.events)))return null;
  const raw=row.events?.splits;
  if(raw===undefined)return [];
  if(!raw||typeof raw!=='object'||Array.isArray(raw))return null;
  const seen=new Set(),events=[];
  for(const item of Object.values(raw)){
    if(!Number.isSafeInteger(item?.date)||item.date<=0||item.date>253402300799)return null;
    const date=day(item.date*1000);
    if(date<since)continue;
    const {numerator,denominator}=item;
    if(!days.has(date)||seen.has(date)||!Number.isFinite(numerator)||!Number.isFinite(denominator)||
       numerator<=0||denominator<=0||!Number.isFinite(numerator/denominator)||numerator/denominator<=0)return null;
    seen.add(date);
    events.push({date,ratio:numerator/denominator});
  }
  return events.sort((a,b)=>a.date.localeCompare(b.date));
}

export function inspect(ticker,payload,days,closeTime,now) {
  const result=payload?.chart?.result;
  const {meta,timestamp:stamps,indicators}=result?.[0]??{};
  const q=indicators?.quote?.[0];
  if(!payload||payload.chart?.error||result?.length!==1)return {issue:'NO_RESPONSE'};
  if(!dailyIdentity(ticker,meta))return {issue:'IDENTITY'};
  if(!Number.isSafeInteger(meta.regularMarketTime)||meta.regularMarketTime*1000<closeTime-minutes(2)||
     meta.regularMarketTime*1000>Math.min(now,closeTime+minutes(5)))return {issue:'STALE'};
  if(!Array.isArray(stamps)||!stamps.length||
     fields.some(k=>!Array.isArray(q?.[k])||q[k].length!==stamps.length))return {issue:'SHAPE'};
  const since=firstSession(ticker);
  const bars=[], seen=new Set();
  for(const [i,time] of stamps.entries()) {
    if(!Number.isSafeInteger(time)||time<=0||time*1000>now||i>0&&time<=stamps[i-1])return {issue:'TIMESTAMP'};
    const date=day(time*1000);
    if(seen.has(date))return {issue:'TIMESTAMP'};
    seen.add(date);
    if(!days.has(date)||date<since) continue;
    const bar={date,open:q.open[i],high:q.high[i],low:q.low[i],close:q.close[i],volume:q.volume[i]};
    if(validOHLCV(bar))bars.push(bar);
  }
  const expected=[...days].filter(d=>d>=since).length;
  const events=splitEvents(result[0],days,since);
  if(!events)return {issue:'SPLIT_UNKNOWN'};
  if(bars.at(-1)?.date!==day(closeTime))return {issue:'MISSING_CLOSE',bars,events};
  return {bars,events,issue:bars.length<expected?'GAP':expected<days.size?'SHORT_HISTORY':null};
}

export function closedBars(ticker,payload,days,closeTime,now) {
  return inspect(ticker,payload,days,closeTime,now).bars??null;
}

const encoder=new TextEncoder();
export async function hash(value){
  const digest=await crypto.subtle.digest('SHA-256',encoder.encode(JSON.stringify(value)));
  return Array.from(new Uint8Array(digest),b=>b.toString(16).padStart(2,'0')).join('');
}

// Uses the same canonical JSON as the frozen H1 report. Chunk-by-chunk
// hashing bounds peak memory and is independent of the database row order.
export async function modelVersion(dates,histories,splits) {
  const inputs=Object.keys(histories).sort();
  const chunks=[];
  for(let i=0;i<inputs.length;i+=20){
    chunks.push(await hash(inputs.slice(i,i+20).map(ticker=>[ticker,histories[ticker],splits[ticker]??[]])));
  }
  const trainedThrough=Object.fromEntries(Object.entries(models.weights).map(([k,v])=>[k,v['2026'].trainedThrough]));
  return {model:'H1-2026',features:'H1-10-v1',trainedFrom:models.provenance.start,trainedThrough,
    weightsSha256:await hash(models.weights),inputSha256:await hash([dates,chunks])};
}

// Private return value includes the aligned histories for same-day, read-only
// forward settlement. Only doc may be sent to public storage.
export async function prepareClose(calendar,read,now=Date.now(),review=async()=>{}) {
  const dates=calendar.map(r=>r.session_date);
  const target=dates.at(-1);
  const closeTime=Date.parse(calendar.at(-1)?.closes_at);
  if(!Number.isFinite(closeTime)||now<closeTime+minutes(45)||dates.length!==253)
    throw Error('Not a closed window');
  const days=new Set(dates);
  const histories={}, issues={}, splits={}, retry={};
  const received=new Set();
  for(let i=0;i<=symbols.length;i+=60) {
    const pages=await Promise.all([i,i+20,i+40].filter(offset=>offset<=symbols.length)
      .map(offset=>read(target,offset)));
    for(const rows of pages) for(const {ticker,payload} of rows){
      if(!allowed.has(ticker)||received.has(ticker)) throw Error('Unexpected input');
      received.add(ticker);
      const {bars,events,issue}=inspect(ticker,payload,days,closeTime,now);
      if(issue) {
        issues[ticker]=issue;
        if(issue!=='SHORT_HISTORY')retry[ticker]=issue;
      }
      if(bars?.at(-1)?.date===target){
        histories[ticker]=bars;
        if(events.length&&ticker!=='SPY')splits[ticker]=events;
      }
    }
  }
  for(const ticker of allowed)if(!received.has(ticker))retry[ticker]='NO_RESPONSE';
  await review(target,retry);
  if(received.size!==618||Object.keys(histories).length<557) throw Error('Insufficient history');
  const inferred=inferClose({dates,histories});
  if(!inferred.trends||Object.values(inferred.horizons).some(period=>period.count<556))
    throw Error('Insufficient predictions');
  const version=await modelVersion(dates,histories,splits);
  const splitVerified=symbols.filter(t=>histories[t]!==undefined);
  const doc={...inferred,source:'Yahoo Finance',closeAt:iso(closeTime),version,splits,splitVerified,issues};
  return {doc,histories,retry};
}
export async function buildClose(calendar,read,now) {
  return (await prepareClose(calendar,read,now)).doc;
}

export function buildMarket(session,rows,now=Date.now(),previous=null) {
  const {session_date:asOf,opens_at:openAt,closes_at:closeAt}=session;
  const quotes=parseStagedQuotes(symbols,rows,session,now);
  const groups=groupQuotes(quotes);
  const quality=quoteQuality(symbols,quotes,groups,previous,session,now);
  const failure=groups.all.count<556?'Insufficient quotes':Object.values(groups).some(g=>!g.count)?'Empty sector':
    quality.stale===groups.all.count?'Stale quotes':null;
  if(failure)throw Object.assign(Error(failure),{quality});
  return {source:'Yahoo Finance',asOf,openAt,closeAt,updatedAt:iso(now),groups,quality};
}
