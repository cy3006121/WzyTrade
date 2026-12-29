import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {gunzipSync} from 'node:zlib';
import {createHash} from 'node:crypto';
import {alpha,names,specs,validateFits,predict} from './horizons/model.mjs';
import {universe} from '../scripts/engine/universe.mjs';
import scope from './universe.json' with {type:'json'};
import report from './horizons/results.json' with {type:'json'};
import fitted from './horizons/models.json' with {type:'json'};
import archive from '../lib/horizon-snapshot.json' with {type:'json'};

const raw=gunzipSync(Buffer.from(archive.payload,'base64'));
const snapshots=JSON.parse(raw);
const hash=bytes=>createHash('sha256').update(bytes).digest('hex');
const sessions=new Map(scope.dates.map((d,i)=>[d,i]));
const accepted=new Set(scope.symbols);
const original=new Set(universe.map(([t])=>t));

test('Published research binds protocol, input digest, weights and forecast archive',()=>{
  assert.equal(archive.schema,1);
  assert.equal(archive.sha256,hash(raw));
  assert.equal(report.provenance.protocol,hash(readFileSync('research/horizons/PROTOCOL.md')));
  assert.equal(report.provenance.protocol,readFileSync('research/horizons/PROTOCOL.sha256','utf8').split(' ')[0]);
  assert.deepEqual(report.provenance,fitted.provenance);
  assert.equal(report.weightsSha256,hash(JSON.stringify(fitted.weights)));
  assert.equal(report.provenance.through,scope.dates.at(-1));
  assert.equal(Object.keys(snapshots).length,3);
});

test('A wrong horizon, calendar, year or normalization cannot silently replace a fold',()=>{
  const models=fitted.weights.short;
  validateFits('short',models,scope.dates);
  assert.throws(()=>validateFits('medium',models,scope.dates),/Invalid/);
  const m=models[2025];
  for (const change of [
    {first:m.trainedThrough}, {trainedThrough:m.first}, {scale:m.scale.with(2,0)},
    {lastSignal:m.trainedThrough}, {weights:m.weights.with(5,NaN)}, {features:m.features.toReversed()},
  ]) assert.throws(()=>validateFits('short',{...models,2025:{...m,...change}},scope.dates),/Invalid/);
  assert.throws(()=>predict(m,m.mean,models[2026].first),/Unsafe/);
});

for (const [key,spec] of Object.entries(specs)) {
  const view=snapshots[key], stats=report.results[key], models=fitted.weights[key];
  test(key+' model has an independent fit, purged label window and correct validation counts',()=>{
    assert.deepEqual(view.validation,stats.validation);
    assert.deepEqual(view.holdout,stats.folds['2025']);
    assert.ok(stats.development.settledThrough<'2025');
    assert.equal(stats.validation.n,['2023','2024','2025'].reduce((n,y)=>n+stats.folds[y].n,0));
    for (const year of ['2023','2024','2025','2026']) {
      const m=models[year];
      assert.equal(m.first,scope.dates.find(d=>d.startsWith(year)));
      assert.ok(m.trainedThrough<m.first);
      assert.equal(sessions.get(m.trainedThrough)-sessions.get(m.lastSignal),spec.days);
      assert.deepEqual(m.spec,spec);
      assert.deepEqual(m.features,names(spec));
      assert.equal(m.alpha,alpha);
      assert.ok(m.n>0 && m.weights.some(Boolean));
      for (const field of [m.mean,m.scale,m.weights]) {
        assert.equal(field.length,m.features.length);
        assert.ok(field.every(Number.isFinite));
      }
    }
  });
  test(key+' counts, dates, legacy membership and additive explanations hold for all symbols',()=>{
    assert.equal(view.asOf,scope.dates.at(-1));
    assert.equal(view.count,Object.values(view.rows).filter(v=>v[0].asOf===view.asOf).length);
    assert.equal(view.days,spec.days);
    assert.equal(view.lookback,spec.lookback);
    for (const [ticker,rows] of Object.entries(view.rows)) {
      assert.ok(accepted.has(ticker) && rows.length<=4);
      for (const [index,r] of rows.entries()) {
        const model=models[r.asOf.slice(0,4)];
        assert.ok(sessions.has(r.asOf) && (!index || rows[index-1].asOf>r.asOf));
        assert.equal(r.trainedThrough,model.trainedThrough);
        assert.ok(r.trainedThrough<r.asOf && r.volatility>=0 && r.drawdown>=0 && r.drawdown<=100);
        assert.deepEqual(r.contributions.map(c=>c[0]),model.features);
        assert.ok(Math.abs(r.contributions.reduce((a,c)=>a+c[1],r.intercept)-r.prediction)<.000007);
        if (r.legacy!==undefined) assert.ok(key==='short' && original.has(ticker) && Number.isFinite(r.legacy));
        if (r.plan) {
          const {stop,buyLow,buyHigh,tp1,tp2}=r.plan;
          assert.ok(0<stop && stop<buyLow && buyLow<buyHigh && buyHigh<tp1 && tp1<tp2);
        }
      }
    }
  });
  test(key+' each cost scenario uses the same non-overlapping decisions and preserves final equity',()=>{
    for (const method of ['ridge','momentum','spy']) {
      const base=stats.portfolio[10][method];
      for (const fee of [10,20]) {
        const {rounds,...summary}=stats.portfolio[fee][method];
        assert.deepEqual(view.backtest[fee][method],summary);
        assert.equal(summary.status,'complete');
        assert.equal(rounds.length,base.rounds.length);
        assert.ok(Math.abs((rounds.at(-1).equity/summary.initial-1)*100-summary.netPct)<.00001);
        for (const [i,r] of rounds.entries()) {
          assert.equal(sessions.get(r.entry)-sessions.get(r.signal),1);
          assert.equal(sessions.get(r.exit)-sessions.get(r.signal),spec.days);
          if (i) assert.equal(r.signal,rounds[i-1].exit);
          assert.deepEqual(r.chosen,base.rounds[i].chosen);
          assert.ok(r.chosen.length<=10 && r.chosen.length===new Set(r.chosen).size);
        }
      }
    }
  });
}
