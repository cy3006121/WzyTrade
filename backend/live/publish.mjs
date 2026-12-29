import listings from '../../lib/listings.json' with {type:'json'};
import {symbols, inferClose} from '../../research/horizons/live.mjs';
import {parseStagedQuotes, groupQuotes} from '../../scripts/quotes.mjs';

const exchanges = {NYSE:['NYQ'], NASDAQ:['NMS','NGM','NCM'], BATS:['BTS'], AMEX:['ASE']};
const venues = new Map(listings.map(s=>[s.ticker,exchanges[s.exchange]]));
venues.set('SPY',['PCX']);
const prices=['open','high','low','close','volume'];

// Fetch one consistent split-adjusted window per security. A split never
// splices yesterday's unadjusted prices onto today's adjusted history.
export function closedBars(ticker, payload, days, closeTime, now) {
  const result=payload?.chart?.result;
  const {meta:m,timestamp:stamps,indicators}=result?.[0]??{};
  const q=indicators?.quote?.[0];
  if(payload?.chart?.error||result?.length!==1||!m||
    m.symbol!==ticker.replace('.','-')||m.currency!=='USD'||m.dataGranularity!=='1d'||
    m.exchangeTimezoneName!=='America/New_York'||!venues.get(ticker)?.includes(m.exchangeName)||
    m.instrumentType!==(ticker==='SPY'?'ETF':'EQUITY')||
    !Number.isSafeInteger(m.regularMarketTime)||m.regularMarketTime*1000<closeTime-120000||
    m.regularMarketTime*1000>now||!Array.isArray(stamps)||!stamps.length||
    prices.some(k=>!Array.isArray(q?.[k])||q[k].length!==stamps.length)) return null;
  const bars=[];
  const seen=new Set();
  for(const [i,time] of stamps.entries()){
    if(!Number.isSafeInteger(time)||time<=0||time*1000>now||i>0&&time<=stamps[i-1])return null;
    const date=new Date(time*1000).toISOString().slice(0,10);
    if(seen.has(date))return null;
    seen.add(date);
    if(!days.has(date))continue;
    const [open,high,low,close,volume]=prices.map(k=>q[k][i]);
    if(![open,high,low,close,volume].every(v=>Number.isFinite(v)&&v>0)||
      !Number.isSafeInteger(volume)||high<Math.max(open,close)||low>Math.min(open,close))continue;
    bars.push({date,open,high,low,close,volume});
  }
  return bars;
}

export async function buildClose(calendar,read,now=Date.now()) {
  const dates=calendar.map(r=>r.session_date);
  const target=dates.at(-1);
  const closeTime=Date.parse(calendar.at(-1)?.closes_at);
  if(!Number.isFinite(closeTime)||now<closeTime+45*60_000||dates.length!==253)
    throw Error('Not a closed window');
  const days=new Set(dates);
  const histories={};
  const received=new Set();
  // Limit server memory while transferring private inputs. No raw bars,
  // per-symbol returns, URLs or upstream HTTP bodies leave this worker.
  for(let i=0;i<=symbols.length;i+=60) {
    const pages=await Promise.all([i,i+20,i+40].filter(offset=>offset<=symbols.length)
      .map(offset=>read(target,offset)));
    for(const rows of pages) for(const {ticker,payload} of rows){
      if(!venues.has(ticker)||received.has(ticker)) throw Error('Unexpected input');
      received.add(ticker);
      const bars=closedBars(ticker,payload,days,closeTime,now);
      if(bars?.at(-1)?.date===target) histories[ticker]=bars;
    }
  }
  if(received.size!==618||Object.keys(histories).length<557) throw Error('Insufficient history');
  const doc=inferClose({dates,histories});
  if(!doc.trends||Object.values(doc.horizons).some(period=>period.count<556))
    throw Error('Insufficient predictions');
  return {...doc,source:'Yahoo Finance',closeAt:new Date(closeTime).toISOString()};
}

export function buildMarket(session,rows) {
  const {session_date:asOf,opens_at:openAt,closes_at:closeAt}=session;
  const source='Yahoo Finance';
  const quotes=parseStagedQuotes(symbols,rows,asOf);
  const groups=groupQuotes(quotes);
  if(groups.all.count<556)throw Error('Insufficient quotes');
  return {source,asOf,openAt,closeAt,updatedAt:new Date().toISOString(),groups};
}
