import {test} from 'node:test';
import assert from 'node:assert/strict';
import {settle,forwardStats} from '../backend/live/forward.mjs';
import universe from '../research/universe.json' with {type:'json'};

const sessions=universe.dates.slice(-253);
const asOf=sessions.at(-1);
const doc={sessions,asOf};
const openAt=d=>d+'T14:30:00Z';
const version={model:'fixture',weightsSha256:'b'.repeat(64)};
const days={short:15,medium:63,long:252};
// Deterministic boundary fixtures only. No data is used by the application.
const symbols=['A','B','C','D','E','F'];
const histories=Object.fromEntries([...symbols,'SPY'].map((s,i)=>[s,sessions.map(date=>({
  date,open:100,close:date===asOf&&s!=='SPY'?100+i:100
}))]));
const readClose=async signal=>{
  const [key,h]=Object.entries(days).find(([,days])=>sessions.at(-1-days)===signal);
  const rows=Object.fromEntries(symbols.map((s,i)=>[s,[{prediction:i,trainedThrough:'2024-12-31',asOf:signal}]]));
  return {asOf:signal,revision:1,version,closeAt:signal+'T21:00:00Z',publishedAt:signal+'T22:00:00Z',
    horizons:{[key]:{asOf:signal,days:h,rows}}};
};
const options={doc,histories,openAt,readClose,readState:async()=>null};
test('First-publication outcomes mature at 15/63/252 sessions and use next open, never signal close',async()=>{
  const h=structuredClone(histories);
  h.B.at(-15).open=50;
  h.A.at(-16).close=999;
  h.F.splice(-17,1);
  const {state,report,outcomes}=await settle({...options,histories:h});
  const {short,medium,long}=outcomes.periods;
  assert.equal(short.signal,sessions.at(-16));
  assert.equal(short.points[0].actual,0);
  assert.equal(short.points[1].actual,102);
  assert.equal(short.n,6);
  assert.equal(medium.n,5);
  assert.equal(long.missing,1);
  assert.equal(long.signal,sessions[0]);
  assert.equal(medium.ic,1);
  assert.equal(medium.mae,0);
  assert.equal(report.periods.long.drift,'pending');
  assert.equal(report.periods.long.hitRate,100);
  assert.doesNotMatch(JSON.stringify(report),/ticker|points|actual|histories/);
  const again=await settle({...options,readState:async()=>state,readClose:async()=>assert.fail()});
  assert.deepEqual(again.state,state);
  assert.equal(again.outcomes,null);
});
test('Missing, late, revised or invalid predictions are never reconstructed or scored as zero',async()=>{
  for(const patch of [null,{revision:2},{publishedAt:openAt(asOf)},{publishedAt:'2000-01-01T00:00:00Z'}]){
    const {report}=await settle({...options,readClose:async d=>patch&&({...await readClose(d),...patch})});
    const s=report.periods.short;
    assert.equal(s.n,0);
    assert.equal(s.mae,null);
    assert.equal(s.ic,null);
    assert.equal(patch?s.late:s.unavailable,1);
  }
  await assert.rejects(settle({...options,doc:{...doc,sessions:sessions.slice(1)}}),/window/);
  await assert.rejects(settle({...options,readState:async()=>({schema:1,asOf:'2031-01-01',periods:{}})}),/state/);
  await assert.rejects(settle({...options,readClose:async d=>{
    const file=await readClose(d);
    file.horizons.short.rows.A[0].trainedThrough=d;
    return file;
  }}),/prediction/);
});
test('Drift compares adjacent 20-day windows, segregates versions and never triggers a refit',()=>{
  const item={...version,status:'settled',n:500,missing:1,mae:1,baselineMae:2,hitRate:50,ic:.05};
  const samples=Array.from({length:40},(_,i)=>({...item,mae:i<20?1:3}));
  const report=forwardStats(samples);
  assert.equal(report.sessions,40);
  assert.equal(report.n,20000);
  assert.equal(report.recent.mae,3);
  assert.equal(report.previous.mae,1);
  assert.equal(report.drift,'watch');
  assert.equal(forwardStats(samples.slice(0,20)).drift,'stable');
  const next=forwardStats([...samples,{...item,weightsSha256:'f'.repeat(64)}]);
  assert.equal(next.sessions,1);
  assert.equal(next.drift,'pending');
});
