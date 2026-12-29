import test from 'node:test';
import assert from 'node:assert/strict';
import {align, alpha, fit, observe, outcome, predict, specs} from './horizons/model.mjs';
import {experiment, replay, selections} from './horizons/validate.mjs';
import {levels} from './horizons/snapshot.mjs';
import calendar from './universe.json' with {type:'json'};

// Deterministic unit fixtures are never used by the data reader or export command.
const dates=calendar.dates;
const series=k=>dates.map((date,i)=>{
  const close=50+k*i/100+Math.sin(i+k);
  return {date,close,low:close-1,high:close+1,open:close+.4,volume:3000000+i};
});
const stock=series(2), spy=series(1);
const t=750;
function sealed(bars,end) {
  return new Proxy(bars,{get(target,key){
    if (Number(key)>end) throw Error('Read beyond time boundary');
    return target[key];
  }});
}

test('Calendar preserves holes, rejects duplicate or non-session input',()=>{
  const calendar=new Map(dates.map((date,i)=>[date,i]));
  const aligned=align([stock[0],stock[2]],calendar);
  assert.equal(aligned[1],null);
  assert.equal(aligned[2].date,dates[2]);
  for (const rows of [[stock[0],stock[0]],[stock[2],stock[1]],[{...stock[1],date:'2020-01-04'}]])
    assert.throws(()=>align(rows,calendar));
});

for (const [key,s] of Object.entries(specs)) {
  test(key+' annual weights cannot see data at or beyond the evaluation boundary',()=>{
    const run = bars=>experiment({dates,spy,pool:new Map([['NOK',bars]])},s);
    const base=run(stock);
    const cut=dates.findIndex(d=>d.startsWith('2025'));
    // Change every future OHLC and the missingness pattern. The 2026 fold
    // may use resolved 2025 outcomes, but the earlier fits must be identical.
    const altered=stock.map((b,i)=>i<cut ? b : i===cut+10 ? null :
      {...b,open:b.open*2,close:b.close*2,low:b.low*2,high:b.high*2});
    const later=run(altered);
    for (const year of [2023,2024,2025]) assert.deepEqual(later.models[year],base.models[year]);
    assert.deepEqual(later.development,base.development);
    assert.notDeepEqual(later.models[2026],base.models[2026]);
  });

  test(key+' observations cannot access tomorrow, outcomes span next open through H closes',()=>{
    const obs=observe(sealed(stock,t),sealed(spy,t),t,s);
    assert.deepEqual(obs,observe(stock,spy,t,s));
    const gap=stock.with(t-s.lookback+1,null);
    assert.equal(observe(gap,spy,t,s),null);
    assert.equal(observe(stock,spy,s.lookback-2,s),null);
    assert.equal(outcome(stock,spy,t,s.days,t+s.days-1),null);
    assert.equal(outcome(stock.with(t+2,null),spy,t,s.days,t+s.days),null);
    const y=outcome(sealed(stock,t+s.days),sealed(spy,t+s.days),t,s.days,t+s.days);
    assert.equal(y,100*(stock[t+s.days].close/stock[t+1].open-spy[t+s.days].close/spy[t+1].open));
  });

  test(key+' fold purges even labels ending on first evaluation day and fits scaling in fold',()=>{
    const rows=Array.from({length:30},(_,i)=>({
      t:t-s.days-30+i, x:[i,...Array(9).fill(3)], y:1+2*i,
    }));
    const model=fit(rows,s,dates,t);
    assert.equal(model.trainedThrough,dates[t-1]);
    assert.ok(Math.abs(model.mean[0]-14.5)<1e-12);
    // Independent closed form for one standardized regressor and a free intercept.
    assert.ok(Math.abs(model.intercept-30)<1e-10);
    assert.ok(Math.abs(model.weights[0]-2*model.scale[0]*30/(30+alpha))<1e-10);
    const poison={t:t-s.days,x:Array(10).fill(99999999),y:-1e8};
    assert.deepEqual(fit([...rows,poison,{...poison,t:t+1}],s,dates,t),model);
    assert.throws(()=>predict(model,rows[0].x,dates[t-1]));
    assert.throws(()=>predict(model,rows[0].x.slice(1),dates[t]));
    const obs=observe(stock,spy,t,s);
    const record=predict(model,obs.x,dates[t]);
    assert.equal(record.terms.reduce((a,b)=>a+b,model.intercept),record.prediction);
    const pool=new Map([['NOK',sealed(stock,t)]]);
    assert.deepEqual(selections({dates,pool,spy:sealed(spy,t)},model,t).ridge,['NOK']);
    assert.ok(levels(obs.close,obs.volatility,s.days));
  });
}

test('Entry and exit fees, idle cash and missing holdings are handled after selection',()=>{
  const models={'2023':{spec:{days:2}}};
  const a=stock.with(t+1,{...stock[t+1],open:100,close:90}).with(t+2,{...stock[t+2],close:120});
  const schedule=[[t,{ridge:['A']}]];
  const run=bars=>replay({dates,pool:new Map([['A',bars]]),spy},models,'ridge',.001,schedule);
  const r=run(a);
  assert.equal(r.trades,1);
  assert.equal(r.rounds[0].entry,dates[t+1]);
  assert.equal(r.to,dates[t+2]);
  assert.ok(Math.abs(r.netPct-(1.2*.999/1.001-1)*10)<1e-6);
  assert.ok(Math.abs(r.maxDrawdownPct-(1-.9/1.001)*10)<1e-6);
  const missing=run(a.with(t+1,null));
  assert.equal(missing.status,'missing');
  assert.equal(missing.netPct,undefined);
});
