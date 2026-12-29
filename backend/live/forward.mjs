// Only the first archived prediction, actually released before the next
// session opened, may enter this ledger. Never recreate a missing forecast.
import {outcome} from '../../research/horizons/model.mjs';

const horizons={short:15,medium:63,long:252};
const mean=a=>a.length?a.reduce((n,v)=>n+v,0)/a.length:null;
const round=n=>n===null?null:Math.round(n*1e6)/1e6;
function ranks(a){
  const sorted=a.map((v,i)=>({v,i})).sort((a,b)=>a.v-b.v);
  const out=[];
  for(let i=0,j;i<a.length;i=j){
    j=i+1;
    while(j<a.length&&sorted[i].v===sorted[j].v)j++;
    for(let k=i;k<j;k++)out[sorted[k].i]=(i+j-a.length)/2;
  }
  return out;
}
function rankIC(points){
  if(points.length<5)return null;
  const x=ranks(points.map(p=>p.prediction)),y=ranks(points.map(p=>p.actual));
  const dot=(a,b)=>a.reduce((s,v,i)=>s+v*b[i],0);
  const denom=Math.sqrt(dot(x,x)*dot(y,y));
  return denom?round(dot(x,y)/denom):null;
}
function aggregate(measurements){
  const available=measurements.filter(m=>m.n>0);
  const n=available.reduce((t,m)=>t+m.n,0);
  const weighted=k=>n?round(available.reduce((t,m)=>t+m.n*m[k],0)/n):null;
  return {sessions:available.length,n,missing:measurements.reduce((n,m)=>n+m.missing,0),
    late:measurements.filter(m=>m.status==='late').length,
    unavailable:measurements.filter(m=>m.status==='unavailable').length,
    mae:weighted('mae'),baselineMae:weighted('baselineMae'),hitRate:weighted('hitRate'),
    ic:round(mean(available.map(m=>m.ic).filter(Number.isFinite)))};
}

export function forwardStats(log) {
  // Deliberately monitor fixed windows, never refit or choose a model here.
  const last=log.findLast(m=>m.status==='settled');
  const cohort=last?log.filter(m=>m.status!=='settled'||m.weightsSha256===last.weightsSha256&&m.model===last.model):log;
  const complete=cohort.filter(m=>m.n>0);
  const recent=aggregate(complete.slice(-20)), previous=aggregate(complete.slice(-40,-20));
  const drift=recent.sessions<20?'pending':recent.mae>recent.baselineMae||
    (recent.ic!==null&&recent.ic<0)?'watch':'stable';
  return {...aggregate(cohort),drift,recent,previous,latest:log.at(-1)??null,
    model:last?.model??null,weightsSha256:last?.weightsSha256??null};
}

export async function settle({doc,histories,readClose,readState,openAt}) {
  const {sessions:dates,asOf}=doc;
  if(dates?.length!==253||dates.at(-1)!==asOf||dates.some((d,i)=>i&&d<=dates[i-1]))
    throw Error('Invalid settlement window');
  const prior=await readState();
  if(prior&&(prior.schema!==1||!prior.periods||prior.asOf>asOf))throw Error('Forward state mismatch');
  const periods={},summary={},details={};
  const aligned=new Map();
  function bars(ticker){
    if(!aligned.has(ticker)){
      const lookup=new Map((histories[ticker]??[]).map(b=>[b.date,b]));
      aligned.set(ticker,dates.map(d=>lookup.get(d)));
    }
    return aligned.get(ticker);
  }
  for(const [key,days] of Object.entries(horizons)){
    const t=dates.length-1-days,signal=dates[t],entry=dates[t+1];
    const log=[...(prior?.periods[key]??[])];
    if(log.at(-1)?.exit!==asOf){
      const archived=await readClose(signal);
      const series=archived?.horizons?.[key];
      const open=archived?Date.parse(await openAt(entry)):NaN;
      const pub=Date.parse(archived?.publishedAt);
      const close=Date.parse(archived?.closeAt);
      const eligible=archived?.asOf===signal&&series?.days===days&&series.asOf===signal&&
        archived.revision===1&&archived.version?.weightsSha256&&archived.version?.model&&
        Number.isFinite(open)&&Number.isFinite(close)&&pub>=close+45*60_000&&pub<open;
      const points=[];
      const status=!archived?'unavailable':eligible?'settled':'late';
      let missing=0;
      if(eligible){
        for(const [ticker,rows] of Object.entries(series.rows)){
          const row=rows[0];
          if(row?.asOf!==signal||!row.trainedThrough||row.trainedThrough>=signal||
            !Number.isFinite(row.prediction))throw Error('Unaligned prediction');
          const actual=outcome(bars(ticker),bars('SPY'),t,days,dates.length-1);
          if(!Number.isFinite(actual)){missing++; continue}
          points.push({ticker,prediction:row.prediction,actual:round(actual),error:round(row.prediction-actual)});
        }
      }
      const avg=f=>round(mean(points.map(f)));
      const record={signal,entry,exit:asOf,status,model:archived?.version?.model??null,
        weightsSha256:archived?.version?.weightsSha256??null,
        n:points.length,missing,mae:avg(p=>Math.abs(p.error)),baselineMae:avg(p=>Math.abs(p.actual)),
        hitRate:avg(p=>Math.sign(p.prediction)===Math.sign(p.actual)?100:0),ic:rankIC(points)};
      log.push(record);
      details[key]={...record,version:archived?.version??null,points};
    }
    // Individual outcomes are independently archived by settlement day.
    periods[key]=log.slice(-252);
    summary[key]=forwardStats(periods[key]);
  }
  return {state:{schema:1,asOf,periods},
    report:{schema:1,asOf,periods:summary},
    outcomes:Object.keys(details).length?{schema:1,asOf,periods:details}:null};
}
