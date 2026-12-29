// Deterministic boundary fixtures. No network, no deployment and no trading data.
import test from 'node:test';
import assert from 'node:assert/strict';
import acceptance from '../scripts/acceptance.cjs';
import {shortlist,cohorts,measure,prices,sourceSeries,summary} from '../scripts/plan-report.mjs';

const api=await acceptance.contracts();
const asOf='2027-01-21',sessions=[asOf];
while(sessions.length<253)sessions.unshift(api.preceding(sessions[0]));
const signal=sessions.at(-16),entry=sessions.at(-15);
const stamp=d=>new Date(api.sessionTimes(d).close+47*60_000).toISOString();
const reference=d=>({asOf:d,publishedAt:stamp(d),revision:1,path:'history/'+d+'/r1.json'});
const now=Date.parse(stamp(asOf))+60_000;
const market={...reference(asOf),closeAt:new Date(api.sessionTimes(asOf).close).toISOString(),
  sessions,splitVerified:['AAPL'],splits:{},version:{weightsSha256:'test',model:'H1'}};
const levels={stop:80,buyLow:95,buyHigh:100,tp1:110,tp2:120};
const first={...reference(signal),source:'Yahoo Finance',version:market.version,
  horizons:{short:{rows:{AAPL:[{prediction:.1,plan:levels}]}}}};
const manifest={schema:1,entries:[reference(signal),reference(asOf)]};
const terms={...api,parseClose:x=>x};
const check=(docs=manifest,read=async()=>first)=>cohorts(terms,market,docs,read,now);

test('first public plan only, no late, revised, cross-version or reconstructed orders',async()=>{
  assert.equal(signal,'2026-12-29');
  const batch=await check();
  assert.deepEqual(batch.map(r=>r.status),['due','pending','pending']);
  assert.deepEqual(batch[0].plans,[{ticker:'AAPL',levels}]);
  const missing={schema:1,entries:[reference(api.preceding(signal)),reference(asOf)]};
  const none=await check(missing,async()=>assert.fail('must not backfill'));
  assert.equal(none[0].status,'unavailable');
  const late=structuredClone(manifest);
  late.entries[0].publishedAt=new Date(api.sessionTimes(entry).open).toISOString();
  assert.equal((await check(late,async()=>assert.fail('late')))[0].status,'late');
  const duplicate=structuredClone(manifest);
  duplicate.entries.splice(1,0,{...reference(signal),revision:2,path:'history/'+signal+'/r2.json'});
  await check(duplicate,async url=>{assert.ok(url.endsWith('/r1.json'));return first});
  for(const bad of [{revision:2},{publishedAt:stamp(entry)},{version:{model:'other'}},{asOf:entry}]){
    await assert.rejects(()=>check(manifest,async()=>({...first,...bad})),/original/);
  }
  await assert.rejects(()=>check({schema:1,entries:[reference(signal)]}),/manifest/);
  const pending=await check({schema:1,entries:[reference(asOf)]});
  assert.equal((await prices(market,pending,async()=>assert.fail('unnecessary download'))).size,0);
  assert.doesNotMatch(summary(pending),/NaN|undefined|0.00%/);
});

test('P1 ranks just the first positive scores without using fills or future completeness',()=>{
  const rows={};
  for(const name of 'KJIHGFEDCBA')rows[name]=[{prediction:name==='A'?3:2,plan:name==='A'?null:levels}];
  rows.Z=[{prediction:0,plan:levels}];
  rows.N=[{prediction:-1,plan:levels}];
  const chosen=shortlist(rows);
  assert.equal(chosen.map(r=>r.ticker).join(''),'ABCDEFGHIJ');
  assert.equal(chosen[0].levels,null);
  assert.deepEqual(shortlist({N:rows.N,Z:rows.Z}),[]);
});

const candles=(scale=1)=>sessions.map(date=>({date,open:100/scale,high:102/scale,low:96/scale,
  close:100/scale,volume:100}));
const data=(ratio=1)=>new Map([['SPY',{bars:candles(),events:[]}],
  ['AAPL',{bars:candles(ratio),events:ratio===1?[]:[{date:entry,ratio}]}]]);
test('P1 charges both sides, applies splits once, counts idle cash and blocks missing outcomes',async()=>{
  const [r]=await check();
  const result=measure(r,sessions,data());
  assert.deepEqual(result,measure(r,sessions,data(2)));
  assert.deepEqual(result,measure(r,sessions,data(.5)));
  assert.equal(result.status,'settled');
  assert.equal(result.filled,1);
  assert.equal(result.timeExit,1);
  assert.equal(result.fillPct,100);
  assert.equal(result.netPct,-.01998);
  assert.equal(result.spyPct,-.1998);
  assert.equal(result.maxDrawdownPct,.01998);
  const parts=measure({...r,plans:[{ticker:'NOK',levels:null}]},sessions,data());
  assert.equal(parts.netPct,0);
  assert.equal(parts.canceled,1);
  assert.equal(parts.winPct,null);
  assert.throws(()=>measure(r,sessions.slice(0,-1),data()),/session/);
  const hole=data();
  hole.get('AAPL').bars[247]=null;
  const wrong=data(2);
  wrong.get('AAPL').events=[];
  for(const unavailable of [hole,wrong,new Map()]){
    const no=measure(r,sessions,unavailable);
    assert.equal(no.status,'incomplete');
    assert.equal(no.netPct,undefined);
    assert.doesNotMatch(summary([no]),/AAPL|buyHigh|0.00%/);
  }
  const stop=data();
  Object.assign(stop.get('AAPL').bars[238],{low:70,high:125});
  const stopped=measure(r,sessions,stop);
  assert.equal(stopped.stop,1);
  assert.equal(stopped.tp1,0);
  assert.ok(stopped.netPct< -2);
  assert.doesNotMatch(summary([stopped]),/AAPL|buyHigh|undefined|NaN/);
});

function sample(){
  const stamps=sessions.map(d=>api.sessionTimes(d).open/1000);
  const quote=Object.fromEntries(['open','high','low','close','volume'].map(k=>[k,candles().map(c=>c[k])]));
  const item={meta:{symbol:'AAPL',currency:'USD',instrumentType:'EQUITY',exchangeName:'NMS',
    exchangeTimezoneName:'America/New_York',dataGranularity:'1d',regularMarketTime:Date.parse(market.closeAt)/1000},
    timestamp:stamps,indicators:{quote:[quote]}};
  return {chart:{result:[item]}};
}
test('the provider and the publisher must agree on identity, timing and split timeline',()=>{
  const payload=sample();
  assert.equal(sourceSeries('AAPL',payload,market,now).bars.length,253);
  assert.equal(sourceSeries('MSFT',payload,market,now),null);
  assert.equal(sourceSeries('AAPL',payload,{...market,splitVerified:[]},now),null);
  const item=payload.chart.result[0];
  item.events={splits:{e:{date:api.sessionTimes(entry).open/1000,numerator:2,denominator:1}}};
  assert.equal(sourceSeries('AAPL',payload,market,now),null);
  const match={...market,splits:{AAPL:[{date:entry,ratio:2}]}};
  assert.deepEqual(sourceSeries('AAPL',payload,match,now).events,match.splits.AAPL);
  item.meta.regularMarketTime-=300;
  assert.equal(sourceSeries('AAPL',payload,match,now),null);
});

test('no retries on quota refusal, no premature requests, no arbitrary symbols',async()=>{
  const rows=await check(),clock=()=>now;
  for(const status of [401,403,429]){
    let n=0;
    const refused=async(url,options)=>{
      n++;
      assert.equal(url.origin,'https://query1.finance.yahoo.com');
      assert.equal(url.pathname,'/v8/finance/chart/SPY');
      assert.equal(options.redirect,'error');
      assert.equal(url.searchParams.get('events'),'splits');
      return {ok:false,status};
    };
    assert.equal((await prices(market,rows,refused,async()=>{},clock)).size,0);
    assert.equal(n,1);
  }
  const disallow=async()=>assert.fail('network');
  await assert.rejects(()=>prices(market,rows,disallow,null,()=>now-5*60_000),/scope/);
  rows[0].plans[0].ticker='../bad';
  await assert.rejects(()=>prices(market,rows,disallow,null,clock),/scope/);
});
