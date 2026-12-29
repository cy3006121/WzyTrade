// One private observation at a time. No backfill, no re-ranking after
// seeing the future path, no ability to publish or promote weights.
import {existsSync,readFileSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {isDeepStrictEqual as equal} from 'node:util';
import {pathToFileURL} from 'node:url';
import acceptance from '../../scripts/acceptance.cjs';
import {specs,round} from '../horizons/model.mjs';
import {symbols} from '../horizons/live.mjs';
import {simulate} from '../performance/execution.mjs';
import {statistics,planStats} from '../performance/metrics.mjs';
import {hash,readJSON,root} from './data.mjs';
import {work,createOnce,panel,frozenModels,signalWindow,receipt} from './shadow.mjs';
import {gather} from './collect.mjs';
import {realized,tasks} from './features.mjs';
import {pick} from './walk.mjs';
import {costs,summary} from './compare.mjs';

const minute=60000;
const sha=value=>hash(JSON.stringify(value));
const allowed=new Set(symbols);
const levels=['stop','buyLow','buyHigh','tp1','tp2'];
const validPlan=p=>p===null||p&&levels.every((k,i)=>Number.isFinite(p[k])&&p[k]>0&&(!i||p[k]>p[levels[i-1]]));

// Public receipts must already have been independently recorded. Never
// synthesize a new receipt from the private file at settlement to fill gaps.
export function verifyIssue(api,signal,proof,models){
  if(!equal(receipt(signal),proof)||signal.schema!==1||signal.version!=='H2-S2-2026Q4'||
     signal.source!=='Yahoo Finance'||signal.weightsSha256!==sha(models)||
     signal.studySha256!==hash(readFileSync(root+'results.json'))||!/^([a-f0-9]{64})$/.test(signal.inputSha256))
    throw Error('Missing or altered first observation');
  const issue=Date.parse(signal.issuedAt),start=Date.parse(signal.fetchedAt);
  const window=signalWindow(api,issue);
  if(!Number.isSafeInteger(start)||start<window.close+minute||start>issue||issue>=window.nextOpen||
    !/^2026-12-(19|2\d|3[01])$/.test(signal.day)||signal.day!==window.day||signal.entry!==window.entry||
    !equal(signal.maturity,window.maturity)||signal.preliminary!==(start<window.close+45*minute))
    throw Error('Invalid issue window');
  for(const p of Object.keys(specs)){
    const values=signal.values[p];
    if(values.length<556||values.length>617||new Set(values.map(r=>r.ticker)).size!==values.length||
      values.some(r=>!allowed.has(r.ticker)||![r.equity,r.swing,r.baseline].every(Number.isFinite)||!validPlan(r.levels)))
      throw Error('Invalid predictions');
  }
}

export function dueWindow(api,signal,period,now){
  if(!Object.hasOwn(specs,period))throw Error('Unrecognized period');
  const day=signal.maturity[period],session=api.sessionTimes(day);
  if(!session||!Number.isSafeInteger(now)||now<session.close+45*minute)
    throw Error('Not fully matured');
  const window=signalWindow(api,now);
  if(window.day!==day||window.dates.at(-specs[period].days-1)!==signal.day||
    window.dates.at(-specs[period].days)!==signal.entry)
    throw Error('Not the first settlement window');
  return window;
}

function comparable(row,bars,dates,t,events){
  if(!bars?.[t]||!Array.isArray(events))return false;
  let multiple=1,last=dates[t];
  for(const {date,ratio} of events){
    if(date<=dates[t])continue;
    if(date<=last||!dates.includes(date)||!Number.isFinite(ratio)||ratio<=0)return false;
    last=date;
    multiple*=ratio;
  }
  if(!Number.isFinite(multiple)||multiple<=0)return false;
  if(!row.levels)return null;
  // Today's split-adjusted reference must agree with the saved reference
  // to half of the cent originally rounded by H1. Do not rewrite a signal.
  if(Math.abs(row.levels.buyHigh-bars[t].close*multiple)>.005001)return false;
  const plan=Object.fromEntries(levels.map(k=>[k,row.levels[k]/multiple]));
  return validPlan(plan)?plan:false;
}

function totals(ledger,spy,swing){
  if(ledger.status!=='complete')return {status:'missing'};
  const {netPct,maxDrawdownPct,trades,winPct}=statistics(ledger,spy).summary;
  return {status:'complete',netPct,maxDrawdownPct,trades,winPct,
    ...(swing?{plan:planStats(ledger)}:{})};
}

// Pure calculation for one already-matured signal. A missing outcome is
// accounted for, never dropped from the original ranking or turned into zero.
export function pairedOutcomes(period,signal,data,splits){
  const {days}=specs[period],{dates,spy}=data,t=dates.length-1-days;
  if(t<0||dates[t]!==signal.day||dates[t+1]!==signal.entry||
    dates.at(-1)!==signal.maturity[period]||spy.length!==dates.length||spy.slice(t).some(b=>!b))
    throw Error('Unsealed calendar or benchmark');
  const pool=new Map(data.pool);
  const current={dates,pool,spy};
  const rows=signal.values[period].map(r=>{
    const ticker=r.ticker,adjusted=comparable(r,pool.get(ticker),dates,t,splits[ticker]);
    if(adjusted===false)pool.set(ticker,Array(dates.length).fill(null));
    const row={ticker,t,h1:r.baseline,pred:{equityLocked:r.equity,swingLocked:r.swing},
      levels:adjusted===false?r.levels:adjusted};
    row.y=realized(current,row,days,dates.length-1);
    return row;
  });
  const result={};
  for(const task of tasks){
    const all=summary([{rows}],task,'Locked',days);
    const swing=task==='swing',paths={};
    const orders=score=>[{t,choices:{ridge:pick(rows,score),spy:[{ticker:'SPY'}]}}];
    const base=orders(r=>r.h1),candidate=orders(r=>r.pred[task+'Locked']);
    for(const [key,cost] of Object.entries(costs)){
      const policy={...cost,strategy:swing?'swing':'ridge'};
      const reference=simulate(current,base,days,{...cost,strategy:'spy'});
      if(reference.status!=='complete')throw Error('Benchmark incomplete');
      paths[key]={base:totals(simulate(current,base,days,policy),reference,swing),
        candidate:totals(simulate(current,candidate,days,policy),reference,swing),
        spyPct:round(reference.rounds[0].netPct)};
    }
    result[task]={all,paths};
  }
  return result;
}

export async function main(day,period){
  if(!/^2026-12-\d\d$/.test(day)||!Object.hasOwn(specs,period))throw Error('Expected signal date and period');
  const api=await acceptance.contracts();
  const signal=readJSON(join(work,'private-signals',day,'signal.json'));
  const proof=readJSON(join(root,'receipts',day+'.json'));
  if(signal.day!==day)throw Error('Observation date mismatch');
  verifyIssue(api,signal,proof,frozenModels());
  const window=dueWindow(api,signal,period,Date.now());
  const folder=join(work,'private-settlements',period);
  if(existsSync(join(folder,day)))throw Error('Already settled');
  const {histories,splits,begin}=await gather(window);
  const result=pairedOutcomes(period,signal,panel(window.dates,histories),splits);
  const end=Date.now();
  if(begin<window.close+45*minute||end<begin||end>=window.nextOpen)throw Error('Settlement window expired');
  const record={schema:1,day,period,exit:window.day,preliminary:signal.preliminary,
    signalSha256:proof.signalSha256,inputSha256:sha(['SPY',...symbols].map(t=>[t,histories[t]??[],splits[t]??[]])),
    calculatedAt:new Date(end).toISOString(),result,deployment:'KEEP_BASELINE'};
  createOnce(folder,day,record);
  console.log(JSON.stringify(record,null,2));
}

if(process.argv[1]&&pathToFileURL(resolve(process.argv[1])).href===import.meta.url){
  if(process.argv.length!==4)throw Error('Expected signal date and period');
  await main(...process.argv.slice(2));
}
