// A separate development experiment. No signals, fitting or evaluation
// beyond December 2024. No access to production or business credentials.
import {createHash} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {existsSync,writeFileSync} from 'node:fs';
import {endianness} from 'node:os';
import {pathToFileURL} from 'node:url';
import {resolve} from 'node:path';
import {specs,predict} from '../../horizons/model.mjs';
import {simulate} from '../../performance/execution.mjs';
import {statistics,planStats} from '../../performance/metrics.mjs';
import {provenance,loadPanel,weights,hash,read,root} from '../data.mjs';
import {crossSection,realized,tasks} from '../features.mjs';
import {quarter,pick} from '../walk.mjs';
import {costs,summary} from '../compare.mjs';
import {implementationDigest} from '../shadow.mjs';

const dir=root+'trees/',file=dir+'development.json';
const python=process.env.WZY_STUDY_PYTHON||'python';
const through='2024-12-31';
const seed='H3-S3-dev-20261229';
export function lock(){
  const protocol=hash(read(dir+'PROTOCOL.md'));
  const basis=provenance();
  if(protocol!==read(dir+'PROTOCOL.sha256').split(/\s/)[0]||
    !read(dir+'PROTOCOL.md').includes(basis.data))throw Error('Study inputs changed');
  const code=hash([implementationDigest(),hash(read(dir+'run.mjs')),hash(read(dir+'fit.py'))].join('\n'));
  return {protocol,sourceData:basis.data,weights:basis.weightsSha256,code};
}

// The subprocess never receives label columns for a row being predicted.
// Binary rank vectors stay in memory only. A test getter on y must not fire.
export function block(train,upcoming,days,first,end){
  if(endianness()!=='LE')throw Error('Requires little endian');
  const n=train.length;
  const input=new Float64Array(21*(n+upcoming.length));
  for(let i=0;i<n+upcoming.length;i++){
    const x=i<n?train[i]:upcoming[i-n],offset=21*i;
    if(!Number.isSafeInteger(x.t)||x.t<0||x.B.length!==18||
      x.B.some(v=>!Number.isFinite(v)||Math.abs(v)>1)||
      (i<n?x.t%5!==0||x.t+days+5>=first:x.t<first||x.t>=end))
      throw Error('Rank or time violation');
    input[offset]=x.t;
    input.set(x.B,offset+1);
    input[offset+19]=i<n?x.y.equity:NaN;
    input[offset+20]=i<n?x.y.swing:NaN;
  }
  return Buffer.from(input.buffer);
}

function estimate(train,upcoming,spec,first,end){
  const args=['-B',dir+'fit.py',train.length,first,end,spec.days].map(String);
  const input=block(train,upcoming,spec.days,first,end);
  const output=execFileSync(python,args,{input,windowsHide:true,maxBuffer:12*1024*1024,
    timeout:180000,env:{...process.env,OPENBLAS_NUM_THREADS:'1',OMP_NUM_THREADS:'1',MKL_NUM_THREADS:'1'}});
  const {predictions,version,n,dates}=JSON.parse(output);
  if(n!==train.length||version!=='1.8.0'||predictions.length!==upcoming.length||
    predictions.some(r=>r.length!==2||!r.every(Number.isFinite)))throw Error('Tree validation failed');
  for(let i=0;i<upcoming.length;i++){
    const [equityTree,swingTree]=predictions[i];
    upcoming[i].pred={equityTree,swingTree};
  }
  return {version,n,dates};
}

function portfolios(data,events,days,task){
  const schedule=fn=>events.filter(s=>s.trade).map(s=>({t:s.t,choices:{
    ridge:pick(s.rows,fn),spy:[{ticker:'SPY',sector:'SPY'}]}}));
  const base=schedule(r=>r.h1),candidate=schedule(r=>r.pred[task+'Tree']);
  const out={};
  for(const [name,cost] of Object.entries(costs)){
    const spy=simulate(data,base,days,{...cost,strategy:'spy'});
    if(spy.status!=='complete')throw Error('Missing benchmark');
    const fold=dates=>{
      const ledger=simulate(data,dates,days,{...cost,strategy:task==='equity'?'ridge':'swing'});
      if(ledger.status!=='complete')return {status:'missing'};
      const {netPct,maxDrawdownPct,sharpe,trades,winPct}=statistics(ledger,spy).summary;
      return {status:'complete',rounds:dates.length,netPct,maxDrawdownPct,sharpe,trades,winPct,
        ...(task==='swing'?{plan:planStats(ledger)}:{})};
    };
    out[name]={base:fold(base),candidate:fold(candidate),spyPct:statistics(spy,spy).summary.netPct};
  }
  return out;
}

export function development(data,period){
  const {dates}=data,spec=specs[period],h=spec.days;
  const start=dates.findIndex(d=>d>='2023-01-01');
  if(start<0||dates.at(-1)!==through)throw Error('Development window required');
  const train=[],eligible=[],predicted=[],audit=[];
  const stream=createHash('sha256');
  let pos=0;
  for(let t=spec.lookback-1;t<start;t++)if(t%5===0)
    train.push(...crossSection(data,t,period));
  for(let first=start;first<dates.length;){
    const q=quarter(dates[first]);
    let end=first+1;
    while(end<dates.length&&quarter(dates[end])===q)end++;
    // Seal complete labels only. The five-day embargo remains in effect even
    // when the plan was already canceled or exited during its first week.
    const cutoff=first-6;
    while(pos<train.length&&train[pos].t+h<=cutoff){
      const row=train[pos++];
      row.y=realized(data,row,h,cutoff);
      if(row.y!==null)eligible.push(row);
    }
    const slots=[];
    for(let t=first;t<end;t++){
      const trade=(t-start)%h===0&&t+h<dates.length,sample=t%5===0;
      if(!trade&&!sample)continue;
      const rows=crossSection(data,t,period);
      const date=dates[t],prior=weights[period][date.slice(0,4)];
      for(const row of rows)row.h1=predict(prior,row.A,date).prediction;
      slots.push({date,t,trade,sample,rows});
    }
    const inputs=slots.flatMap(s=>s.rows);
    const meta=estimate(eligible,inputs,spec,first,end);
    const last=eligible.at(-1).t;
    for(const day of slots){
      stream.update(JSON.stringify([day.date,day.rows.map(r=>[r.ticker,r.pred,r.h1])])+'\n');
      predicted.push(day);
      if(day.sample)train.push(...day.rows);
    }
    audit.push({quarter:q,first:dates[first],lastSignal:dates[last],labelEnd:dates[last+h],
      ...meta,predictions:inputs.length});
    console.log(period,q,meta.n,'eligible',inputs.length,'forecasts per task');
    first=end;
  }
  const predictionSha256=stream.digest('hex');
  while(pos<train.length&&train[pos].t+h<dates.length){
    const row=train[pos++];
    row.y=realized(data,row,h,dates.length-1);
  }
  const samples=predicted.filter(s=>s.sample);
  const results={};
  for(const k of tasks){
    const years=Object.fromEntries(['2023','2024'].map(y=>[y,summary(
      samples.filter(s=>s.date.startsWith(y)),k,'Tree',h)]));
    results[k]={all:summary(samples,k,'Tree',h),years,portfolios:portfolios(data,predicted,h,k)};
  }
  return {period,days:h,audit,predictionSha256,results};
}

if(process.argv[1]&&pathToFileURL(resolve(process.argv[1])).href===import.meta.url){
  const mode=process.argv[2];
  if(!['--develop','--verify'].includes(mode)||mode==='--develop'&&existsSync(file))
    throw Error('Development only, use --verify to check the locked result');
  const study=lock(),data=loadPanel(true);
  const periods={};
  for(const key of Object.keys(specs))periods[key]=development(data,key);
  const text=JSON.stringify({schema:1,study:seed,through,lock:study,periods,
    holdoutEvaluated:false,eligibleForDeployment:false},null,2)+'\n';
  if(mode==='--verify'){
    if(read(file)!==text)throw Error('Development replay changed');
    console.log('All 48 development fits and 36 paths matched');
  }else writeFileSync(file,text,{flag:'wx'});
}
