import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFileSync,existsSync} from 'node:fs';
import {identity} from './lifecycle/replay.mjs';
import {inferBatch,inferClose,mergeBatches,symbols} from './horizons/live.mjs';
import {aligned} from '../backend/live/paired.mjs';
import {hash,loadPanel} from './challenger/data.mjs';
import {failures} from './challenger/compare.mjs';
import {empty,update,paired,select,score,lag,panel,width} from './lifecycle/model.mjs';
import {treeScore} from './lifecycle/tree-runtime.mjs';
import study from './lifecycle/study.json' with {type:'json'};
import seed from './lifecycle/seed.json' with {type:'json'};
import trees from './lifecycle/t3.json' with {type:'json'};
import universe from './universe.json' with {type:'json'};

test('H4 / S4 registered folds, dated fits and eligibility survive a clean checkout',()=>{
  assert.deepEqual(identity(),study.contract);
  assert.deepEqual(seed.contract,study.contract);
  assert.equal(study.seedSha256,hash(JSON.stringify(seed)));
  for(const [k,p] of Object.entries(study.periods)){
    assert.equal(p.audit.length,16);
    for(const f of p.audit){
      const {dates}=universe;
      assert.ok(f.end<=f.cutoff);
      assert.equal(dates.indexOf(f.first)-dates.indexOf(f.cutoff),lag+1);
      assert.equal(dates.indexOf(f.end)-dates.indexOf(f.lastSignal),p.days);
    }
    for(const [task,r] of Object.entries(p.records)){
      assert.deepEqual(r.vetoes,failures(task,r));
      assert.equal(r.deployment,'KEEP_BASELINE');
      assert.equal(r.historicalPass,false);
      assert.equal(Object.values(p.signals[task]).reduce((a,b)=>a+b,0),r.all.total);
    }
    const fit=paired(seed.states[k],seed.firstEligible);
    assert.ok(fit.equity.through<=study.contract.through);
    for(const m of Object.values(fit)){
      assert.throws(()=>score(m,Array(width).fill(0),'2026-01-01'));
      assert.throws(()=>score(m,Array(width).fill(Infinity),'2027-01-04'));
      assert.ok(m.band>0);
    }
  }
});
test('T3 development boundary and portable tree input validation',()=>{
  assert.equal(trees.asOf,'2024-12-31');
  assert.equal(createHash('sha256').update(readFileSync('research/lifecycle/t3.json')).digest('hex'),
    '71c4e367f08a786aab7da4f86dd1ec138da1f3eaa7c3168a3955e4c2b5afc902');
  for(const item of Object.values(trees.models)){
    assert.ok(item.through<trees.asOf&&item.parityRows>=556);
    assert.ok(Number.isFinite(treeScore(item.swing,Array(18).fill(0))));
    assert.throws(()=>treeScore(item.equity,Array(18).fill(2)));
    assert.throws(()=>treeScore({...item.swing,trees:Array(48).fill([[1,1,0,0]])},Array(18).fill(0)));
  }
});
test('Equal date weights, clipping, chronology, predictive uncertainty and sector limits',()=>{
  const s=empty('short');
  const row=(ticker,sector='G',n=1)=>({ticker,sector,x:Array(width).fill(.5),
    y:{swing:1000,equity:-1000},liquid:true,pred:{equityV4:n,swingV4:n}});
  assert.throws(()=>update(s,[row('A')],'2026-01-01','2026-01-22','2026-01-21'));
  const rows=[row('A'),row('B'),row('C'),row('D','H'),row('E','I',.5)];
  update(s,rows,'2026-01-01','2026-01-22','2026-01-22');
  assert.equal(s.n,5);assert.equal(s.dates,1);
  assert.ok(Math.abs(s.swing.sy-10*Math.sqrt(15))<1e-10);
  assert.throws(()=>update(s,rows,'2026-01-01','2026-01-22','2026-01-22'));
  assert.equal(select(rows,'swing',{band:null}).length,0);
  rows[2].liquid=false;
  assert.deepEqual(select(rows,'equity',{band:2}).map(r=>r.ticker),['A','B','D']);
  rows[2].liquid=true;
  assert.equal(select(rows,'equity',{band:2}).length,3);
});
test('Features on real bars cannot read any future slot',
  {skip:!existsSync('research-data/manifest.json')},()=>{
    const data=loadPanel(true),t=data.dates.length-11;
    const cut=bars=>new Proxy(bars,{get(a,key){if(Number(key)>t)throw Error('future access');return a[key]}});
    const restricted={pool:new Map([...data.pool].map(([k,v])=>[k,cut(v)])),spy:cut(data.spy)};
    for(const k of Object.keys(study.periods)){
      const rows=panel(data,t,k);
      assert.ok(rows.length>550);
      assert.deepEqual(panel(restricted,t,k),rows);
    }
  });

// Operational parity only. No candidate scoring, labels or fit selection.
// Compare hashes to keep any failing inputs out of the test logs.
test('Frozen real dates match the 253-session live panel and batched H1 without future reads',
  {skip:!existsSync('research-data/manifest.json')},()=>{
    const data=loadPanel(),end=data.dates.length-1,dates=data.dates.slice(-253);
    const latest=bars=>bars.slice(-253).filter(Boolean);
    const histories={SPY:latest(data.spy)};
    for(const [ticker,bars] of data.pool)histories[ticker]=latest(bars);
    const doc=inferClose({dates,histories}),batches=[];
    for(let i=0;i<symbols.length;i+=20){
      const group={SPY:histories.SPY};
      for(const ticker of symbols.slice(i,i+20))group[ticker]=histories[ticker];
      batches.push(inferBatch({dates,histories:group}));
    }
    const digest=value=>hash(JSON.stringify(value));
    assert.equal(digest(mergeBatches(batches)),digest(doc));
    const live=aligned(doc,histories);
    const periods=Object.keys(study.periods);
    const fields=rows=>digest(rows.map(r=>[r.ticker,r.x,r.liquid,r.regime,r.levels]));
    for(const p of periods){
      const rows=panel(live,252,p);
      assert.equal(fields(rows),fields(panel(data,end,p)));
      assert.deepEqual(rows.map(r=>r.ticker).sort(),Object.keys(doc.horizons[p].rows).sort());
    }
    for(const day of ['2023-02-01','2024-07-01','2025-01-03','2026-12-01']){
      const t=data.dates.indexOf(day);
      assert.ok(t>=252);
      const map=fn=>({pool:new Map([...data.pool].map(([k,v])=>[k,fn(v)])),
        spy:fn(data.spy),dates:fn(data.dates)});
      const restricted=map(bars=>new Proxy(bars,{get(target,key){
        if(typeof key==='string'&&Number(key)>t)throw Error('future access');
        return target[key];
      }}));
      const prior=map(bars=>bars.slice(t-252,t+1));
      for(const p of periods){
        const rows=panel(restricted,t,p);
        assert.ok(rows.length>550);
        assert.equal(fields(rows),fields(panel(prior,252,p)),day+' '+p);
      }
    }
  });
