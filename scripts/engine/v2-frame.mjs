import {names as v1,validBar,marketFeatures,features,LOOKBACK} from './features.mjs';
import {universe} from './universe.mjs';
import {mean,levels,correlation,policy,round} from './v2-engine.mjs';

export const names=[...v1,'spyTrend','breadth50','sector20','sectorExcess','downside20',
  'corrSPY40','trendByBreadth','dipByMarket','riskWidth','reward1','atrByVol',
  'prior5delta','vol5vs20','closeVs10','downDayShare','distanceSupport'];
export function regimeFor(spy,market,breadth) {
  const c=spy.at(-1).close, ma20=mean(spy.slice(-20).map(b=>b.close)),ma50=mean(spy.slice(-50).map(b=>b.close));
  let mode='MIXED',limit=2,risk=policy.risk*.7;
  if(market.volatility>=.025 || market.r5<=-.06 || (c<ma50 && breadth<.30)){
    mode='PAUSE';limit=0;risk=0;
  } else if(c<ma50 || breadth<.40 || market.volatility>=.018){
    mode='CAUTION';limit=1;risk=policy.risk*.5;
  } else if(c>ma20 && ma20>ma50 && breadth>=.55){
    mode='TREND';limit=3;risk=policy.risk;
  }
  return {mode,limit,risk,breadth:round(breadth*100),spy:c,ma20:round(ma20),ma50:round(ma50),
    r5:round(market.r5*100),vol:round(market.volatility*100),trend:c/ma50-1};
}
const rets=bars=>bars.slice(-40).map((b,i)=>b.close/bars[bars.length-41+i].close-1);
export function frameFor(dates,series) {
  if(dates.length!==LOOKBACK || dates.some((d,i)=>!d||(i && dates[i-1]>=d)))throw Error('CALENDAR_WINDOW');
  const align=t=>dates.map(d=>series.get(t)?.get(d));
  const spy=align('SPY'), market=marketFeatures(spy), bench=rets(spy);
  const rows=[],returns={},missing=[],groups=new Map();
  let above=0;
  for(const [ticker,,sector] of universe){
    const b=align(ticker);
    if(!b.every(validBar)){missing.push(ticker);continue}
    const c=b.at(-1).close;
    if(c>mean(b.slice(-50).map(row=>row.close)))above++;
    returns[ticker]=rets(b);
    const f=features(b,market);
    if(!f)continue;
    if(!groups.has(sector))groups.set(sector,[]);
    groups.get(sector).push(f.x[9]);
    const plan=levels(b,f);
    const r=returns[ticker].slice(-20);
    rows.push({ticker,sector,plan,x:f.x,extras:[
      Math.sqrt(mean(r.map(v=>Math.min(0,v)**2))),correlation(returns[ticker],bench),
      f.x[8]-(b.at(-6).close/b.at(-11).close-1),
      mean(b.slice(-5).map(v=>v.volume))/mean(b.slice(-20).map(v=>v.volume)),
      c/mean(b.slice(-10).map(v=>v.close))-1,
      r.filter(v=>v<0).length/20,(c-Math.min(...b.slice(-10).map(row=>row.low)))/f.atr
    ]});
  }
  const covered=universe.length-missing.length;
  if(covered<Math.ceil(universe.length*.90))throw Error('V2_COVERAGE');
  const breadth=above/covered, regime=regimeFor(spy,market,breadth);
  for(const row of rows) {
    const {x,plan:p,extras:e}=row,g=mean(groups.get(row.sector));
    x.push(regime.trend,breadth,g,x[9]-g,e[0],e[1],x[6]*(breadth-.5),
      x[21]*regime.trend,1-p.stop/p.high,(p.tp1-p.high)/(p.high-p.stop),x[14]*market.volatility,...e.slice(2));
    delete row.extras;
    if(x.length!==names.length || !x.every(Number.isFinite))throw Error('V2_FEATURES');
  }
  return {day:dates.at(-1),regime,rows,covered,missing,returns};
}
export function predict(x,w){
  if(x.length!==names.length || !x.every(Number.isFinite))throw Error('FEATURES');
  if(w.kind==='ridge'){
    return w.coef.reduce((v,c,i)=>v+c*Math.min(4,Math.max(-4,(x[i]-w.mean[i])/w.std[i])),w.bias);
  }
  if(w.kind==='hist'){
    return w.trees.reduce((s,tree)=>{
      let n=tree[0];
      while(n.length>1)n=tree[x[n[0]]<=n[1]?n[2]:n[3]];
      return s+n[0];
    },w.bias);
  }
  throw Error('WEIGHTS');
}
