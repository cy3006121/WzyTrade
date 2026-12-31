// Research only. No trading, public storage or production model changes.
import {readFileSync,writeFileSync,mkdirSync,renameSync} from 'node:fs';
import {join} from 'node:path';
import {isDeepStrictEqual as equal} from 'node:util';
import {align,predictLive,round,specs} from '../horizons/model.mjs';
import {inferClose,symbols} from '../horizons/live.mjs';
import {firstSession} from '../horizons/bar-policy.mjs';
import universe from '../universe.json' with {type:'json'};
import {tasks,crossSection} from './features.mjs';
import {checkFit,forecast} from './ridge.mjs';
import {hash,readJSON,root,provenance,weights} from './data.mjs';

export const work='scratchpad/h2/';
const periods=Object.keys(specs);
const iso=t=>new Date(t).toISOString();
const digest=o=>hash(JSON.stringify(o));

// This list mirrors the sealed study without importing its CLI. Verify the
// implementation even when testing against a checkout with no private data.
export function implementationDigest(){
  const parts=['data.mjs','features.mjs','ridge.mjs','walk.mjs','compare.mjs','run.mjs',
    '../horizons/model.mjs','../horizons/snapshot.mjs','../performance/drift.mjs',
    '../performance/execution.mjs','../performance/metrics.mjs'];
  return hash(parts.map(f=>f+' '+hash(readFileSync(root+f))).join('\n'));
}

export function frozenModels(){
  const report=readJSON(root+'results.json'),dev=readJSON(root+'development.json');
  if(digest(provenance())!==digest(report.inputs)||report.codeSha256!==dev.codeSha256||
    report.codeSha256!==implementationDigest()||
    hash(readFileSync(root+'development.json'))!==report.developmentSha256)
    throw Error('Development or input lock changed');
  const models={};
  for(const p of periods){
    const summary=report.periods[p],last=summary.audit.at(-1);
    const saved=readJSON(work+p+'-last-fit.json');
    models[p]={};
    for(const task of tasks){
      const design=dev.periods[p].selected[task];
      const m=saved[task][design];
      checkFit(m,universe.dates,p,task,universe.dates.indexOf(last.first));
      if(digest(m)!==last.models[task+design].modelSha256||summary.records[task].design!==design)
        throw Error('Unregistered weights');
      models[p][task]=m;
    }
  }
  return models;
}

export function signalWindow(api,time){
  if(!Number.isSafeInteger(time))throw Error('Invalid clock');
  const current=api.clock(time);
  if(current.unknown)throw Error('Exchange calendar expired');
  const day=current.trading,session=api.sessionTimes(day);
  if(!session||time<session.close+60_000)throw Error('Wait for a completed session');
  const dates=[day];
  for(let n=1;n<253;n++){
    const previous=api.preceding(dates[0]);
    if(!previous)throw Error('Missing trading calendar');
    dates.unshift(previous);
  }
  const future=[];
  for(let i=1;i<=400&&future.length<252;i++){
    const d=iso(Date.parse(day)+i*86400000).slice(0,10);
    if(api.isSession(d))future.push(d);
  }
  if(future.length!==252||time>=api.sessionTimes(future[0]).open)throw Error('Outside signal window');
  return {day,dates,close:session.close,nextOpen:api.sessionTimes(future[0]).open,
    entry:future[0],maturity:Object.fromEntries(periods.map(p=>[p,future[specs[p].days-1]]))};
}

// Do not alter a common cross-section by fitting to just those securities
// that will later fill or survive. Enforce an exact benchmark calendar.
export function panel(dates,histories){
  const calendar=new Map(dates.map((d,i)=>[d,i]));
  if(dates.length!==253||calendar.size!==253||dates.some((d,i)=>i>0&&d<=dates[i-1]))
    throw Error('Bad sample dates');
  const allowed=new Set(['SPY',...symbols]);
  if(Object.keys(histories).some(t=>!allowed.has(t)))throw Error('Unregistered symbol');
  const spy=align(histories.SPY??[],calendar);
  if(spy.some(v=>!v))throw Error('Incomplete SPY');
  const pool=new Map(symbols.map(t=>[t,align((histories[t]??[]).filter(b=>b.date>=firstSession(t)),calendar)]));
  return {dates,pool,spy};
}

export function pairedForecast(data,models){
  const t=data.dates.length-1,date=data.dates[t],values={};
  for(const p of periods){
    if(!date.startsWith('2026-')||tasks.some(k=>!models[p][k].first.startsWith('2026-10-')||
      models[p][k].period!==p||models[p][k].task!==k))throw Error('Quarter or task mismatch');
    const rows=crossSection(data,t,p);
    if(rows.length<556)throw Error('Insufficient research coverage '+p);
    values[p]=rows.map(r=>({
      ticker:r.ticker,baseline:predictLive(weights[p]['2026'],r.A,date).prediction,
      equity:forecast(models[p].equity,r,date),swing:forecast(models[p].swing,r,date),levels:r.levels,
    }));
  }
  return values;
}

// A full H1 inference against the same bars must reproduce every eligible
// ticker, plan and displayed score. The unrounded score drives comparisons.
export function reconcileH1(dates,histories,values){
  const ref=inferClose({dates,histories});
  for(const p of periods){
    const out=values[p], {rows,count}=ref.horizons[p];
    if(count!==out.length||new Set(out.map(v=>v.ticker)).size!==count||
      out.some(v=>rows[v.ticker]?.[0]?.prediction!==round(v.baseline)||
        digest(rows[v.ticker][0].plan)!==digest(v.levels)))
      throw Error('Incumbent inference mismatch '+p);
  }
}

export function buildSignal(window,models,histories,fetchedAt){
  if(!Number.isSafeInteger(fetchedAt)||fetchedAt<window.close+60_000||fetchedAt>=window.nextOpen)
    throw Error('Out-of-window issue');
  const {day,dates,entry,maturity}=window;
  if(day!==dates.at(-1)||day<=universe.dates.at(-1))throw Error('Not a forward observation');
  const values=pairedForecast(panel(dates,histories),models);
  reconcileH1(dates,histories,values);
  const issuedAt=Date.now();
  if(issuedAt<fetchedAt||issuedAt>=window.nextOpen)throw Error('Issue deadline passed');
  return {schema:1,version:'H2-S2-2026Q4',day,entry,maturity,fetchedAt:iso(fetchedAt),
    issuedAt:iso(issuedAt),source:'Yahoo Finance',preliminary:fetchedAt<window.close+45*60000,
    studySha256:hash(readFileSync(root+'results.json')),weightsSha256:digest(models),
    inputSha256:digest(['SPY',...symbols].map(t=>[t,digest(histories[t]??[])])),values};
}

export function receipt(signal){
  return {day:signal.day,issuedAt:signal.issuedAt,entry:signal.entry,maturity:signal.maturity,
    preliminary:signal.preliminary,source:signal.source,weightsSha256:signal.weightsSha256,
    studySha256:signal.studySha256,signalSha256:digest(signal),fetchedAt:signal.fetchedAt,
    counts:Object.fromEntries(periods.map(p=>[p,signal.values[p].length]))};
}

// The public record is deliberately a closed schema. Never copy a ticker,
// price, free-form diagnostic, model parameter or extra field into it.
export function verifyReceipt(api,proof){
  const issue=Date.parse(proof?.issuedAt),start=Date.parse(proof?.fetchedAt);
  const validDigest=v=>typeof v==='string'&&/^[0-9a-f]{64}$/.test(v);
  if(!Number.isSafeInteger(start)||!Number.isSafeInteger(issue)||!validDigest(proof?.weightsSha256)||
    !validDigest(proof?.signalSha256))throw Error('Invalid receipt metadata');
  const window=signalWindow(api,issue);
  const counts=Object.fromEntries(periods.map(key=>[key,proof.counts?.[key]]));
  const expected={day:window.day,issuedAt:iso(issue),entry:window.entry,maturity:window.maturity,
    preliminary:start<window.close+45*60000,source:'Yahoo Finance',weightsSha256:proof.weightsSha256,
    studySha256:hash(readFileSync(root+'results.json')),signalSha256:proof.signalSha256,
    fetchedAt:iso(start),counts};
  if(start<window.close+60000||start>issue||issue>=window.nextOpen||
    window.day<=universe.dates.at(-1)||!window.day.startsWith('2026-12-')||
    Object.values(counts).some(n=>!Number.isSafeInteger(n)||n<556||n>617)||!equal(proof,expected))
    throw Error('Invalid receipt schema, counts or time bounds');
  return window;
}

// Create a complete immutable first observation or leave no target file.
// Atomic directory creation claims the date before any writes. A crash
// leaves a locked day, never a partially readable or replaceable forecast.
export function createOnce(folder,day,object){
  if(!/^\d{4}-\d{2}-\d{2}$/.test(day)||day!==object.day)throw Error('Invalid archive key');
  mkdirSync(folder,{recursive:true});
  const key=join(folder,day);
  const bytes=JSON.stringify(object)+'\n';
  mkdirSync(key,{mode:0o700});
  const staged=join(key,'pending.tmp'),file=join(key,'signal.json');
  writeFileSync(staged,bytes,{flag:'wx',mode:0o600,flush:true});
  renameSync(staged,file);
  return file;
}
