/**
 * Private worker input, for use with permission only. Never serve the returned
 * tape to clients, write it to the repository or use it as a settled daily bar.
 * See https://help.yahoo.com/kb/SLN2352.html for data provider restrictions.
 */
import listings from '../lib/listings.json' with {type:'json'};
import {sectors} from '../research/horizons/live-trends.mjs';
import {firstSession,symbolFor,venueOK} from '../research/horizons/bar-policy.mjs';

export const etfs = Object.freeze([
  'SPY','QQQ','DIA','IWM','SOXX', ...Object.keys(sectors)
]);
const venues = new Set(['NYQ','NMS','NCM','NGM','ASE','BTS','PCX']);
const positive = n => Number.isFinite(n) && n > 0;
const batchSize = 20;

// The Spark response order is unrelated to request order. Use regular-session
// metadata for the last traded price, not the open time of a five-minute bar.
function readQuote(ticker, row, session, now) {
  if (row?.response?.length !== 1) return;
  const m = row.response[0]?.meta;
  if (!m || m.symbol !== symbolFor(ticker) || m.currency !== 'USD' ||
      !venues.has(m.exchangeName) || m.exchangeTimezoneName !== 'America/New_York' ||
      m.instrumentType !== (etfs.includes(ticker) ? 'ETF' : 'EQUITY') ||
      m.range !== '1d' || m.dataGranularity !== '5m') return;
  const {regularMarketPrice:price, previousClose:prev, regularMarketTime} = m;
  if (!positive(price) || !positive(prev) || !Number.isSafeInteger(regularMarketTime) ||
      regularMarketTime <= 0 || regularMarketTime * 1000 > now) return;
  const at = new Date(regularMarketTime * 1000).toISOString();
  // US regular hours fall on the same UTC calendar day as the trading day.
  const bounded=session && typeof session==='object';
  if (session && at.slice(0,10) !== (bounded?session.session_date:session)) return;
  if (bounded && !etfs.includes(ticker) && (!venueOK(ticker,m.exchangeName)||session.session_date<firstSession(ticker))) return;
  // Allow consolidated closing prints, never pre-market or late extended
  // hours. The application still distinguishes receipt from trade time.
  if (bounded && !(regularMarketTime*1000>=Date.parse(session.opens_at) &&
                   regularMarketTime*1000<=Date.parse(session.closes_at)+300000)) return;
  return {price, prev, at};
}

export function parseStagedQuotes(symbols,rows,session,now=Date.now()) {
  const ids=new Map(symbols.map(s=>[symbolFor(s),s]));
  const quotes={}, seen=new Set();
  for(const {symbol,meta} of rows) {
    const ticker=ids.get(symbol);
    if(!ticker)continue;
    if(seen.has(ticker)){delete quotes[ticker];continue}
    seen.add(ticker);
    const quote=readQuote(ticker,{response:[{meta}]},session,now);
    if(quote)quotes[ticker]=quote;
  }
  return quotes;
}

export function quoteQuality(symbols,quotes,groups,previous,session,now) {
  const missing=[],delayedSymbols=[],staleSymbols=[],ages=[];
  const until=Math.min(now,Date.parse(session.closes_at));
  for(const symbol of symbols){
    const q=quotes[symbol];
    if(!q){missing.push(symbol);continue}
    const age=Math.max(0,Math.floor((until-Date.parse(q.at))/1000));
    ages.push(age);
    if(age>900) staleSymbols.push(symbol);
    else if(age>300) delayedSymbols.push(symbol);
  }
  ages.sort((a,b)=>a-b);
  const count=ages.length;
  const delayed=delayedSymbols.length,stale=staleSymbols.length;
  const weakSectors=Object.keys(sectors).filter(k=>groups[k].count<.9*groups[k].total);
  const unchanged=!!previous&&previous.asOf===session.session_date&&Object.entries(groups).every(([id,g])=>
    Object.entries(g).every(([key,value])=>previous.groups?.[id]?.[key]===value));
  return {
    grade:count===symbols.length?'full':count>=611?'minor':count>=587?'partial':'limited',
    fresh:count-delayed-stale,delayed,stale,missing,delayedSymbols,staleSymbols,
    p50Sec:ages[Math.ceil(count*.5)-1]??null,p95Sec:ages[Math.ceil(count*.95)-1]??null,
    unchangedCycles:unchanged?(previous.quality?.unchangedCycles??0)+1:0,weakSectors
  };
}

export async function fetchQuotes(symbols, {session, now, signal, fetcher = fetch} = {}) {
  if (!Array.isArray(symbols) || symbols.some(s => typeof s !== 'string' || !/^[A-Z]{1,6}(?:\.[A-Z])?$/.test(s)))
    throw new Error('Invalid US ticker');
  if (session !== undefined && !/^\d{4}-\d{2}-\d{2}$/.test(session)) throw new Error('Invalid trading day');
  const requested = [...new Set(symbols)];
  const quotes = {};
  let throttled = false;
  // Serial requests bound load, and stop immediately on throttling. A later
  // scheduled run can try again. Never substitute a prior day's quote.
  for (let i = 0; i < requested.length; i += batchSize) {
    signal?.throwIfAborted();
    const batch = requested.slice(i, i + batchSize);
    const ids = new Map(batch.map(s => [symbolFor(s), s]));
    const url = new URL('https://query1.finance.yahoo.com/v7/finance/spark');
    url.searchParams.set('interval', '5m');
    url.searchParams.set('range', '1d');
    url.searchParams.set('symbols', [...ids.keys()].join(','));
    const timeout = AbortSignal.timeout(8000);
    let spark;
    try {
      const response = await fetcher(url, {
        redirect: 'error', signal: signal ? AbortSignal.any([signal, timeout]) : timeout
      });
      if (!response.ok) {
        throttled = response.status === 429;
        await response.body?.cancel();
        break;
      }
      spark = (await response.json())?.spark;
    } catch {
      signal?.throwIfAborted();
      break;
    }
    if (spark?.error || !Array.isArray(spark?.result)) break;
    const seen = new Set();
    for (const row of spark.result) {
      const ticker = ids.get(row?.symbol);
      if (!ticker) continue;
      if (seen.has(ticker)) {
        delete quotes[ticker];
        continue;
      }
      seen.add(ticker);
      const quote = readQuote(ticker, row, session, now ?? Date.now());
      if (quote) quotes[ticker] = quote;
    }
  }
  return {source:'Yahoo Finance', quotes, missing:requested.filter(s => !quotes[s]), throttled};
}

// The public contract contains only market breadth and equal-weight returns.
// The sector IDs match the daily indices. ETFs do not participate in the pool.
export function groupQuotes(quotes) {
  const empty = () => ({count:0, total:0, up:0, down:0, flat:0, changePct:0, at:null});
  const groups = {all:empty()};
  const bySector = new Map();
  for (const [id,name] of Object.entries(sectors)) {
    groups[id] = empty();
    bySector.set(name, groups[id]);
  }
  let session;
  for (const {ticker,sector} of listings) {
    const industry = bySector.get(sector);
    groups.all.total++;
    industry.total++;
    const quote = quotes[ticker];
    if (!quote) continue;
    const {price,prev,at} = quote;
    if (!positive(price) || !positive(prev) || !Number.isFinite(Date.parse(at)) ||
        new Date(at).toISOString() !== at) throw new Error('Invalid quote');
    session ??= at.slice(0,10);
    if (at.slice(0,10) !== session) throw new Error('Mixed trading days');
    const pct = 100 * (price / prev - 1);
    if (!Number.isFinite(pct)) throw new Error('Invalid return');
    for (const group of [groups.all, industry]) {
      group.count++;
      group[price > prev ? 'up' : price < prev ? 'down' : 'flat']++;
      group.changePct += pct;
      if (!group.at || group.at > at) group.at = at;
    }
  }
  for (const group of Object.values(groups))
    group.changePct = group.count ? Number((group.changePct / group.count).toFixed(6)) : null;
  return groups;
}
