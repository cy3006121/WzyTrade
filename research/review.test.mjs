import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {stability} from './signal.mjs';
const read=f=>readFileSync(new URL(f,import.meta.url),'utf8').replaceAll('\r\n','\n');
const result=JSON.parse(read('./result.json'));
const folds=result.folds;
test('Study specification and three validation years stay separate from the observed replay',()=>{
 assert.equal(createHash('sha256').update(read('./STUDY.md')).digest('hex'),result.protocol);
 assert.deepEqual(folds.map(f=>f.year),[2023,2024,2025]);
 assert.equal(result.replay2026.year,2026);
 assert.equal(result.gate.promote,false);
});
test('A single disagreement cancels a score, not an existing trade',()=>{
 assert.equal(stability([.2,.1,-1,.5],3).score,0);
 assert.equal(stability([.2,.1,.5,0],3).score,0);
 assert.equal(stability([-.2,.1,.5,.5],3).score,0);
 assert.equal(stability([.07,.01,1.,.4],3).score,.07);
 assert.throws(()=>stability([.5,.7,NaN,.3],3));
 assert.throws(()=>stability([.5,.7,.8,.3],4));
});
test('Only information from before each evaluation year can enter model training',()=>{
 const all=[...folds,result.replay2026];
 for(const f of all){
  const [full,...rest]=f.training;
  assert(full.through<f.year+'-01-01');
  assert.equal(rest.length,f.year-2020);
  rest.forEach((omitted,i)=>{
   assert.equal(omitted.omit,2020+i);
   assert(omitted.rows>0&&omitted.rows<full.rows);
   assert(omitted.through<f.year+'-01-01');
   if(omitted.omit===f.year-1)assert(omitted.through<omitted.omit+'-01-01');
  });
  assert.equal(f.retained+f.removed,f.positive);
  assert(f.positive<=f.samples);
 }
 assert.equal(all.reduce((s,f)=>s+f.samples*f.training.length,0),result.comparisons);
 assert(result.maxError<1e-9);
});
test('Published averages, fee comparisons and risk limits can be recomputed from the yearly summaries',()=>{
 const names=['ridge','momentum','stable'];
 const round=x=>Math.round(x*100)/100;
 for(const c of result.gate.costs){
   const rows=folds.map(f=>f.byFee[c.bps]);
   for (const k of names){
     const u=rows.map(r=>round(r[k].change-r[k].maxDD));
     const m=c.byStrategy[k];
     assert.equal(round(u.reduce((a,b)=>a+b,0)/u.length),m.mean);
     assert.equal(Math.max(...rows.map(r=>r[k].maxDD)),m.worstDD);
   }
   const benchmarks=names.slice(0,2);
   assert.equal(rows.filter(r=>benchmarks.every(k=>r.stable.utility>r[k].utility)).length,c.wonYears);
   const b=c.byStrategy;
   const passed=rows.every(r=>names.every(k=>r[k].closed>0))&&c.wonYears>=2&&
      benchmarks.every(k=>b.stable.sum>b[k].sum&&b.stable.worstDD<=b[k].worstDD);
   assert.equal(c.pass,passed);
 }
 assert.deepEqual(result.gate.costs.map(c=>c.bps),[10,20]);
 assert.equal(result.gate.passed,result.gate.costs.every(c=>c.pass));
});
test('Two fee-specific replay curves have synchronized dates and match their reported terminal returns',()=>{
 const a=result.curve[10], b=result.curve[20];
 assert.equal(a.length,243);assert.deepEqual(a.map(r=>r.day),b.map(r=>r.day));
 assert(a.every((r,i)=>!i||r.day>a[i-1].day));
 for(const bp of [10,20])for(const k of ['ridge','momentum','stable']){
   const rows=result.curve[bp];
   assert.equal(rows.at(-1)[k],result.replay2026.byFee[bp][k].change);
   let peak=100,maxDD=0;
   for(const row of rows){let nav=100+row[k];peak=Math.max(peak,nav);maxDD=Math.max(maxDD,100*(1-nav/peak))}
   assert(Math.abs(maxDD-result.replay2026.byFee[bp][k].maxDD)<.02);
 }
});
