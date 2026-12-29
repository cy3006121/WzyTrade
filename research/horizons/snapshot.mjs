import {features, marketFeatures} from '../../scripts/engine/features.mjs';
import {model as original, score} from '../../scripts/engine/ranker.mjs';
import {universe} from '../../scripts/engine/universe.mjs';
import {observe, predict, predictLive, round} from './model.mjs';

const eligible = new Set(universe.map(([ticker])=>ticker));

// Post-hoc accounting only. Cross-check the recorded balances and expose concentration
// in the best round, without feeding future returns into any allocation.
export function auditRounds({dates,pool,spy}, result, slots) {
  if (result.status!=='complete') return null;
  const {fee,rounds}=result;
  let equity=result.initial, best=null;
  for (const {entry,exit,chosen,equity:reported} of rounds) {
    const start=dates.indexOf(entry), end=dates.indexOf(exit);
    const gains=chosen.map(ticker=>{
      const prices=ticker==='SPY' ? spy : pool.get(ticker);
      const multiple=prices[end].close/prices[start].open*(1-fee)/(1+fee);
      return {ticker,points:100*(multiple-1)/slots};
    });
    const netPct=gains.reduce((sum,p)=>sum+p.points,0);
    equity*=1+netPct/100;
    if (Math.abs(equity-reported)>.005001) throw Error('Incorrect balance on '+exit);
    if (gains.length && (!best || netPct>best.netPct)) {
      const {ticker,points}=gains.sort((a,b)=>b.points-a.points)[0];
      best={entry,exit,netPct,ticker,points:round(points)};
    }
  }
  if (best) best.netPct=round(best.netPct);
  return {rounds:rounds.length,best};
}

// Auxiliary observation bands. These levels never enter the learned prediction or P&L.
export function levels(close, volatility, days) {
  const move=Math.max(.01,Math.min(.25,volatility*Math.sqrt(days/252)));
  const prices=[-1.5,-.5,0,1,2].map(k=>round(close*(1+k*move),2));
  if (prices.some((p,i)=>p<=0 || (i && p<=prices[i-1]))) return null;
  const [stop,buyLow,buyHigh,tp1,tp2]=prices;
  return {stop,buyLow,buyHigh,tp1,tp2};
}

export function forecastRow({ticker,bars,spy,t,date,model,market,live=false}) {
  const obs=observe(bars,spy,t,model.spec);
  if (!obs) return null;
  const {prediction,terms}=(live ? predictLive : predict)(model,obs.x,date);
  const row={
    asOf:date, close:round(obs.close,4), prediction:round(prediction),
    volatility:round(100*obs.volatility,4), drawdown:round(100*obs.drawdown,4),
    contributions:terms.map((v,i)=>[model.features[i],round(v)]),
    intercept:round(model.intercept), trainedThrough:model.trainedThrough,
    plan:levels(obs.close,obs.volatility,model.spec.days),
  };
  // The original 25-feature score has a different target and a much smaller universe.
  if (market && eligible.has(ticker) && date>original.fit.through) {
    const legacy=features(bars.slice(t-99,t+1),market);
    if (legacy) row.legacy=round(score(legacy.x));
  }
  return row;
}

export function snapshot(data, period, models, validation) {
  const {dates, pool, spy}=data;
  const asOf=dates.at(-1), latest=models[asOf.slice(0,4)];
  const {days, lookback}=latest.spec;
  const ends=dates.filter((d,i)=>d.slice(0,7)!==dates[i+1]?.slice(0,7)).slice(-4).reverse();
  const rows={};
  let count=0;
  for (const date of ends) {
    const t=dates.indexOf(date), model=models[date.slice(0,4)];
    const market=period==='short' ? marketFeatures(spy.slice(t-99,t+1)) : null;
    for (const [ticker,bars] of pool) {
      const row=forecastRow({ticker,bars,spy,t,date,model,market});
      if (!row) continue;
      (rows[ticker]??=[]).push(row);
      if (date===asOf) count++;
    }
  }
  return {asOf,days,lookback,count,validation,rows};
}
