import test from 'node:test';
import assert from 'node:assert/strict';
import {build} from 'esbuild';
import {readFileSync} from 'node:fs';
import {features,marketFeatures} from '../scripts/engine/features.mjs';
import {universe} from '../scripts/engine/universe.mjs';
const source=await build({stdin:{contents:"export * from './lib/market';export * from './lib/wzy-screen'",resolveDir:process.cwd()},platform:'node',format:'esm',bundle:true,write:false});
const {runScreen,tickers,histories,spyBars,latestDate}=await import('data:text/javascript;base64,'+Buffer.from(source.outputFiles[0].contents).toString('base64'));
const {dates,symbols}=JSON.parse(readFileSync('lib/watch-scope.json'));
const header='date,ticker,open,high,low,close,volume';
test('617 watch symbols, 66 examples and 64 historical constituents stay distinct',()=>{
  assert.equal(symbols.length,617);
  assert.equal(new Set(symbols).size,617);
  assert.equal(dates.length,1751);
  assert.deepEqual([...new Set(dates)].sort(),dates);
  assert.equal(tickers.length,66);
  assert.ok(tickers.every(t=>symbols.includes(t)));
  const study=new Set(universe.map(t=>t[0]));
  assert.equal(study.size,64);
  assert.deepEqual(tickers.filter(t=>!study.has(t)).sort(),['CRWV','NOK']);
  assert.ok(!symbols.includes('SPY'));
});
test('All simulated initial screens match price, amount, momentum and ATR criteria of original model',()=>{
 const text=[header,...tickers.flatMap(t=>histories[t].slice(-100).map(b=>[b.date,t,b.open,b.high,b.low,b.close,b.volume].join(',')))].join('\n');
 const result=runScreen(text,symbols,dates);
 assert.equal(result.day,latestDate);
 assert.equal(result.rows.length,66);
 const m=marketFeatures(spyBars.slice(-100));
 for(const r of result.rows){
    const ref=features(histories[r.ticker].slice(-100),m);
    assert.equal(!r.reason,!!ref);
    if(ref){
      assert.ok(Math.abs(r.atrPct-100*ref.x[14])<1e-10);
      assert.ok(Math.abs(r.momentum-100*ref.x[9])<1e-10);
    }
 }
});
test('Full-size import of 61,700 fixture bars analyses every symbol including NOK, ASML and CRWV',()=>{
 const fixture=[header,...symbols.flatMap(t=>dates.slice(-100).map(d=>[d,t,80,81,79,80,1000000].join(',')))].join('\n');
 const result=runScreen(fixture,symbols,dates);
 assert.equal(result.rows.length,617);
 assert.equal(result.incomplete+result.ignored,0);
 assert.equal(result.day,dates.at(-1));
 assert.ok(result.rows.every(r=>!r.reason&&r.momentum===0));
});
