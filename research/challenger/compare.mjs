import {specs,round} from '../horizons/model.mjs';
import {simulate} from '../performance/execution.mjs';
import {statistics,planStats} from '../performance/metrics.mjs';
import {dailyIC} from '../performance/drift.mjs';
import {tasks,designs} from './features.mjs';

const avg=values=>values.length?values.reduce((a,b)=>a+b,0)/values.length:null;
const fmt=value=>value===null?null:round(value,8);
const pair=(rows,task,fn)=>dailyIC(rows.map(r=>({prediction:fn(r),actual:r.y[task]})));
const blockSize=days=>Math.ceil(days/5);

// Paired resampling *over dates*. Use contiguous dates, never individual
// stocks or arbitrary disjoint positions after dropping invalid days.
export function interval(points,days){
  const n=points.length,block=blockSize(days);
  if(n<block*4||points.some(v=>!Number.isFinite(v)))return null;
  const results=new Float64Array(10000);
  let seed=20261229;
  for(let k=0;k<results.length;k++){
    let sum=0;
    for(let b=0;b<n;b+=block){
      seed=(Math.imul(seed,1664525)+1013904223)>>>0;
      const i=Math.floor(n*seed/4294967296);
      for(let j=0;j<block&&b+j<n;j++)sum+=points[(i+j)%n];
    }
    results[k]=sum/n;
  }
  results.sort();
  return {block,sessions:n,estimate:fmt(avg(points)),ci95:[fmt(results[249]),fmt(results[9749])],
    simultaneousLower:fmt(results[Math.floor(10000*.025/6)-1])};
}

export function summary(daysList,task,variant,days,withIntervals=false){
  const delta=[],maeGain=[],baseIC=[],newIC=[];
  let total=0,n=0,pending=0,missing=0,baseLoss=0,loss=0,zero=0,correct=0,priorCorrect=0;
  const score=r=>r.pred[task+variant];
  for(const day of daysList){
    total+=day.rows.length;
    const settled=[];
    let err=0,prior=0;
    for(const r of day.rows){
      if(r.y===undefined){pending++;continue}
      if(r.y===null){missing++;continue}
      const pred=score(r),actual=r.y[task];
      if(![pred,actual,r.h1].every(Number.isFinite))throw Error('Missing paired score');
      settled.push(r);n++;
      err+=Math.abs(pred-actual);
      prior+=Math.abs(r.h1-actual);
      zero+=Math.abs(actual);
      correct+=Number(Math.sign(pred)===Math.sign(actual));
      priorCorrect+=Number(Math.sign(r.h1)===Math.sign(actual));
    }
    if(!settled.length)continue;
    const a=pair(settled,task,r=>r.h1),b=pair(settled,task,score);
    if(a!==null&&b!==null){
      baseIC.push(a);newIC.push(b);delta.push(b-a);
    }else delta.push(null);
    loss+=err;
    baseLoss+=prior;
    maeGain.push((prior-err)/settled.length);
  }
  const equity=task==='equity';
  if(n+pending+missing!==total)throw Error('Label accounting');
  return {total,n,pending,missing,sessions:newIC.length,
    baseIC:fmt(avg(baseIC)),candidateIC:fmt(avg(newIC)),
    baseMAE:equity&&n?fmt(baseLoss/n):null,candidateMAE:n?fmt(loss/n):null,zeroMAE:n?fmt(zero/n):null,
    directionPct:n?fmt(100*correct/n):null,baseDirectionPct:equity&&n?fmt(100*priorCorrect/n):null,
    ...(withIntervals?{icChange:interval(delta,days),maeReduction:equity?interval(maeGain,days):null}:{})};
}

export function choose(dev,days){
  if(designs.some(k=>!Number.isFinite(dev[k].candidateIC)||dev[k].sessions<4*blockSize(days)))return 'A';
  return dev.B.candidateIC>dev.A.candidateIC?'B':'A';
}

export function development(result,period){
  const {days}=specs[period];
  const selected={},scores={};
  for(const task of tasks){
    scores[task]=Object.fromEntries(designs.map(k=>[k,summary(result.predicted,task,k,days)]));
    selected[task]=choose(scores[task],days);
  }
  return {period,selected,scores,audit:result.audit,predictionSha256:result.predictionSha256};
}

export const costs={standard:{feeBps:10},double:{feeBps:20},slippage:{feeBps:10,slipBps:20}};
function rollup(ledger,spy,swing){
  if(ledger.status!=='complete')return {status:ledger.status,ticker:ledger.ticker,date:ledger.date,signal:ledger.signal};
  const {summary}=statistics(ledger,spy);
  const {netPct,maxDrawdownPct,cagrPct,sharpe,trades,winPct,expectancyPct,turnoverPct}=summary;
  const o={status:ledger.status,rounds:ledger.rounds.length,from:ledger.daily[0].date,to:ledger.daily.at(-1).date,
    netPct,maxDrawdownPct,cagrPct,sharpe,trades,winPct,expectancyPct,turnoverPct};
  if(swing)o.plan=planStats(ledger);
  return o;
}

function portfolios(data,schedules,task,days){
  const out={};
  for(const [name,cost] of Object.entries(costs)){
    const spy=simulate(data,schedules.base,days,{...cost,strategy:'spy'});
    const policy={...cost,strategy:task==='swing'?'swing':'ridge'};
    if(spy.status!=='complete')throw Error('Unexpected benchmark gap');
    out[name]={};
    for(const [key,calendar] of [['base',schedules.base],['candidate',schedules[task]]]){
      const ledger=simulate(data,calendar,days,policy);
      out[name][key]=rollup(ledger,spy,task==='swing');
    }
    out[name].spy=rollup(spy,spy,false);
  }
  return out;
}

// A higher terminal balance is not enough. Missing evidence is a veto.
// Expose precise reasons instead of a numeric score or a recommendation.
export function failures(task,record){
  const fail=[];
  const {all,years,portfolios:results}=record;
  const finite=Number.isFinite;
  if(!finite(all.candidateIC)||all.candidateIC<=0)fail.push('IC_NONPOSITIVE');
  if(!finite(all.icChange?.simultaneousLower)||all.icChange.simultaneousLower<=0)fail.push('IC_UNCERTAIN');
  if(!Object.keys(years).length||Object.values(years).some(y=>y.n>0&&
    (!finite(y.candidateIC)||!finite(y.baseIC)||y.candidateIC<y.baseIC)))fail.push('YEAR_IC');
  if(task==='equity'){
    if(![all.candidateMAE,all.baseMAE,all.zeroMAE].every(finite)||
      all.candidateMAE>=Math.min(all.baseMAE,all.zeroMAE))fail.push('MAE');
    const floor=all.maeReduction?.ci95?.[0];
    if(!finite(floor)||floor<=0)fail.push('MAE_UNCERTAIN');
  }
  for(const cost of Object.keys(costs)){
    const {base:a,candidate:b}=results[cost]??{};
    if(![a,b].every(s=>s?.status==='complete'&&[s.rounds,s.netPct,s.maxDrawdownPct].every(finite))||
      a.rounds!==b.rounds||a.from!==b.from||a.to!==b.to){fail.push(cost+':INCOMPLETE');continue}
    if(b.rounds<8)fail.push(cost+':TOO_FEW_ROUNDS');
    if(b.netPct<=Math.max(a.netPct,0))fail.push(cost+':RETURN');
    if(b.maxDrawdownPct>a.maxDrawdownPct)fail.push(cost+':DRAWDOWN');
    if(cost==='standard'&&(![a.sharpe,b.sharpe].every(finite)||b.sharpe<=a.sharpe))fail.push('SHARPE');
  }
  return fail;
}

export function comparison(data,result,period,selected){
  const {days}=specs[period];
  const records={};
  for(const task of tasks){
    const key=selected[task];
    const years=Object.fromEntries(['2025','2026'].map(y=>[y,summary(
      result.predicted.filter(d=>d.date.startsWith(y)),task,key,days)]));
    const all=summary(result.predicted,task,key,days,true);
    const record={design:key,all,years,portfolios:portfolios(data,result.schedules,task,days)};
    const vetoes=failures(task,record);
    records[task]={...record,historicalPass:vetoes.length===0,vetoes,
      forward:{pairedRounds:0,verified:false},deployment:'KEEP_BASELINE'};
  }
  return {period,days,records,audit:result.audit,latest:result.latest,predictionSha256:result.predictionSha256};
}
