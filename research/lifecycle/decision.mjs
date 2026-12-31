// Same thresholds as the historical study. Only realized, time-paired
// observations enter the gate. Keep the incumbent on every missing input.
import {failures,costs,interval} from '../challenger/compare.mjs';
import {specs} from '../horizons/model.mjs';
import {V} from './model.mjs';

const mean=xs=>xs.length&&xs.every(Number.isFinite)?xs.reduce((a,b)=>a+b,0)/xs.length:null;
const finite=Number.isFinite;
const sides=['base','candidate'];

export function extendPath(previous,ledger){
  if(ledger?.status!=='complete'||ledger.rounds?.length!==1||!ledger.daily?.length||
      !finite(ledger.initial)||ledger.initial<=0)throw Error('Cannot merge partial path');
  const {signal,entry,exit}=ledger.rounds[0];
  if(!(entry>signal&&exit>=entry)||previous&&previous.to!==signal||ledger.daily[0].date!==entry||
     ledger.daily.at(-1).date!==exit)throw Error('Overlapping returns');
  const out=previous?{...previous}:{from:entry,rounds:0,days:0,nav:1,peak:1,sum:0,sum2:0,maxDrawdownPct:0,trades:0};
  let last=ledger.initial;
  for(const item of ledger.daily){
    if(!finite(item.equity)||item.equity<=0)throw Error('Bad return');
    const r=item.equity/last-1;
    out.sum+=r;out.sum2+=r*r;out.nav*=1+r;out.days++;
    out.peak=Math.max(out.peak,out.nav);
    out.maxDrawdownPct=Math.max(out.maxDrawdownPct,100*(1-out.nav/out.peak));
    last=item.equity;
  }
  out.to=exit;out.rounds++;
  out.trades+=ledger.orders.filter(x=>x.held>0).length;
  out.netPct=(out.nav-1)*100;
  const variance=(out.sum2-out.sum*out.sum/out.days)/(out.days-1);
  out.sharpe=variance>0?Math.sqrt(252)*(out.sum/out.days)/Math.sqrt(variance):null;
  out.status='complete';
  return out;
}

export function aggregate(log,task,days,compute=false){
  const rows=log.filter(r=>r.n>0);
  const valid=rows.filter(r=>finite(r[task].baseIC)&&finite(r[task].candidateIC));
  const n=rows.reduce((s,r)=>s+r.n,0);
  const weighted=key=>n?rows.reduce((s,r)=>s+r.n*r[task][key],0)/n:null;
  const x={n,sessions:valid.length,missing:log.reduce((s,r)=>s+r.missing,0),
    baseIC:mean(valid.map(r=>r[task].baseIC)),candidateIC:mean(valid.map(r=>r[task].candidateIC)),
    treeIC:mean(rows.map(r=>r[task].treeIC)),treeMAE:weighted('treeMAE'),treeHit:weighted('treeHit'),
    candidateMAE:weighted('candidateMAE'),zeroMAE:weighted('zeroMAE'),baseMAE:task==='equity'?weighted('baseMAE'):null,
    hit:weighted('hit')};
  if(compute&&rows.length===log.length&&valid.length===log.length){
    x.icChange=interval(rows.map(r=>r[task].candidateIC-r[task].baseIC),days);
    if(task==='equity')x.maeReduction=interval(rows.map(r=>r[task].baseMAE-r[task].candidateMAE),days);
  }
  return x;
}

export function forwardRecord(stream,task,period,compute){
  const {days}=specs[period];
  const rows=stream.samples;
  const all=aggregate(rows,task,days,compute);
  const years={};
  for(const y of new Set(rows.map(x=>x.signal.slice(0,4))))
    years[y]=aggregate(rows.filter(x=>x.signal.startsWith(y)),task,days);
  return {all,years,portfolios:stream.paths[task]};
}

// Require complete independent evidence for each task. Weekly/monthly
// summaries and supplemental T3 measurements can never authorize a change.
export function decide({study,period,task,stream,proof,previous=false}){
  const history=study?.periods?.[period]?.records?.[task],vetoes=[];
  let historicallyEligible=false;
  try{
    historicallyEligible=study.contract.version===V&&history.historicalPass===true&&
      history.vetoes?.length===0&&!failures(task,history).length;
  }catch{}
  if(!historicallyEligible)vetoes.push('HISTORY');
  const gates={identity:'IDENTITY',ready:'CURRENT_FIT',acceptance:'LIVE_CHECKS',fresh:'FRESH_INPUTS',continuity:'CONTINUITY'};
  for(const [k,v] of Object.entries(gates))if(proof?.[k]!==true)vetoes.push(v);
  if(stream.incomplete||stream.samples.some(r=>r.missing||!r.n))vetoes.push('INCOMPLETE');
  const paths=stream.paths[task];
  const rounds=paths.standard?.candidate?.rounds??0;
  if(rounds<8)vetoes.push('TOO_FEW_ROUNDS');
  const window=aggregate(stream.samples.slice(-20),task,specs[period].days);
  const drift=window.sessions<20?'pending':window.candidateIC<0||
    window.candidateMAE>window.zeroMAE?'watch':'stable';
  if(drift!=='stable')vetoes.push('DRIFT_'+drift.toUpperCase());
  if(!vetoes.length){
    try{
      if(!Object.keys(costs).every(c=>sides.every(s=>paths[c]?.[s]?.rounds===rounds)))throw Error('Missing cost');
      const record=forwardRecord(stream,task,period,true);
      if(record.all.sessions!==stream.samples.length||record.all.missing||!record.all.n)throw Error('Bad pairs');
      vetoes.push(...failures(task,record));
    }catch{vetoes.push('INVALID_EVIDENCE')}
  }
  const active=vetoes.length===0;
  return {active,action:active?(previous?'CONTINUE':'PROMOTE'):(previous?'ROLLBACK':'KEEP_BASELINE'),
    drift,rounds,vetoes};
}
