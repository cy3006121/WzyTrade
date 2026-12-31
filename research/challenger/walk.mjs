import {createHash} from 'node:crypto';
import {specs,predict} from '../horizons/model.mjs';
import {crossSection,realized,tasks,designs} from './features.mjs';
import {fit,forecast,checkFit,embargo} from './ridge.mjs';
import {weights,sectors,hash} from './data.mjs';

export const quarter=date=>date.slice(0,4)+'Q'+Math.ceil(Number(date.slice(5,7))/3);
export function pick(rows,score){
  return rows.filter(r=>Number.isFinite(score(r))&&score(r)>0)
    .sort((a,b)=>score(b)-score(a)||a.ticker.localeCompare(b.ticker,'en'))
    .slice(0,10).map(r=>({ticker:r.ticker,levels:r.levels,sector:sectors.get(r.ticker)}));
}

// Fit only at a quarter boundary. A development run cannot observe any
// 2025 data, and the comparison run cannot choose a design.
export function walk(data,period,selected=null){
  const dev=selected===null,{dates}=data,spec=specs[period];
  const start=dates.findIndex(d=>d>=(dev?'2023-01-01':'2025-01-01'));
  if(start<0||dev&&dates.at(-1)>='2025'||!dev&&tasks.some(k=>!designs.includes(selected[k])))
    throw Error('Invalid study boundary');
  const forecasts=createHash('sha256');
  const train=[],predicted=[],audit=[],schedules={base:[],equity:[],swing:[]};
  const variants=k=>dev?designs:[selected[k]];
  let cursor=0,models,fold,latest;
  // Settlement happens only after forecasts were materialized and hashed.
  function settle(seal){
    while(cursor<train.length&&train[cursor].t+spec.days<=seal){
      const row=train[cursor++];
      row.y=realized(data,row,spec.days,seal);
    }
  }
  for(let t=0;t<dates.length;t++){
    const date=dates[t],q=quarter(date);
    if(t>=start&&q!==fold){
      fold=q;
      settle(t-1-embargo);
      const evidence={quarter:q,first:date,models:{}};
      models={};
      for(const task of tasks){
        models[task]={};
        for(const variant of variants(task)){
          const m=fit(train.slice(0,cursor),dates,t,period,task,variant);
          checkFit(m,dates,period,task,t);
          models[task][variant]=m;
          evidence.models[task+variant]={training:m.n,lastSignal:m.lastSignal,
            labelEnd:m.trainedThrough,modelSha256:hash(JSON.stringify(m))};
        }
      }
      audit.push(evidence);
    }
    const sample=t%5===0;
    const rebalance=!dev&&t>=start&&(t-start)%spec.days===0&&t+spec.days<dates.length;
    const final=!dev&&t===dates.length-1;
    if(t<spec.lookback-1||!sample&&!rebalance&&!final)continue;
    const rows=crossSection(data,t,period);
    if(t>=start){
      const h1=weights[period][date.slice(0,4)];
      const saved=[];
      for(const row of rows){
        row.h1=predict(h1,row.A,date).prediction;
        row.pred={};
        for(const task of tasks)for(const variant of variants(task)){
          row.pred[task+variant]=forecast(models[task][variant],row,date);
        }
        saved.push([row.ticker,row.h1,row.pred]);
      }
      forecasts.update(JSON.stringify([date,saved])+'\n');
      if(sample)predicted.push({date,t,rows});
      if(rebalance){
        const common={spy:[{ticker:'SPY',sector:'SPY'}]};
        for(const task of Object.keys(schedules)){
          const ranked=pick(rows,task==='base'?r=>r.h1:r=>r.pred[task+selected[task]]);
          schedules[task].push({t,choices:{...common,ridge:ranked}});
        }
      }
      if(final)latest={date,coverage:rows.length,plans:rows.filter(r=>r.levels).length,
        forecastSha256:hash(JSON.stringify(saved))};
    }
    if(sample)train.push(...rows);
  }
  const predictionSha256=forecasts.digest('hex');
  settle(dates.length-1);
  return {predicted,schedules,audit,latest,models,predictionSha256};
}
