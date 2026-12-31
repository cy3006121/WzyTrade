// Weekly and monthly end-of-window digests. All returns here refer to
// cohorts, not to the user's ledger. Do not compound overlapping positions.
import {specs} from '../../research/horizons/model.mjs';
import {simulate} from '../../research/performance/execution.mjs';
import {planStats,tradeStats} from '../../research/performance/metrics.mjs';
import {basis,keys} from './paired.mjs';

export function weekOf(d){
  const date=new Date(d+'T00:00:00Z');
  date.setUTCDate(date.getUTCDate()-((date.getUTCDay()+6)%7));
  return date.toISOString().slice(0,10);
}
export function planCohort(original,p,data,doc,open){
  const days=specs[p].days,t=data.dates.length-1-days,signal=data.dates[t];
  if(!original)return {signal,status:'pending'};
  if(!(original.revision===1&&original.asOf===signal&&Date.parse(original.publishedAt)<Date.parse(open)&&
    original.version?.weightsSha256===doc.version?.weightsSha256))return {signal,status:'unverified'};
  const selected=Object.entries(original.horizons[p].rows).filter(([,r])=>r[0].prediction>0)
    .sort((a,b)=>b[1][0].prediction-a[1][0].prediction||a[0].localeCompare(b[0],'en')).slice(0,10);
  const choices={ridge:[],spy:[{ticker:'SPY'}]};
  for(const [ticker,[r]] of selected){
    const levels=basis(doc,ticker,r.plan,signal,data.pool.get(ticker)?.[t]);
    if(levels===undefined)return {signal,status:'incomplete'};
    choices.ridge.push({ticker,levels});
  }
  const ledger=simulate(data,[{t,choices}],days,{strategy:'swing',feeBps:10});
  const spy=simulate(data,[{t,choices}],days,{strategy:'spy',feeBps:10});
  if([ledger,spy].some(x=>x.status!=='complete'))return {signal,status:'incomplete'};
  const {planned,filled,stop,tp2,timeExit}=planStats(ledger);
  return {signal,status:'settled',planned,filled,stop,tp2,timeExit,win:tradeStats(ledger).winPct,
    net:ledger.rounds[0].netPct,spy:spy.rounds[0].netPct};
}

const avg=(rows,fn)=>rows.length?rows.reduce((s,r)=>s+fn(r),0)/rows.length:null;
function windowStats(history){
  const periods={};
  for(const p of keys){
    const values=history.map(x=>x.results[p]);
    const plans=values.filter(r=>r.plan.status==='settled').map(r=>r.plan);
    const scores=values.filter(r=>r.n>0);
    const n=scores.reduce((v,s)=>v+s.n,0);
    const mean=k=>n?scores.reduce((v,s)=>v+s.n*s[k],0)/n:null;
    periods[p]={n,mae:mean('mae'),zero:mean('zero'),hit:mean('hit'),
      ic:avg(scores.filter(x=>Number.isFinite(x.ic)),s=>s.ic),
      missing:values.reduce((v,s)=>v+s.missing,0),unverified:values.filter(x=>['incomplete','unverified'].includes(x.plan.status)).length,
      cohorts:plans.length,meanPlanNet:avg(plans,x=>x.net),meanSpyNet:avg(plans,x=>x.spy),
      filled:plans.reduce((v,x)=>v+x.filled,0),planned:plans.reduce((v,x)=>v+x.planned,0)};
  }
  return {from:history[0].day,to:history.at(-1).day,sessions:history.length,periods};
}
export function digestWindows(history,doc,forward,plans,nextDay){
  if(!nextDay||nextDay<=doc.asOf||forward.asOf!==doc.asOf)throw Error('Report dates');
  const day=doc.asOf,results={};
  for(const p of keys){
    const last=forward.periods[p].latest;
    const valid=last?.exit===day&&last.status==='settled'&&last.n>0;
    results[p]={n:valid?last.n:0,missing:last?.exit===day?last.missing:0,hit:valid?last.hitRate:null,
      ic:valid?last.ic:null,mae:valid?last.mae:null,zero:valid?last.baselineMae:null,
      plan:plans[p]??{status:'pending'}};
  }
  const list=[...history.filter(r=>r.day<day),{day,results}].slice(-28);
  const windows={};
  for(const [key,period] of [['week',weekOf],['month',s=>s.slice(0,7)]]){
    const name=period(day);
    const stats=windowStats(list.filter(x=>period(x.day)===name));
    windows[key]={...stats,name,final:period(nextDay)!==name};
  }
  return {list,windows};
}

// Keep a bounded index of completed periods in the daily summary. The
// immutable per-period file remains the full archive, including decisions.
export function previousWindows(last,day){
  const archive={};
  for(const key of ['week','month']){
    const latest=last?.windows?.[key];
    const items=last?.archive?.[key]??[];
    archive[key]=latest?.final&&latest.to<day
      ?[latest,...items.filter(r=>r.to<latest.from)].slice(0,12):items;
  }
  return archive;
}

export async function publishReport(store,summary){
  const {asOf,windows}=summary;
  const current=await store.read('performance.json');
  if(current?.asOf>asOf||current?.asOf===asOf&&(current.revision>summary.revision||
     current.revision===summary.revision&&current.input!==summary.input))throw Error('Report regression');
  for(const [period,values] of Object.entries(windows)){
    if(!values.final)continue;
    const path='reports/'+period+'/'+values.name+'.json';
    const old=await store.read(path);
    if(!old)await store.write(path,{schema:1,asOf,period,values,decisions:summary.decisions},{once:true});
    else if(old.asOf!==asOf||old.period!==period||JSON.stringify(old.values)!==JSON.stringify(values))
      throw Error('Conflicting report');
  }
  // If a model switch is requested, the public head must already match the
  // signal's date, original input and successful end-of-day calculation.
  await store.write('performance.json',summary);
}
