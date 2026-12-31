import test from 'node:test';
import assert from 'node:assert/strict';
import {block,development,lock} from './challenger/trees/run.mjs';
import {readJSON,root} from './challenger/data.mjs';
import {specs} from './horizons/model.mjs';
import {quarter} from './challenger/walk.mjs';
import scope from './universe.json' with {type:'json'};

test('梯度提升樹實驗禁止保留區資料進入開發流程',()=>{
  assert.throws(()=>development({dates:scope.dates},'short'),/Development/);
  const ranked={B:Array(18).fill(0)};
  const old={...ranked,t:100,y:{equity:1,swing:2}};
  const future={...ranked,t:125,get y(){throw Error('Out-of-time access')}};
  const bytes=block([old],[future],15,125,180);
  const values=new Float64Array(bytes.buffer,bytes.byteOffset,bytes.length/8);
  assert.equal(values.length,42);
  assert.deepEqual([...values.slice(19,21)],[1,2]);
  assert.ok(values.slice(40).every(Number.isNaN));
  assert.throws(()=>block([{...old,t:105}],[future],15,125,180),/time/);
  assert.throws(()=>block([old],[{...ranked,t:180}],15,125,180),/time/);
  assert.throws(()=>block([old],[{...ranked,t:124}],15,125,180),/time/);
  assert.throws(()=>block([{...old,B:Array(18).fill(2)}],[future],15,125,180),/Rank/);
});

test('樹模型八季僅用開發期，每筆標籤需足期並隔離五個交易日',()=>{
  const study=readJSON(root+'trees/development.json');
  const paired=readJSON(root+'development.json');
  assert.equal(study.through,'2024-12-31');
  assert.equal(study.eligibleForDeployment,false);
  assert.equal(study.holdoutEvaluated,false);
  assert.deepEqual(study.lock,lock());
  for(const [key,spec] of Object.entries(specs)){
    const p=study.periods[key];
    assert.equal(p.days,spec.days);
    assert.equal(p.audit.length,8);
    assert.match(p.predictionSha256,/^[a-f0-9]{64}$/);
    for(const [i,item] of p.audit.entries()){
      const t=scope.dates.indexOf(item.first);
      assert.equal(item.quarter,(2023+Math.floor(i/4))+'Q'+(i%4+1));
      assert.equal(item.quarter,quarter(item.first));
      assert.notEqual(item.quarter,quarter(scope.dates[t-1]));
      assert.ok(item.first<=study.through&&item.n>10000&&item.dates>0&&item.predictions>1000);
      assert.equal(item.version,'1.8.0');
      const signal=scope.dates.indexOf(item.lastSignal),end=scope.dates.indexOf(item.labelEnd);
      assert.equal(signal%5,0);
      assert.equal(signal+spec.days,end);
      assert.ok(end<t-5);
    }
    for(const task of ['equity','swing']){
      const r=p.results[task],a=r.all;
      const baseline=paired.periods[key].scores[task].A;
      for(const metric of ['total','n','missing','pending','baseIC','baseMAE','baseDirectionPct','zeroMAE'])
        assert.equal(a[metric],baseline[metric]);
      assert.equal(a.n+a.pending+a.missing,a.total);
      assert.equal(a.n,r.years[2023].n+r.years[2024].n);
      assert.deepEqual(Object.keys(r.years),['2023','2024']);
      if(key==='long')assert.equal(r.years[2024].n,0);
      for(const scenario of ['standard','double','slippage']){
        const {base,candidate}=r.portfolios[scenario];
        assert.equal(base.status,'complete');
        assert.equal(candidate.status,'complete');
        assert.equal(candidate.rounds,base.rounds);
        assert.ok(Number.isFinite(candidate.netPct)&&Number.isFinite(candidate.maxDrawdownPct));
        if(task==='swing')assert.equal(candidate.plan.filled,candidate.trades);
      }
    }
  }
})
