import {artifact} from './model-weights.mjs';
import {features, marketFeatures, names, LOOKBACK, validBar} from './features.mjs';
import {universe} from './universe.mjs';

export const model=artifact.meta;
const w=artifact.weights;
if (artifact.names.join(',')!==names.join(',') || model.lookback!==LOOKBACK ||
    model.universe!==universe.length || w.kind!==model.algorithm) throw Error('MODEL_SCHEMA');

function contributions(x) {
  return w.weights.map((v,i)=>v*Math.max(-4,Math.min(4,(x[i]-w.mean[i])/w.scale[i])));
}
export function score(x) {
  if (x.length!==names.length || !x.every(Number.isFinite)) throw Error('INVALID_MODEL_INPUT');
  if (w.kind==='ridge') return contributions(x).reduce((s,v)=>s+v,w.bias);
  if (w.kind!=='hist') throw Error('UNKNOWN_MODEL');
  return w.trees.reduce((s,tree)=>{
    let n=tree[0];
    while(n.length>1) n=tree[x[n[0]]<=n[1]?n[2]:n[3]];
    return s+n[0];
  },w.bias);
}
const round=(x,n=2)=>Number(x.toFixed(n));
const pct=x=>(x>0?'+':'')+(100*x).toFixed(1)+'%';
const atrUnits=x=>(x>0?'+':'')+x.toFixed(2)+' ATR';
const facts=[
  v=>'14 日 RSI 為 '+v.toFixed(1),
  v=>'MACD 快慢線差 '+atrUnits(v),
  v=>'MACD 柱值 '+atrUnits(v),
  v=>'MACD 柱值單日變化 '+atrUnits(v),
  v=>'收盤距 20 日均線 '+atrUnits(v),
  v=>'收盤距 50 日均線 '+atrUnits(v),
  v=>'20 日與 50 日均線差 '+atrUnits(v),
  v=>'單日漲跌 '+pct(v),
  v=>'近 5 日漲跌 '+pct(v),
  v=>'近 20 日漲跌 '+pct(v),
  v=>'近 60 日漲跌 '+pct(v),
  v=>'5 日相對 SPY 差 '+(100*v).toFixed(1)+' 個百分點',
  v=>'20 日相對 SPY 差 '+(100*v).toFixed(1)+' 個百分點',
  v=>'成交量為前 20 日均量的 '+v.toFixed(2)+' 倍',
  v=>'ATR 佔股價 '+(100*v).toFixed(1)+'%',
  v=>'收盤位於當日區間的 '+(100*v).toFixed(0)+'%',
  v=>'收盤低於近 20 日高點 '+Math.abs(v).toFixed(2)+' ATR',
  v=>'收盤高於近 20 日低點 '+v.toFixed(2)+' ATR',
  v=>'20 日報酬的日波動率 '+(v*100).toFixed(2)+'%',
  v=>'相對昨收開盤跳空 '+pct(v),
  v=>'日波動為 SPY 的 '+v.toFixed(2)+' 倍',
  v=>'距近 60 日最高收盤價 '+pct(v),
];
function explain(f) {
  // Show actual standardized linear terms. Benchmark-only terms are common
  // across all stocks and do not contribute to cross-sectional ordering.
  if (w.kind!=='ridge') return [0,5,13].map(i=>facts[i](f.x[i]));
  const terms=contributions(f.x).slice(0,facts.length);
  return terms.map((term,i)=>({i,term})).sort((a,b)=>b.term-a.term).slice(0,3)
    .map(({i,term})=>(term>0?'加分 · ':'減分 · ')+facts[i](f.x[i]));
}

export function panel(dates,series) {
  if(dates.length!==LOOKBACK || dates.some((d,i)=>!d || (i && dates[i-1]>=d))) throw Error('CALENDAR_WINDOW');
  const align=t=>dates.map(d=>series.get(t)?.get(d));
  const market=marketFeatures(align('SPY'));
  const ranked=[], missing=[],filtered=[];
  for(const [ticker,company_name,sector] of universe){
    const bars=align(ticker);
    if(!bars.every(validBar)){missing.push(ticker);continue}
    const f=features(bars,market);
    if(!f){filtered.push(ticker);continue}
    const value=score(f.x);
    if(!Number.isFinite(value)) throw Error('NONFINITE_SCORE');
    ranked.push({ticker,company_name,sector,f,value,bars:bars.slice(-38)});
  }
  const covered=universe.length-missing.length;
  if(covered<Math.ceil(universe.length*.90))throw Error('INSUFFICIENT_COVERAGE_'+covered);
  ranked.sort((a,b)=>b.value-a.value || a.ticker.localeCompare(b.ticker,'en'));
  return {day:dates.at(-1),ranked,covered,missing,filtered};
}

export function selectPlans(data,blocked=new Set()) {
  const {day,ranked,covered,missing,filtered}=data;
  const industries=new Set(),plans=[];
  const shortlist=ranked.slice(0,Math.ceil(ranked.length/4));
  for(const [i,row] of shortlist.entries()){
    const {ticker,company_name,sector,f,value,bars}=row;
    if(blocked.has(ticker) || industries.has(sector))continue;
    plans.push({ticker,company_name,sector,...f.plan,reasons:explain(f),
      model_details:{asOf:day,rank:i+1,eligible:ranked.length,score:round(value,9),
        close:f.close,atr:round(f.atr,4),rsi:round(f.rsi,1),ma20:round(f.ma20),ma50:round(f.ma50),
        volumeRatio:round(f.ratio),macdHistogram:round(f.hist,3),relative20:round(100*f.relative20),bars}});
    industries.add(sector);
    if(plans.length===3) break;
  }
  const summary={session:day,covered,universe:universe.length,missing,filtered,eligible:ranked.length,
    considered:shortlist.length,blocked:shortlist.filter(r=>blocked.has(r.ticker)).length,
    source:'Yahoo Finance',model};
  return {plans,summary};
}
