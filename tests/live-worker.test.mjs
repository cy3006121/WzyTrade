import {test} from 'node:test';
import assert from 'node:assert/strict';
import {closedBars,buildClose,buildMarket} from '../backend/live/publish.mjs';
import {parseStagedQuotes} from '../scripts/quotes.mjs';
import listings from '../lib/listings.json' with {type:'json'};

// Isolated malformed-response tests. None of these fixtures enter a build.
const day='2026-12-24';
const close=Date.parse(day+'T18:00:00Z');
const now=close+45*60000;
const meta={symbol:'NOK',currency:'USD',exchangeName:'NYQ',exchangeTimezoneName:'America/New_York',
  instrumentType:'EQUITY',dataGranularity:'1d',regularMarketTime:close/1000};
const session={session_date:day,opens_at:day+'T14:30:00Z',closes_at:new Date(close).toISOString()};
function payload(changes={}) {
  const quote={open:[20],high:[22],low:[19],close:[21],volume:[5000]};
  return {chart:{result:[{meta:{...meta,...changes},timestamp:[Date.parse(session.opens_at)/1000],indicators:{quote:[quote]}}]}};
}
test('Closed bar identity, session, last trade clock and OHLC consistency',()=>{
  const parse=data=>closedBars('NOK',data,new Set([day]),close,now);
  assert.equal(parse(payload())[0].date,day);
  for(const changes of [{symbol:'CRWV'},{currency:'TWD'},{instrumentType:'ETF'},{exchangeName:'NMS'},
    {regularMarketTime:now/1000+1},{regularMarketTime:close/1000-3600},{dataGranularity:'5m'}])
    assert.equal(parse(payload(changes)),null);
  const data=payload();
  data.chart.result[0].indicators.quote[0].high[0]=10;
  assert.deepEqual(parse(data),[]);
});
test('No inference or data access before release, no publication for a partial panel',async()=>{
  const calendar=Array(253).fill(session);
  let reads=0;
  const read=async()=>{reads++;return []};
  await assert.rejects(buildClose(calendar,read,now-1),/Not a closed window/);
  assert.equal(reads,0);
  await assert.rejects(buildClose(calendar,read,now),/Insufficient history/);
  assert.equal(reads,31);
});
test('Staged quote input rejects duplicates and mixed dates and exports aggregates only',()=>{
  const rows=listings.map(({ticker,exchange})=>{
    const symbol=ticker.replace('.','-');
    const exchangeName={NYSE:'NYQ',NASDAQ:'NMS',AMEX:'ASE',BATS:'BTS'}[exchange];
    return {symbol,meta:{...meta,symbol,exchangeName,dataGranularity:'5m',range:'1d',regularMarketPrice:42,previousClose:40}};
  });
  const first=rows[0];
  assert.deepEqual(parseStagedQuotes([first.symbol],[first,first],day,now),{});
  assert.deepEqual(parseStagedQuotes([first.symbol],[first],'2026-12-23',now),{});
  assert.throws(()=>buildMarket(session,rows.slice(0,555),now),/Insufficient/);
  const doc=buildMarket(session,rows,now);
  assert.equal(doc.groups.all.up,617);
  assert.equal(doc.groups.all.changePct,5);
  assert.doesNotMatch(JSON.stringify(doc),/previousClose|regularMarketPrice|NOK|CRWV|ticker|payload/);
  rows.find(row=>row.symbol==='NOK').meta.exchangeName='NMS';
  assert.deepEqual(buildMarket(session,rows,now).quality.missing,['NOK']);
});
