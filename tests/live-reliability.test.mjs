import test from 'node:test';
import assert from 'node:assert/strict';
import {existsSync,readFileSync} from 'node:fs';
import {prepareClose,calendarStatus,closedBars,buildMarket,modelVersion} from '../backend/live/publish.mjs';
import {normalizeDaily} from '../research/horizons/download.mjs';
import {fields,firstSession,symbolFor} from '../research/horizons/bar-policy.mjs';
import {parseStagedQuotes} from '../scripts/quotes.mjs';
import scope from '../research/universe.json' with {type:'json'};
import listings from '../lib/listings.json' with {type:'json'};
import report from '../research/horizons/results.json' with {type:'json'};

// Parser and schedule fixtures. No production endpoints or uploads.
const dates=scope.dates.slice(-253);
const session=(d,close='21')=>({session_date:d,opens_at:d+'T14:30:00Z',closes_at:d+'T'+close+':00:00Z'});
const halfDay=session('2026-12-24','18');
const close=Date.parse(halfDay.closes_at), open=Date.parse(halfDay.opens_at);
const meta={currency:'USD',exchangeTimezoneName:'America/New_York',instrumentType:'EQUITY'};
const venues={NYSE:'NYQ',NASDAQ:'NMS',AMEX:'ASE',BATS:'BTS'};
const id=new Map(listings.map(({ticker,exchange})=>[ticker,venues[exchange]]));
id.set('SPY','PCX');
const quotes=at=>listings.map(({ticker})=>({symbol:symbolFor(ticker),meta:{...meta,exchangeName:id.get(ticker),
  symbol:symbolFor(ticker),dataGranularity:'5m',range:'1d',regularMarketPrice:101,previousClose:100,
  regularMarketTime:at/1000}}));

test('Half-day sessions keep exchange close, expected model date and holiday gap distinct',()=>{
  const input=[session('2026-12-23'),halfDay,session('2026-12-28')];
  const before=calendarStatus(input,close-1), after=calendarStatus(input,close);
  assert.equal(before.previous,'2026-12-23');
  assert.equal(after.previous,'2026-12-24');
  assert.equal(after.expected,'2026-12-23');
  assert.equal(calendarStatus(input,close+45*60000).expected,'2026-12-24');
  assert.equal(after.sessions.at(-1).day,'2026-12-28');
  assert.throws(()=>calendarStatus(input.slice(0,2),close),/Calendar unavailable/);
  assert.throws(()=>calendarStatus(input.toReversed(),close),/Calendar unavailable/);
  for(const [stamp,n] of [[open-1000,0],[open,1],[close+300000,1],[close+301000,0]]){
    const sample=quotes(stamp)[0];
    assert.equal(Object.keys(parseStagedQuotes([sample.symbol],[sample],halfDay,close+20*60000)).length,n);
  }
});

test('Trade age percentiles, coverage grades, repeat counts and sector rejection use one session',()=>{
  const now=close+19*60000, rows=quotes(close-300000);
  for(const [n,grade] of [[617,'full'],[611,'minor'],[610,'partial'],[587,'partial'],[586,'limited'],[556,'limited']])
    assert.equal(buildMarket(halfDay,rows.slice(0,n),now).quality.grade,grade);
  assert.throws(()=>buildMarket(halfDay,rows.slice(0,555),now),/Insufficient/);
  assert.throws(()=>buildMarket(halfDay,quotes(close-901000),now),/Stale/);
  for(const row of rows.slice(0,32))row.meta.regularMarketTime=(close-900000)/1000;
  rows[0].meta.regularMarketTime--;
  const first=buildMarket(halfDay,rows,now);
  const q=first.quality;
  assert.deepEqual([q.fresh,q.delayed,q.stale,q.p50Sec,q.p95Sec],[585,31,1,300,900]);
  assert.deepEqual(q.staleSymbols,[listings[0].ticker]);
  const second=buildMarket(halfDay,rows,now,first);
  assert.equal(buildMarket(halfDay,rows,now,second).quality.unchangedCycles,2);
  assert.equal(buildMarket(halfDay,rows,now,{...first,asOf:'2026-12-23'}).quality.unchangedCycles,0);
  const thin=rows.filter((_,i)=>listings[i].sector!=='能源');
  assert.throws(()=>buildMarket(halfDay,thin,now),/Empty sector/);
  const extra=rows[listings.findIndex(l=>l.sector==='能源')];
  assert.deepEqual(buildMarket(halfDay,[...thin,extra],now).quality.weakSectors,['XLE']);
});

function chart(ticker,bars){
  return {chart:{result:[{
    meta:{...meta,symbol:symbolFor(ticker),exchangeName:id.get(ticker),
      instrumentType:ticker==='SPY'?'ETF':'EQUITY',dataGranularity:'1d',
      regularMarketTime:Date.parse(session(bars.at(-1).date).closes_at)/1000},
    timestamp:bars.map(b=>Date.parse(session(b.date).opens_at)/1000),
    indicators:{quote:[Object.fromEntries(fields.map(k=>[k,bars.map(b=>b[k])]))]}
  }]}};
}
test('Daily analysis and research share ticker reuse rules and fail closed on untrusted splits',()=>{
  for(const ticker of ['P','ECHO']){
    const ix=dates.indexOf(firstSession(ticker));
    const subset=dates.slice(ix-1,ix+1);
    const sample=chart(ticker,subset.map(date=>({date,open:2,high:3,low:1,close:2,volume:10})));
    const end=Date.parse(session(subset[1]).closes_at);
    const read=()=>closedBars(ticker,sample,new Set(subset),end,end+3600000);
    assert.deepEqual(read(),normalizeDaily(ticker,sample).bars);
    assert.deepEqual(read().map(b=>b.date),[firstSession(ticker)]);
    const result=sample.chart.result[0];
    result.events={splits:{bad:{date:result.timestamp[1],numerator:1,denominator:0}}};
    assert.equal(read(),null);
    delete result.events;
    result.timestamp.reverse();
    assert.equal(read(),null);
  }
});
test('Source fingerprint is canonical and joins the exact frozen research model',async()=>{
  const a=await modelVersion(dates,{NOK:[],P:[]},{});
  assert.equal(a.weightsSha256,report.weightsSha256);
  assert.equal(a.trainedFrom,report.provenance.start);
  assert.deepEqual(a,await modelVersion(dates,{P:[],NOK:[]},{}));
  assert.notEqual(a.inputSha256,(await modelVersion(dates,{P:[],NOK:[]},{P:[{date:dates.at(-1),ratio:2}]})).inputSha256);
});

// Repackage the private research archive into parser input. Prices and volume
// come solely from the local real OHLCV archive. The API envelope, timestamps
// and deliberate mutations below are for tests only.
test('618 archived series reproduce H1 and isolate invalid HTTP-200 symbols',{
  skip:!existsSync('research-data/manifest.json')&&'Private archive unavailable'
},async t=>{
  const rows=['SPY',...scope.symbols].map(ticker=>{
    const history=JSON.parse(readFileSync('research-data/daily/'+ticker+'.json','utf8')).filter(b=>b.date>=dates[0]);
    return {ticker,payload:chart(ticker,history)};
  });
  const input=ticker=>rows.find(r=>r.ticker===ticker).payload.chart.result[0];
  const last=dates.at(-1), now=Date.parse(session(last).closes_at)+3600000;
  let repair;
  const run=()=>prepareClose(dates.map(d=>session(d)),async(day,offset)=>{
    assert.equal(day,last);
    return rows.slice(offset,offset+20);
  },now,async(day,retry)=>{assert.equal(day,last);repair=retry});
  const start=performance.now();
  const {doc}=await run();
  const elapsed=Math.round(performance.now()-start);
  const counts=d=>Object.values(d.horizons).map(h=>h.count);
  const json=JSON.stringify(doc);
  t.diagnostic('prepareClose '+elapsed+'ms, '+Buffer.byteLength(json)+' bytes, '+counts(doc)+' forecasts');
  assert.deepEqual(counts(doc),[616,613,612]);
  assert.deepEqual(doc.trends,JSON.parse(readFileSync('lib/market-trends.json','utf8')));
  assert.equal(doc.splitVerified.length,617);
  assert.equal(doc.issues.ECHO,'SHORT_HISTORY');
  assert.ok(!repair.ECHO);
  assert.doesNotMatch(json,/"(?:open|high|low|close|volume|payload|timestamp|indicators)":/);
  assert.ok(Buffer.byteLength(json)<2_000_000);
  input('NOK').indicators.quote[0].volume[251]=null;
  input('AAPL').meta.regularMarketTime-=3600;
  input('TSM').events={splits:{a:{date:input('TSM').timestamp.at(-1),numerator:2,denominator:1}}};
  input('NVDA').events={splits:{a:{date:input('NVDA').timestamp.at(-1),numerator:1,denominator:5}}};
  input('IBM').events={splits:{bad:{}}};
  const {doc:changed}=await run();
  assert.deepEqual(counts(changed),[613,610,609]);
  assert.equal(repair.NOK,'GAP');
  assert.equal(repair.AAPL,'STALE');
  assert.equal(repair.IBM,'SPLIT_UNKNOWN');
  assert.ok(!changed.splitVerified.includes('IBM'));
  assert.deepEqual(changed.splits,{TSM:[{date:last,ratio:2}],NVDA:[{date:last,ratio:.2}]});
  assert.notEqual(doc.version.inputSha256,changed.version.inputSha256);
});
