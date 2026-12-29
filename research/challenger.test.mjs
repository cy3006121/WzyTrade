import assert from 'node:assert/strict';
import test from 'node:test';
import {crossSection,rankUnit,realized} from './challenger/features.mjs';
import {fit,checkFit,forecast} from './challenger/ridge.mjs';
import {choose,failures,interval} from './challenger/compare.mjs';
import {pick,quarter} from './challenger/walk.mjs';
import {hash,provenance,read,readJSON,root} from './challenger/data.mjs';
import universe from './universe.json' with {type:'json'};
import {specs} from './horizons/model.mjs';
import {implementationDigest} from './challenger/shadow.mjs';
import {render} from './challenger/report.mjs';

const {dates}=universe;
const dev=readJSON(root+'development.json');
const first=200;

test('人讀報告與完整保留區彙總逐字一致',()=>{
  const report=read(root+'REPORT.md');
  assert.equal(render(),report);
  assert.doesNotMatch(report,/undefined|NaN|Infinity/);
});

test('截面名次採平均同分，常數為中性值，排名不能排除未來缺價股票',()=>{
  assert.deepEqual(rankUnit([3,4,2,3,1]),[.25,1,-.5,.25,-1]);
  assert.deepEqual(rankUnit([1,1,1]),[0,0,0]);
  assert.throws(()=>rankUnit([1,NaN]));
  const rows=[{ticker:'BBB',value:3,y:null},{ticker:'AAA',value:3,y:5},{ticker:'CCC',value:-1}];
  assert.deepEqual(pick(rows,r=>r.value).map(r=>r.ticker),['AAA','BBB']);
  assert.equal(quarter('2025-04-01'),'2025Q2');
});

// Constructed boundary cases are never loaded by either research run.
const bars=dates.slice(0,350).map((date,i)=>({date,open:60+i,high:63+i,
  close:61+i,low:59+i,volume:1000+i}));
const trap=(a,t)=>new Proxy(a,{get(obj,k){if(Number(k)>t)throw Error('Future access');return obj[k]}});
test('所有特徵只讀訊號收盤以前，價位與分數不可讀下日資料',()=>{
  for(const [period,spec] of Object.entries(specs)){
    const t=spec.lookback-1,series=trap(bars,t);
    const [row]=crossSection({pool:new Map([['A',series]]),spy:series},t,period);
    assert.equal(row.A.length,10);
    assert.equal(row.B.length,18);
    assert.ok(row.B.every(v=>v===0));
    assert.ok(row.levels);
    assert.deepEqual(crossSection({pool:new Map([['A',series]]),spy:series},t-1,period),[]);
  }
});
test('兩種結果均封鎖到期前的讀取，缺價不補，未成交保留現金',()=>{
  const stock=structuredClone(bars),t=100;
  const data={dates,pool:new Map([['A',stock]]),spy:bars};
  const [row]=crossSection(data,t,'short');
  assert.throws(()=>realized(data,row,15,114),/Unsealed/);
  assert.throws(()=>realized(data,row,15,NaN),/Unsealed/);
  const missed={...row,levels:{stop:10,buyLow:15,buyHigh:20,tp1:21,tp2:22}};
  assert.deepEqual(realized(data,missed,15,115),{equity:0,swing:0});
  stock[113]=null;
  assert.equal(realized(data,missed,15,115),null);
});
test('折間隔離五日，修改未到期樣本不能影響正規化、截尾或權重',()=>{
  const train=Array.from({length:48},(_,i)=>({t:100+Math.floor(i/3)*5,
    A:[i,...Array(9).fill(1)],y:{equity:2*i+1,swing:-i}}));
  const calc=rows=>fit(rows,dates,first,'short','equity','A');
  const model=calc(train);
  assert.equal(model.n,48);
  assert.equal(model.lastSignal,dates[175]);
  assert.equal(model.trainedThrough,dates[190]);
  const later=[180,185,190,195,200].map(t=>({t,get y(){throw Error('Future label')}}));
  assert.deepEqual(calc([...train,...later]),model);
  checkFit(model,dates,'short','equity',first);
  assert.throws(()=>checkFit(model,dates,'short','swing',first),/unsealed/);
  assert.throws(()=>checkFit({...model,trainedThrough:dates[195]},dates,'short','equity',first));
  assert.throws(()=>forecast(model,train[0],dates[first-1]),/Unsafe/);
  assert.ok(forecast(model,train[1],dates[first])<forecast(model,train[37],dates[first]));
  // Independent scalar ridge solution. The other nine columns are constant.
  const x=train.map(r=>r.A[0]);
  const sx=Math.sqrt(x.reduce((a,v)=>a+(v-23.5)**2,0)/48);
  const slope=x.reduce((s,v)=>s+(v-23.5)/sx*Math.max(3,Math.min(91,2*v+1)),0)/(48+4.8);
  assert.ok(Math.abs(slope-model.weights[0])<1e-10);
});

test('缺少完整時間區塊時不選較高分模型，不輸出虛假區間',()=>{
  const m={A:{candidateIC:-.1,sessions:50},B:{candidateIC:.1,sessions:50}};
  assert.equal(choose(m,252),'A');
  assert.equal(choose(m,15),'B');
  assert.equal(interval(Array(200).fill(1),252),null);
  assert.equal(interval([...Array(16).fill(1),null],15),null);
  assert.deepEqual(interval(Array(16).fill(.5),15).ci95,[.5,.5]);
});

function checkAudit(output,from,through){
  assert.deepEqual(output.inputs,provenance());
  for(const [period,spec] of Object.entries(specs)){
    const item=output.periods[period];
    assert.equal(item.audit.length,8);
    assert.match(item.predictionSha256,/^[0-9a-f]{64}$/);
    for(const row of item.audit){
      assert.ok(row.first>=from&&row.first<=through);
      assert.equal(row.quarter,quarter(row.first));
      assert.notEqual(row.quarter,quarter(dates[dates.indexOf(row.first)-1]));
      for(const m of Object.values(row.models)){
        assert.ok(m.training>0&&m.labelEnd<row.first);
        assert.equal(dates.indexOf(m.lastSignal)+spec.days,dates.indexOf(m.labelEnd));
        assert.ok(dates.indexOf(m.labelEnd)<dates.indexOf(row.first)-5);
        assert.match(m.modelSha256,/^[0-9a-f]{64}$/);
      }
    }
  }
}
test('開發期截止及各期選模符合凍結規格',()=>{
  checkAudit(dev,'2023-01-01','2024-12-31');
  for(const [period,p] of Object.entries(dev.periods)){
    for(const task of ['equity','swing'])assert.equal(p.selected[task],choose(p.scores[task],specs[period].days));
  }
});
test('保留區逐季稽核與模型上線門檻',()=>{
  const record=readJSON(root+'results.json');
  checkAudit(record,'2025-01-01','2026-12-18');
  assert.equal(record.developmentSha256,hash(read(root+'development.json')));
  assert.equal(record.codeSha256,dev.codeSha256);
  assert.equal(record.codeSha256,implementationDigest());
  for(const [period,p] of Object.entries(record.periods)){
    for(const [task,r] of Object.entries(p.records)){
      assert.equal(r.design,dev.periods[period].selected[task]);
      assert.equal(r.all.n+r.all.missing+r.all.pending,r.all.total);
      assert.equal(r.all.n,r.years[2025].n+r.years[2026].n);
      assert.deepEqual(r.vetoes,failures(task,r));
      assert.equal(r.historicalPass,r.vetoes.length===0);
      assert.equal(r.deployment,'KEEP_BASELINE');
      assert.equal(r.forward.verified,false);
      if(period==='long')assert.equal(r.all.icChange,null);
    }
  }
});
