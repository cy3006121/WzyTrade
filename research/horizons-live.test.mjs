import test from 'node:test';
import assert from 'node:assert/strict';
import {existsSync,readFileSync} from 'node:fs';
import {gunzipSync} from 'node:zlib';
import {build} from 'esbuild';
import scope from './universe.json' with {type:'json'};
import fitted from './horizons/models.json' with {type:'json'};
import {predict,predictLive} from './horizons/model.mjs';
import {inferBatch,inferClose,mergeBatches,symbols} from './horizons/live.mjs';

// Unit fixtures only. The optional parity test below uses the real, ignored archive.
const dates=scope.dates.slice(-253);
function series(calendar,offset) {
  return calendar.map((date,i)=>{
    const p=25+offset+Math.sin(i+offset);
    return {date,open:p,high:p+1,low:p-1,close:p+.25,volume:5000000+i};
  });
}
const SPY=series(dates,1), NOK=series(dates,2), CRWV=series(dates,3);

test('Daily forecasts are suppressed separately for each incomplete observation window',()=>{
  for (const [gap,expected] of [[-1,[0,0,0]],[-100,[0,0,0]],[-101,[1,0,0]],[-151,[1,1,0]],[null,[1,1,1]]]) {
    const history=gap ? NOK.toSpliced(gap,1) : NOK;
    const result=inferClose({dates,histories:{SPY,NOK:history}});
    assert.equal(result.asOf,dates.at(-1));
    assert.deepEqual(result.sessions,dates);
    assert.deepEqual(Object.values(result.horizons).map(s=>s.count),expected);
    assert.equal(result.trends,null);
    for (const {rows} of Object.values(result.horizons)) if (rows.NOK) {
      assert.equal(rows.NOK.length,1);
      const [r]=rows.NOK;
      assert.equal(r.asOf,dates.at(-1));
      assert.ok(r.trainedThrough<r.asOf);
      assert.equal(r.contributions.length,10);
      assert.ok(!['open','high','low','close','volume','bars'].some(key=>key in r));
    }
  }
});

test('Live inference rejects incomplete benchmarks, invalid calendars and unaligned or future inputs',()=>{
  for (const calendar of [dates.slice(1),dates.with(1,dates[0]),dates.with(-1,'2026-12-19'),dates.with(2,'bad')])
    assert.throws(()=>inferClose({dates:calendar,histories:{SPY,NOK}}));
  for (const histories of [
    {NOK}, {SPY:SPY.slice(1),NOK}, {SPY,UNKNOWN:NOK},
    {SPY,NOK:[...NOK,{...NOK.at(-1),date:'2026-12-21'}]},
    {SPY,NOK:NOK.with(-1,NOK.at(-2))}, {SPY,NOK:NOK.with(4,{...NOK[4],volume:0})},
  ]) assert.throws(()=>inferClose({dates,histories}));
});

test('Combining separate reads preserves forecasts and checks benchmark, calendars and membership',()=>{
  const left=inferBatch({dates,histories:{SPY,NOK}});
  const right=inferBatch({dates,histories:{SPY,CRWV}});
  assert.deepEqual(mergeBatches([left,right]),inferClose({dates,histories:{SPY,NOK,CRWV}}));
  assert.throws(()=>mergeBatches([left,left]),/Duplicate/);
  assert.throws(()=>mergeBatches([left,{...right,dates:dates.with(-1,'2026-12-21')}]),/Mismatched/);
  assert.throws(()=>mergeBatches([left,inferBatch({dates,histories:{SPY:NOK,CRWV}})]),/Mismatched/);
});

test('Only live inference can carry the final frozen model past its signal year',()=>{
  const sessions=[...dates.slice(9),'2026-12-21','2026-12-22','2026-12-23','2026-12-24',
    '2026-12-28','2026-12-29','2026-12-30','2026-12-31','2027-01-04'];
  const result=inferClose({dates:sessions,histories:{SPY:series(sessions,1),NOK:series(sessions,2)}});
  for (const [key,models] of Object.entries(fitted.weights)) {
    const m=models['2026'],d=sessions.at(-1);
    assert.throws(()=>predict(m,m.mean,d),/Unsafe/);
    assert.throws(()=>predictLive(models['2025'],m.mean,d),/Unsafe/);
    assert.throws(()=>predictLive(m,m.mean,m.trainedThrough),/Unsafe/);
    const [row]=result.horizons[key].rows.NOK;
    assert.equal(row.asOf,d);
    assert.equal(row.trainedThrough,m.trainedThrough);
    assert.equal(row.prediction,inferClose({dates,histories:{SPY,NOK}}).horizons[key].rows.NOK[0].prediction);
  }
});

test('Neutral bundle reproduces all final H1 forecasts and sector indices using real archive bars',{
  skip:!existsSync('research-data/manifest.json') && 'Private OHLCV archive unavailable',
},async()=>{
  const {outputFiles}=await build({entryPoints:['research/horizons/live.mjs'],write:false,
    format:'esm',platform:'neutral',target:'es2022',bundle:true,charset:'utf8',minify:true});
  const runtime=await import('data:text/javascript;base64,'+Buffer.from(outputFiles[0].contents).toString('base64'));
  const json=file=>JSON.parse(readFileSync(file,'utf8'));
  const histories={};
  for (const ticker of ['SPY',...symbols]) {
    histories[ticker]=json('research-data/daily/'+ticker+'.json').filter(row=>row.date>=dates[0]);
  }
  const {horizons,trends}=runtime.inferClose({dates,histories});
  const frozen=JSON.parse(gunzipSync(Buffer.from(json('lib/horizon-snapshot.json').payload,'base64')));
  for (const [period,{rows,count}] of Object.entries(horizons)) {
    assert.equal(count,frozen[period].count);
    assert.equal(Object.keys(rows).length,count);
    for (const [ticker,forecasts] of Object.entries(rows)) {
      const {close,...expected}=frozen[period].rows[ticker][0];
      assert.deepEqual(forecasts,[expected]);
    }
  }
  assert.deepEqual(trends,json('lib/market-trends.json'));
});
