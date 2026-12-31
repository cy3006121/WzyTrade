// Isolated contract fixtures. Nothing in this suite contacts the cloud or
// enters a performance report. Actual study metrics use research-data only.
import test from 'node:test';
import assert from 'node:assert/strict';
import {inferClose,symbols} from '../research/horizons/live.mjs';
import {specs} from '../research/horizons/model.mjs';
import {modelVersion} from '../backend/live/publish.mjs';
import {aligned,initialState,keys,settleDay,quarterly} from '../backend/live/paired.mjs';
import {lifecycle,downgrade} from '../backend/live/lifecycle.mjs';
import {digestWindows,publishReport} from '../backend/live/reports.mjs';
import {decide,extendPath} from '../research/lifecycle/decision.mjs';
import study from '../research/lifecycle/study.json' with {type:'json'};
import acceptance from '../scripts/acceptance.cjs';

const api=await acceptance.contracts();
const start='2027-01-04',dates=[start];
for(let i=0;i<252;i++)dates.unshift(api.preceding(dates[0]));
for(let i=1;dates.length<506;i++){
  const d=new Date(Date.parse(start)+86400000*i).toISOString().slice(0,10);
  if(api.sessionTimes(d))dates.push(d);
}
const rows=dates.map(d=>{const s=api.sessionTimes(d);return {session_date:d,opens_at:new Date(s.open).toISOString(),
  closes_at:new Date(s.close).toISOString()}});
const blank=()=>({periods:Object.fromEntries(keys.map(p=>[p,{}]))});
function memory(){
  const data=new Map();
  return {data,read:async path=>structuredClone(data.get(path)??null),
    async write(path,doc,{once=false}={}){
      if(once&&data.has(path))throw Error('Not immutable');
      const s=JSON.stringify(doc);
      if(Buffer.byteLength(s)>=2000000)throw Error('Bucket limit');
      data.set(path,JSON.parse(s));
    }};
}
function history(t){
  return Object.fromEntries(['SPY',...symbols].map((s,j)=>[s,dates.slice(t-252,t+1).map((date,i)=>{
    const c=40+j/100+Math.sin((i+t-252+j)/8)*1.5;
    return {date,open:c,high:c+1,low:c-1,close:c,volume:1e6+j};
  })]));
}
function publication(t,histories){
  const sessions=dates.slice(t-252,t+1);
  const closeAt=rows[t].closes_at;
  return {...inferClose({dates:sessions,histories}),source:'Yahoo Finance',splitVerified:symbols,
    splits:{},issues:{},revision:1,closeAt,publishedAt:new Date(Date.parse(closeAt)+3600000).toISOString()};
}
test('Three separate durations seal signals, recover outbox, settle only when mature, and retrain with a gap',async()=>{
  const vault=memory(),store=memory(),histories=history(252);
  const doc=publication(252,histories);
  doc.version=await modelVersion(doc.sessions,histories,{});
  const clock=()=>Date.parse(doc.publishedAt)+5000;
  const args={doc,entries:[],histories,forward:{asOf:start,...blank()},rows,store,vault,clock};
  const system=await lifecycle(args);
  assert.deepEqual(system.active,{});
  assert.equal(system.asOf,start);
  assert.equal(system.windows.week.final,false);
  assert.deepEqual(await lifecycle(args),system);
  assert.deepEqual(await store.read('performance.json'),system);
  assert.doesNotMatch(JSON.stringify(system),/"rows"|"ticker"|"prices"|"volume"|"shares"|"beta"/);
  const issue=await vault.read('models/HS4-20261231/signals/'+start+'.json');
  assert.ok(issue.sample);
  assert.equal(issue.periods.short.rows.length,doc.horizons.short.count);
  assert.equal(issue.periods.short.rows[0][6].length,27);
  const state=await vault.read('models/HS4-20261231/state.json');
  const revised=downgrade({...system,active:{short:{test:true}}},{...doc,revision:2});
  assert.deepEqual(revised.active,{});
  for(const p of keys){
    const h=specs[p].days,stream=state.streams[p],end=252+h,observed=history(end);
    const current=publication(end,observed),data=aligned(current,observed);
    const run=(x=issue)=>settleDay(stream,p,data,current,x,doc,rows[253].opens_at);
    assert.throws(()=>run({...issue,issuedAt:rows[253].opens_at}),/Unverifiable/);
    assert.throws(()=>run({...issue,input:'wrong'}));
    const record=run();
    assert.ok(record.n>=556);
    assert.ok(stream.queue.length===1&&stream.paths.swing.standard.base.rounds===1);
    assert.equal(stream.paths.equity.slippage.candidate.rounds,1);
    assert.throws(()=>run(),/Unverifiable/);
    const n=stream.stats.n;
    const through=stream.stats.labelEnd;
    const cal=(count)=>Array.from({length:253},(_,i)=>new Date(Date.parse(current.asOf)+86400000*(i-252+count)).toISOString().slice(0,10));
    stream.fit=null;
    quarterly(stream,cal(5));
    assert.equal(stream.stats.labelEnd,through);
    stream.fit=null;
    quarterly(stream,cal(6));
    assert.equal(stream.stats.n,n+record.n);
    assert.equal(stream.queue.length,0);
    assert.equal(stream.stats.labelEnd,current.asOf);
  }
});
test('Period end reports preserve a zero and distinguish missing plans, holidays and immutable receipts',async()=>{
  const store=memory();
  const f=blank();f.asOf='2026-12-31';
  f.periods.short.latest={status:'settled',exit:f.asOf,n:1,mae:0,baselineMae:1,hitRate:0,ic:null,missing:1};
  const {windows}=digestWindows([],{asOf:f.asOf},f,{short:{status:'settled',net:0,spy:-1,planned:2,filled:0}},start);
  assert.equal(windows.month.periods.short.mae,0);
  assert.equal(windows.week.periods.long.meanPlanNet,null);
  assert.equal(windows.week.periods.short.meanPlanNet,0);
  assert.ok(windows.month.final&&windows.week.final);
  const body={windows,asOf:f.asOf,decisions:{}};
  await publishReport(store,body);
  await publishReport(store,body);
  assert.equal(store.data.size,3);
  await assert.rejects(publishReport(store,{...body,asOf:'2026-12-30'}));
});
test('Gate cannot use positive PnL alone, requires both stages, continuity, readiness and cost stress',()=>{
  // Contract-only evidence to cover the promote and rollback branches.
  const proof={identity:true,fresh:true,acceptance:true,continuity:true,ready:true};
  const task='equity',period='short';
  const metrics={baseIC:.02,candidateIC:.09,treeIC:.02,treeMAE:3,treeHit:50,zeroMAE:4,baseMAE:3,candidateMAE:2,hit:55};
  const samples=Array.from({length:25},(_,i)=>({signal:'2027-01-'+String(i+1).padStart(2,'0'),n:590,missing:0,equity:metrics}));
  const base={rounds:8,from:'2025-01-01',to:'2025-06-30',netPct:10,maxDrawdownPct:5,sharpe:1,status:'complete'};
  const mockPaths=()=>Object.fromEntries(['standard','double','slippage'].map(k=>[k,{base:{...base},candidate:{...base,netPct:15,sharpe:2}}]));
  const history={historicalPass:true,vetoes:[],all:{...metrics,icChange:{simultaneousLower:.01},maeReduction:{ci95:[.2,.5]}},
    years:{2025:{n:120,...metrics}},portfolios:mockPaths()};
  const stream={samples,paths:{equity:mockPaths()}};
  const mock={contract:study.contract,periods:{short:{records:{equity:history}}}};
  const next=(o={})=>decide({study:mock,task,period,stream,proof,...o});
  assert.equal(next().action,'PROMOTE');
  assert.equal(next({study}).action,'KEEP_BASELINE');
  for(const k of Object.keys(proof))assert.equal(next({previous:true,proof:{...proof,[k]:false}}).action,'ROLLBACK');
  stream.paths.equity.slippage.candidate.netPct=-1;
  assert.equal(next().active,false);
  assert.throws(()=>extendPath({to:'2026-01-01'},{initial:1,status:'complete',rounds:[{entry:start,signal:start}],daily:[{}]}));
});
