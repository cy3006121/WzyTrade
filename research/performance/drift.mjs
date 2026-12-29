import {observe, outcome, predict, round, years} from '../horizons/model.mjs';

// Rank within a signal day. Tied rows receive the mean of the occupied
// ranks. Each daily correlation gets the same weight in the summary.
function centeredRanks(values) {
  const order=values.map((_,i)=>i).sort((a,b)=>values[a]-values[b]);
  const ranks=[];
  let start=0;
  while (start<order.length) {
    let end=start+1;
    while (end<order.length && values[order[end]]===values[order[start]]) end++;
    const rank=(start+end-order.length)/2;
    for (let i=start;i<end;i++) ranks[order[i]]=rank;
    start=end;
  }
  return ranks;
}

export function dailyIC(rows) {
  if (rows.length<5) return null;
  const x=centeredRanks(rows.map(r=>r.prediction)), y=centeredRanks(rows.map(r=>r.actual));
  const dot=(a,b)=>a.reduce((s,v,i)=>s+v*b[i],0);
  const divisor=Math.sqrt(dot(x,x)*dot(y,y));
  return divisor?dot(x,y)/divisor:null;
}

export function icInterval(ic,days) {
  const n=ic.length, block=Math.ceil(days/5);
  if (n<4*block) return null;
  let seed=271828;
  const means=[];
  for (let i=0;i<2000;i++) {
    let total=0;
    for (let first=0;first<n;first+=block) {
      seed=(Math.imul(1664525,seed)+1013904223)>>>0;
      const start=Math.floor(n*seed/2**32);
      for (let j=0;j<block && first+j<n;j++) total+=ic[(start+j)%n];
    }
    means.push(total/n);
  }
  means.sort((a,b)=>a-b);
  return [round(means[49]),round(means[1949])];
}

function mean(rows,fn=v=>v) {
  return rows.length?round(rows.reduce((s,v)=>s+fn(v),0)/rows.length):null;
}

function deciles(values) {
  const rows=values.toSorted((a,b)=>a.prediction-b.prediction);
  return Array.from({length:10},(_,i)=>{
    const bin=rows.slice(Math.floor(rows.length*i/10),Math.floor(rows.length*(i+1)/10));
    return {n:bin.length,prediction:mean(bin,r=>r.prediction),actual:mean(bin,r=>r.actual)};
  });
}

function check(measured,expected,label) {
  for (const [key,value] of Object.entries(measured)) {
    if (expected[key]!==value) throw Error(label+' differs from H1 '+key);
  }
}

export function modelDrift({dates,pool,spy},models,archive) {
  const validated=[], correlations=[], stats=[];
  for (const year of years) {
    const model=models[year], spec=model.spec;
    let pending=0, missing=0, sessions=0;
    const rows=[], ic=[];
    for (let t=0;t<dates.length;t+=5) {
      if (!dates[t].startsWith(year)) continue;
      const day=[];
      for (const bars of pool.values()) {
        const obs=observe(bars,spy,t,spec);
        if (!obs) continue;
        const {prediction}=predict(model,obs.x,dates[t]);
        if (t+spec.days>=dates.length) { pending++; continue; }
        const actual=outcome(bars,spy,t,spec.days,t+spec.days);
        if (actual===null) { missing++; continue; }
        day.push({prediction,actual});
      }
      if (day.length) sessions++;
      const score=dailyIC(day);
      if (score!==null) ic.push(score);
      rows.push(...day);
    }
    const fold={n:rows.length,pending,missing,sessions,
      mae:mean(rows,r=>Math.abs(r.prediction-r.actual)),
      baselineMae:mean(rows,r=>Math.abs(r.actual)),
      meanDailyIC:mean(ic),
      hitRate:mean(rows,r=>Math.sign(r.prediction)===Math.sign(r.actual)?100:0)};
    check(fold,archive.folds[year],year);
    stats.push({year,...fold});
    if (year<'2026') {
      validated.push(...rows);
      correlations.push(...ic);
    }
  }
  const validationIC=mean(correlations);
  check({n:validated.length,meanDailyIC:validationIC},archive.validation,'Validation');
  const replay=stats.at(-1), replayIC=replay.meanDailyIC;
  const deltaIC=replayIC===null?null:round(replayIC-validationIC);
  const state=replayIC===null?'pending':
    replayIC<0 || deltaIC<-.05 || replay.mae>replay.baselineMae?'watch':'stable';
  return {state,validationIC,replayIC,deltaIC,years:stats,bins:deciles(validated),
    icInterval:icInterval(correlations,models['2023'].spec.days)};
}
