import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { build } from 'esbuild';
const result=await build({stdin:{contents:"export * from './lib/showcase';export {project,position} from './lib/desk-ux';export {latestDate} from './lib/market'",resolveDir:process.cwd()},bundle:true,write:false,platform:'node',format:'esm'});
const {deskFrom,project,position,displayed,latestDate,parseJournal}=await import('data:text/javascript;base64,'+Buffer.from(result.outputFiles[0].contents).toString('base64'));
const desk=deskFrom();
test('Private state and invalid input cannot overwrite the example portfolio or journal',()=>{
  const id=desk.open[0].id;
  const journal={pick_id:id,actual_buy_price:100,shares:6,discipline_tags:[],review_notes:'fixture'};
  const restored=deskFrom(JSON.stringify({watchlist:[id,id,'private'],journals:[journal,{...journal,pick_id:'unknown'}],stats:null,research:[],open:[]}));
  assert.deepEqual(restored.watchlist,[id]);
  assert.deepEqual(restored.journals,[journal]);
  assert.deepEqual(restored.stats,desk.stats);
  assert.deepEqual(restored.research,desk.research);
  assert.deepEqual(deskFrom('bad json').watchlist,[]);
  assert.throws(()=>parseJournal({...journal,actual_exit_price:0}),/INVALID_JOURNAL/);
});
test('Individual lookup is wider than the walk-forward universe',()=>{
  assert.equal(Object.keys(displayed).length,66);
  for(const t of ['NOK','CRWV'])assert.equal(displayed[t].session,latestDate);
  assert.equal(desk.screens.length,10);
  for(const f of desk.screens){
    assert.equal(new Set(f.rows.map(r=>r.ticker)).size,64);
    for(const r of f.rows){
      assert.equal(r.eligible,r.momentum>0&&r.ridge>0);
      assert.ok(Math.abs((r.ridgePct+r.momentumPct)/2-r.blendPct)<1e-6);
      assert.equal(r.day,f.day);
    }
  }
});
test('Short-term lifecycle and picks use only simulated inputs',()=>{
  assert.ok(desk.featured.length>0);
  const all=[...desk.open,...desk.closed];
  assert.equal(new Set(all.map(p=>p.id)).size,all.length);
  assert.ok(all.every(p=>p.wait_sessions<=3&&p.held_sessions<=15&&p.id===p.recommendation_date+'-'+p.ticker));
  assert.ok(desk.closed.every(p=>p.end_date&&p.end_date<=latestDate));
  assert.ok(desk.open.every(p=>!p.end_date));
  assert.ok(desk.pickEvents.every(e=>all.some(p=>p.id===e.pick_id)&&e.session_date<=latestDate));
});
test('Changing example capital cannot mutate the baseline snapshots or statistics',()=>{
 const before=JSON.stringify(desk);
 for(const s of desk.research){
   const a=project(s,100000),b=project(s,25000);
   for(const k of ['equity','free','reserved','pnl','risk'])assert.ok(Math.abs(a[k]/4-b[k])<1e-8);
 }
 assert.equal(position('100000','0.5','100','99',true).qty,150);
 assert.equal(position('100000','0','100','99',true).qty,0);
 assert.equal(JSON.stringify(desk),before);
});
test('Experiment failure stays visible, with no automatic promotion',()=>{
 const e=JSON.parse(readFileSync('lib/evaluation.json')).stockBlend;
 assert.equal(e.gate.passed,false);
 assert.equal(e.gate.promote,false);
 assert.deepEqual(e.gate.costs.map(x=>[x.bps,x.wonYears]),[[10,0],[20,1]]);
 assert.equal(e.curve2026.length,243);
});
test('Every demo row reports the exact year-deletion directions and applies the original full-model veto',()=>{
  let count=0;
  for(const day of desk.screens)for(const r of day.rows){
    assert.equal(r.directions.length,6);
    assert.equal(r.votes,r.directions.filter(Boolean).length);
    assert.equal(r.consistent,r.ridge>0&&r.votes===6);
    count++;
  }
  assert.equal(count,640);
});
test('Visitors can compare an excluded and a retained ISRG scenario on two fixed dates',()=>{
  const find=day=>desk.screens.find(s=>s.day===day).rows.find(r=>r.ticker==='ISRG');
  assert.deepEqual(find('2026-11-23').directions,[true,true,false,true,true,true]);
  assert.equal(find('2026-11-19').consistent,true);
});
test('Stability experiment leaves the two benchmarks intact at either fee and cannot promote itself',()=>{
  const earlier=JSON.parse(readFileSync('lib/evaluation.json')).stockBlend;
  const run=JSON.parse(readFileSync('lib/study.json'));
  assert.equal(run.inputSHA256,earlier.audit.trainingFileSHA256);
  assert.equal(run.gate.promote,false);
  for(const fee of [10,20])for(const k of ['ridge','momentum']){
    for(let i=0;i<3;i++)assert.deepEqual(run.folds[i].byFee[fee][k],earlier.folds[i].byFee[fee][k]);
    assert.deepEqual(run.replay2026.byFee[fee][k],earlier.observed2026.byFee[fee][k]);
  }
});
