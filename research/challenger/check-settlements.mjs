// Offline equivalence only. Reuse the frozen chronological choices, never
// tune or report fresh performance on the already replayed holdout period.
import {isDeepStrictEqual as equal} from 'node:util';
import {specs} from '../horizons/model.mjs';
import {readJSON,root,loadPanel} from './data.mjs';
import {walk} from './walk.mjs';
import {pairedOutcomes} from './maturity.mjs';
import {costs,summary} from './compare.mjs';
import {tasks} from './features.mjs';
import {simulate} from '../performance/execution.mjs';
import {statistics} from '../performance/metrics.mjs';

const frozen=readJSON(root+'results.json'),dev=readJSON(root+'development.json');
const data=loadPanel(),{dates,pool,spy}=data;
for(const [key,{days}] of Object.entries(specs)){
  const selected=dev.periods[key].selected;
  const replay=walk(data,key,selected);
  if(replay.predictionSha256!==frozen.periods[key].predictionSha256)
    throw Error('The sealed forecast stream changed');
  const last=replay.predicted.findLast(s=>s.t+days<dates.length);
  const {t,rows}=last,exit=t+days,start=exit-252;
  const values=rows.map(r=>({ticker:r.ticker,baseline:r.h1,equity:r.pred['equity'+selected.equity],
    swing:r.pred['swing'+selected.swing],levels:r.levels}));
  const signal={day:dates[t],entry:dates[t+1],maturity:{[key]:dates[exit]},values:{[key]:values}};
  // The entire historical archive is on one split-adjusted basis.
  const slice=bars=>bars.slice(start,exit+1);
  const portion={dates:slice(dates),spy:slice(spy),pool:new Map()};
  const actions={};
  for(const [symbol,bars] of pool){
    portion.pool.set(symbol,slice(bars));
    actions[symbol]=[];
  }
  const observed=pairedOutcomes(key,signal,portion,actions);
  for(const task of tasks){
    const desired=summary([last],task,selected[task],days);
    if(!equal(observed[task].all,desired))throw Error('Paired label mismatch '+key+' '+task);
    for(const [scenario,cost] of Object.entries(costs)){
      for(const variant of ['base','candidate']){
        const value=r=>variant==='base'?r.h1:r.pred[task+selected[task]];
        const ridge=rows.filter(r=>value(r)>0).sort((a,b)=>value(b)-value(a)||a.ticker.localeCompare(b.ticker,'en'))
          .slice(0,10).map(({ticker,levels})=>({ticker,levels}));
        const schedule=[{t,choices:{ridge,spy:[{ticker:'SPY'}]}}];
        const reference=simulate(data,schedule,days,{...cost,strategy:'spy'});
        const ledger=simulate(data,schedule,days,{...cost,strategy:task==='swing'?'swing':'ridge'});
        const expected=statistics(ledger,reference).summary;
        const actual=observed[task].paths[scenario][variant];
        for(const k of ['netPct','maxDrawdownPct','trades','winPct'])
          if(expected[k]!==actual[k])throw Error('Path mismatch '+key+' '+task+' '+variant+' '+scenario+' '+k);
      }
    }
  }
  console.log(key,signal.day,'to',dates[exit],rows.length,'paired predictions and 12 settlement paths matched');
}
