import {inferBatch,symbols} from '../../research/horizons/live.mjs';
import {validOHLCV,firstSession} from '../../research/horizons/bar-policy.mjs';
import {inspect,hash,modelVersion} from './publish.mjs';

const quoteNumber=x=>typeof x==='string'&&/^\$?(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?$/.test(x)
  ?Number(x.replace(/[$,]/g,'')):NaN;
const usDate=d=>d.slice(5,7)+'/'+d.slice(8,10)+'/'+d.slice(0,4);
const closeEnough=(a,b)=>Number.isFinite(b)&&Math.abs(a-b)<=.01001;
// Accept a complete secondary candle only for a missing final Yahoo candle,
// with matching issuer, same two exchange dates, two independently observed
// closes, and a verified split basis. Never splice individual OHLC fields.
export function corroboratedCandle(ticker,source,inspection,dates){
  if(ticker==='SPY'||!/^[A-Z]{1,6}$/.test(ticker)||inspection.issue!=='MISSING_CLOSE'||
     inspection.bars?.at(-1)?.date!==dates.at(-2)||inspection.events?.some(e=>e.date===dates.at(-1)))return null;
  const secondary=source.secondary,rows=secondary?.data?.tradesTable?.rows;
  const alternate=secondary?.stockAnalysis;
  if(alternate){
    // The fixed URL is bound to this ticker in the private request queue.
    // Stock Analysis does not echo the issuer, so additionally corroborate
    // three *previous* closes, the actual last trade and all four dates.
    if(secondary.requested!==ticker||alternate.status!==200||!Array.isArray(alternate.data)||
       alternate.data.length<4||alternate.data.length>300||inspection.bars.length<3)return null;
    const [last,...recent]=alternate.data.slice(0,4);
    if(last?.t!==dates.at(-1)||recent.some((r,i)=>r?.t!==dates.at(-2-i)||
        r.t!==inspection.bars.at(-1-i).date||!closeEnough(r.c,inspection.bars.at(-1-i).close)))return null;
    const bar={date:last.t,open:last.o,high:last.h,low:last.l,close:last.c,volume:last.v};
    return validOHLCV(bar)&&closeEnough(bar.close,source.chart.result[0].meta.regularMarketPrice)?bar:null;
  }
  if(secondary?.status?.rCode!==200||secondary.data?.symbol!==ticker||!Array.isArray(rows)||
     rows.length<2||rows.length>12||rows[0]?.date!==usDate(dates.at(-1))||rows[1]?.date!==usDate(dates.at(-2))||
     new Set(rows.map(r=>r?.date)).size!==rows.length)return null;
  const row=rows[0];
  const candle={date:dates.at(-1),open:quoteNumber(row.open),high:quoteNumber(row.high),
    low:quoteNumber(row.low),close:quoteNumber(row.close),volume:quoteNumber(row.volume)};
  if(!validOHLCV(candle)||!closeEnough(quoteNumber(rows[1].close),inspection.bars.at(-1).close)||
    !closeEnough(candle.close,source.chart.result[0].meta.regularMarketPrice))return null;
  return candle;
}

export function repairWindow(rows,now){
  const session=rows.filter(s=>Date.parse(s.closes_at)<=now).at(-1);
  const next=rows.find(s=>s.session_date>session?.session_date);
  const close=Date.parse(session?.closes_at),open=Date.parse(next?.opens_at);
  if(!(now>=close+6*3600000&&now<=close+22*3600000&&now<open-15*60000))throw Error('Outside release window');
  return {session,deadline:Math.min(open-15*60000,close+22*3600000)};
}

export const unresolved=doc=>Object.fromEntries(Object.entries(doc.issues??{}).filter(([,v])=>v!=='SHORT_HISTORY'));

// Selective re-inference after the provider has finalized its daily bars.
// Preserve every existing prediction, the original cohort for the 64-day
// descriptive index, and all settlement records. The hash commits to the
// parent revision and the added inputs, not an imaginary full market panel.
export async function supplement(current,calendar,read,now,accepted=()=>{}) {
  const dates=calendar.map(r=>r.session_date),target=dates.at(-1);
  const closeTime=Date.parse(calendar.at(-1)?.closes_at);
  if(!current?.revision||current.asOf!==target||current.source!=='Yahoo Finance'||
      Date.parse(current.closeAt)!==closeTime||dates.length!==253||
      JSON.stringify(dates)!==JSON.stringify(current.sessions))throw Error('Stale session');
  const missing=Object.keys(unresolved(current));
  if(!missing.length)return current;
  if(missing.length>30||missing.some(t=>!symbols.includes(t)))throw Error('Unexpected input');
  const wanted=new Set([...missing,'SPY']), seen=new Set(), days=new Set(dates);
  const histories={},events={},secondary=[],alternate=[];
  for(let offset=0;offset<=symbols.length;offset+=20){
    for(const {ticker,payload} of await read(target,offset)){
      if(!wanted.has(ticker))continue;
      if(seen.has(ticker))throw Error('Unexpected input');
      seen.add(ticker);
      const clean=inspect(ticker,payload,days,closeTime,now);
      if(clean.issue==='MISSING_CLOSE'){
        const candle=corroboratedCandle(ticker,payload,clean,dates);
        if(candle){clean.bars.push(candle);(payload.secondary?.stockAnalysis?alternate:secondary).push(ticker)}
      }
      if(clean.bars?.at(-1)?.date!==target)continue;
      if(ticker!=='SPY'&&current.splitVerified.includes(ticker)&&
        JSON.stringify(current.splits[ticker]??[])!==JSON.stringify(clean.events))continue;
      histories[ticker]=clean.bars;
      if(clean.events.length&&ticker!=='SPY')events[ticker]=clean.events;
    }
  }
  const version=await modelVersion(dates,histories,events);
  if(['weightsSha256','model','features'].some(k=>current.version[k]!==version[k]))throw Error('Incompatible model');
  const batch=inferBatch({dates,histories});
  const benchmark=current.trends?.series?.find(s=>s.id==='SPY')?.values;
  let v=100;
  if(benchmark?.length!==64||batch.benchmark.slice(-63).some((x,i)=>Math.abs((v*=x)-benchmark[i+1])>0.00001))
    throw Error('Mismatched benchmark');
  const doc=JSON.parse(JSON.stringify(current)),added=[];
  for(const [t,member] of Object.entries(batch.members)){
    let improved=false;
    for(const [k,h] of Object.entries(doc.horizons)){
      if(h.rows[t]||!member[k])continue;
      h.rows[t]=[member[k]];
      h.count++;
      improved=true;
    }
    if(!improved)continue;
    if(!doc.splitVerified.includes(t))doc.splitVerified.push(t);
    if(events[t])doc.splits[t]=events[t];
    const from=dates.findIndex(d=>d>=firstSession(t));
    if(from+histories[t].length===dates.length){
      if(from)doc.issues[t]='SHORT_HISTORY';
      else delete doc.issues[t];
    }else doc.issues[t]='GAP';
    added.push(t);
  }
  if(!added.length)return current;
  doc.amendment={parent:current.revision,added,trendRevision:current.amendment?.trendRevision??current.revision,
    stockAnalysis:[...new Set([...(current.amendment?.stockAnalysis??[]),...alternate.filter(t=>added.includes(t))])],
    nasdaq:[...new Set([...(current.amendment?.nasdaq??[]),...secondary.filter(t=>added.includes(t))])]};
  doc.version.inputSha256=await hash([current.version.inputSha256,version.inputSha256,doc.amendment]);
  accepted(Object.fromEntries(added.map(t=>[t,histories[t]])));
  return doc;
}
