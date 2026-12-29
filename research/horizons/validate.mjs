import {observe, outcome, fit, predict, round, years} from './model.mjs';

function ranks(values) {
  const order=values.map((value,i)=>({value,i})).sort((a,b)=>a.value-b.value);
  const centered=[];
  for (let i=0,j=0; i<order.length; i=j) {
    j=i+1;
    while (j<order.length && order[i].value===order[j].value) j++;
    for (let k=i; k<j; k++) centered[order[k].i]=(i+j-order.length)/2;
  }
  return centered;
}

function rankIC(day) {
  if (day.length<5) return null;
  const x=ranks(day.map(r=>r.prediction)), y=ranks(day.map(r=>r.y));
  const dot=(a,b)=>a.reduce((sum,v,i)=>sum+v*b[i],0);
  const d=Math.sqrt(dot(x,x)*dot(y,y));
  return d ? dot(x,y)/d : null;
}

function summarize(rows, dates, days) {
  const valid=rows.filter(r=>r.y!==null);
  const pending=rows.filter(r=>r.t+days>=dates.length).length;
  const groups=Map.groupBy(valid,r=>r.t);
  const ic=[...groups.values()].map(rankIC).filter(v=>v!==null);
  const n=valid.length;
  const avg=fn=>n ? round(valid.reduce((sum,r)=>sum+fn(r),0)/n) : null;
  return {
    n, pending, missing:rows.length-n-pending, sessions:groups.size,
    from:n?dates[valid[0].t]:null, to:n?dates[valid.at(-1).t]:null,
    settledThrough:n?dates[valid.at(-1).t+days]:null,
    mae:avg(r=>Math.abs(r.prediction-r.y)), baselineMae:avg(r=>Math.abs(r.y)),
    hitRate:avg(r=>Math.sign(r.prediction)===Math.sign(r.y)?100:0),
    meanDailyIC:ic.length ? round(ic.reduce((a,b)=>a+b)/ic.length) : null,
  };
}

export function experiment({dates, pool, spy}, spec) {
  const samples=[];
  const models={}, folds={};
  // Refit at the first session, even when that session is not a sampling day.
  // Labels stay unavailable until their entire holding window has closed.
  let pending=0;
  function settle(through) {
    while (pending<samples.length && samples[pending].t+spec.days<=through) {
      const row=samples[pending++];
      row.y=outcome(pool.get(row.ticker),spy,row.t,spec.days,through);
    }
  }
  for (let t=0; t<dates.length; t++) {
    const year=dates[t].slice(0,4);
    if (years.includes(year) && !models[year]) {
      settle(t-1);
      models[year]=fit(samples.slice(0,pending),spec,dates,t);
    }
    if (t%5!==0 || t<spec.lookback-1) continue;
    for (const [ticker,bars] of pool) {
      const obs=observe(bars,spy,t,spec);
      if (!obs) continue;
      const prediction=models[year] ? predict(models[year],obs.x,dates[t]).prediction : null;
      samples.push({t,ticker,x:obs.x,prediction,y:null});
    }
  }
  settle(dates.length-1);
  for (const year of years) {
    const fold=samples.filter(r=>dates[r.t].startsWith(year));
    folds[year]=summarize(fold,dates,spec.days);
  }
  const historical=samples.filter(r=>dates[r.t]>='2023' && dates[r.t]<'2026');
  const dev=historical.filter(r=>dates[r.t+spec.days]<'2025');
  return {models, folds, development:summarize(dev,dates,spec.days),
    validation:summarize(historical,dates,spec.days)};
}

// Rank once per rebalance, before reading any execution prices.
export function selections({dates,pool,spy},model,t) {
  const list=[];
  for (const [ticker,bars] of pool) {
    const obs=observe(bars,spy,t,model.spec);
    if (obs) list.push({ticker, ridge:predict(model,obs.x,dates[t]).prediction,momentum:obs.momentum});
  }
  function top(key) {
    return list.filter(r=>r[key]>0)
      .sort((a,b)=>b[key]-a[key]||a.ticker.localeCompare(b.ticker,'en'))
      .slice(0,10).map(r=>r.ticker);
  }
  return {ridge:top('ridge'),momentum:top('momentum'),spy:['SPY']};
}

export function replay(data, models, method, fee, schedules) {
  const {dates, pool, spy}=data;
  const {days}=models['2023'].spec;
  const initial=100000, slots=method==='spy'?1:10;
  let equity=initial, peak=initial, drawdown=0, trades=0;
  const rounds=[];
  for (const [t,selection] of schedules) {
    const chosen=selection[method];
    const budget=equity/slots;
    const cash=equity-budget*chosen.length;
    const positions=[];
    for (const ticker of chosen) {
      const bars=ticker==='SPY'?spy:pool.get(ticker);
      for (let j=t+1; j<=t+days; j++) {
        if (!bars[j]) return {status:'missing',ticker,date:dates[j],signal:dates[t],rounds};
      }
      positions.push({bars,qty:budget/(bars[t+1].open*(1+fee))});
    }
    for (let i=t+1; i<=t+days; i++) {
      const net=i===t+days?1-fee:1;
      equity=positions.reduce((sum,{bars,qty})=>sum+qty*bars[i].close*net,cash);
      peak=Math.max(peak,equity);
      drawdown=Math.max(drawdown,1-equity/peak);
    }
    trades+=positions.length;
    rounds.push({signal:dates[t],entry:dates[t+1],exit:dates[t+days],chosen,equity:round(equity,2)});
  }
  return {status:'complete',initial,fee,trades,from:rounds[0]?.entry,to:rounds.at(-1)?.exit,
    netPct:round((equity/initial-1)*100),maxDrawdownPct:round(drawdown*100),rounds};
}

export function backtest(data, models) {
  const {dates}=data, days=models['2023'].spec.days;
  const schedules=[];
  for (let t=dates.indexOf(models['2023'].first); t+days<dates.length; t+=days) {
    schedules.push([t,selections(data,models[dates[t].slice(0,4)],t)]);
  }
  const results={};
  for (const bps of [10,20]) {
    results[bps]={};
    for (const method of ['ridge','momentum','spy']) {
      results[bps][method]=replay(data,models,method,bps/10000,schedules);
    }
  }
  return results;
}
