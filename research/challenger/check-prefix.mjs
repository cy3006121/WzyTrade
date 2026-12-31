// Temporal invariance audit only. No alternative model, parameters, metrics
// or trading decisions are chosen here. Discard later data and compare.
import {isDeepStrictEqual as equal} from 'node:util';
import {specs} from '../horizons/model.mjs';
import {hash,readJSON,root,loadPanel} from './data.mjs';
import {walk} from './walk.mjs';

const full=loadPanel();
const development=readJSON(root+'development.json').periods;
const results=readJSON(root+'results.json').periods;
const day='2026-03-31',length=full.dates.indexOf(day)+1;
if(length<500||length>=full.dates.length)throw Error('Unknown audit cutoff');
const truncated={dates:full.dates.slice(0,length),spy:full.spy.slice(0,length),
  pool:new Map([...full.pool].map(([s,bars])=>[s,bars.slice(0,length)]))};
function digest(experiment,days){
  const rows=experiment.predicted.filter(d=>d.t<length);
  const panel=rows.map(d=>[d.date,hash(JSON.stringify(
    d.rows.map(r=>[r.ticker,r.h1,r.pred,r.levels,r.t+days<length?r.y:null])))]);
  const rounds=Object.fromEntries(Object.entries(experiment.schedules)
    .map(([k,list])=>[k,list.filter(s=>s.t+days<length)]));
  return {panel,rounds,audit:experiment.audit.filter(f=>f.first<=day)};
}
function fromFull(key,days){
  const original=walk(full,key,development[key].selected);
  if(original.predictionSha256!==results[key].predictionSha256)
    throw Error('Full run did not reproduce the sealed stream');
  return digest(original,days);
}
for(const [period,{days}] of Object.entries(specs)){
  const expected=fromFull(period,days);
  const early=walk(truncated,period,development[period].selected);
  if(!equal(digest(early,days),expected))throw Error('A future bar changed a historical forecast');
  let pairs=0,pending=0;
  for(const event of early.predicted)for(const r of event.rows){
    pairs++;
    if(event.t+days<length)continue;
    if(r.y!==undefined)throw Error('An unobserved outcome was assigned');
    pending++;
  }
  if(!pairs||!pending||!expected.rounds.base.length)throw Error('Insufficient prefix coverage');
  console.log(period,day,expected.audit.length,'folds,',pairs,'paired scores,',pending,
    'pending,',expected.rounds.base.length,'complete allocations unchanged');
}
