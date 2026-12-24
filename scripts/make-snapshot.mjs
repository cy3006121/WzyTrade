/** Reproducible static example. Inputs are seeded bars, never production records. */
import fs from 'node:fs';
import {build} from 'esbuild';
import {panel,selectPlans} from './engine/ranker.mjs';
import {frameFor,predict} from './engine/v2-frame.mjs';
import {candidate} from './engine/v2-weights.mjs';
import {account,allocate,settleDay,fresh,round} from './engine/v2-engine.mjs';
import {rankBlend} from './rank.mjs';
import {stability} from './stability.mjs';
// Only synthetic snapshots enter the browser. Scores available for the ten demo sessions.
const scoresByDay=JSON.parse(fs.readFileSync(new URL('./day-scores.json',import.meta.url)));
const b=await build({stdin:{contents:"export * from './lib/market';export * from './lib/swing'",resolveDir:process.cwd()},bundle:true,write:false,platform:'node',format:'esm'});
const {barsAt,positionAt,latestDate,equities,sessions,tickers,histories,spyBars,performance}=await import('data:text/javascript;base64,'+Buffer.from(b.outputFiles[0].contents).toString('base64'));
const dates=sessions.filter(d=>d<=latestDate);
const series=new Map(Object.entries({...histories,SPY:spyBars}).map(([symbol,bars])=>[symbol,new Map(bars.map(q=>[q.date,q]))]));
const screens=[],candidates=[],research=[],book=fresh(),period=dates.slice(-32);
const labels={'持有中':'ACTIVE','等待進場':'PENDING','觸及止盈 TP1':'HIT_TP1','觸及止盈 TP2':'HIT_TP2','觸及止損':'HIT_SL','15日到期結算':'EXPIRED_15D','未進場作廢':'CANCELLED'};
let selection,ranks,featured;
const position=(p,d)=>positionAt({ticker:p.ticker,date:p.recommendation_date,lower:p.buy_low,upper:p.buy_high,tp1:p.tp1,tp2:p.tp2,stop:p.stop_loss},d);
for(const day of period){
 const range=dates.slice(dates.indexOf(day)-99,dates.indexOf(day)+1);
 const short=panel(range,series),blocked=new Set(candidates.filter(p=>!position(p,day).endDate).map(p=>p.ticker));
 const {plans,summary}=selectPlans(short,blocked);
 const entries=plans.map(({ticker,model_details,...p},i)=>({id:day+'-'+ticker,ticker,selection_rank:i+1,...p,model_details:day===latestDate?model_details:null,next_earnings_date:equities[ticker].earnings,recommendation_date:day}));
 if(day===latestDate){
  summary.source='固定模擬行情';const m=summary.model;summary.model={algorithm:m.algorithm,lookback:m.lookback,features:m.features,costPct:m.costPct,fit:m.fit,test:m.test,holdout:m.holdout,momentum20:m.momentum20};
  selection={session_date:day,selected:plans.length,model_version:'短線計畫',summary};
 }
 candidates.push(...entries);
 const frame=frameFor(range,series);
 const events=settleDay(book,day,Object.fromEntries(book.open.map(p=>[p.ticker,series.get(p.ticker).get(day)])));
 const scores=frame.rows.map(r=>predict(r.x,candidate.weights)),{selected,considered,skipped}=allocate(book,frame,scores);
 const orders=book.open.map(p=>({ticker:p.ticker,sector:p.sector,signal:p.signal,rank:p.rank,phase:p.phase,low:p.low,high:p.high,stop:p.firstDay?p.entry:p.stop,tp1:p.tp1,tp2:p.tp2,qty:p.left,entry:p.entry,entryDay:p.entryDay,firstDay:p.firstDay,close:series.get(p.ticker).get(day).close,remaining:p.entry?15-p.held:3-p.wait}));
 research.unshift({session_date:day,model_version:'模擬投組',summary:{regime:frame.regime,account:account(book),orders,selected:selected.length,covered:frame.covered,missing:frame.missing,eligible:frame.rows.length,events,skipped,considered,sessions:1}});
 ranks=rankBlend(frame.rows.map(({ticker,x,sector},i)=>({day,ticker,sector,momentum:x[9],ridge:scores[i],rsi:x[0],vol:x[14],ratio:x[13],close:series.get(ticker).get(day).close})));
 if(day>=dates.at(-10)){
  for(const row of ranks) {
   const samples=scoresByDay[day]?.[row.ticker];
   if(!samples||Math.abs(samples[0]-row.ridge)>1e-10)throw Error('STALE_SCREEN');
   const {retained,votes}=stability(samples,6);
   row.consistent=retained;row.votes=votes;row.directions=samples.slice(1).map(x=>x>0);
  }
  screens.unshift({day,rows:ranks});
 }
}
const pickEvents=[],positions=[];
const picks=candidates.map(p=>{
 const o=position(p,latestDate),status=labels[o.status];positions.push(o);
 if(!status)throw Error('Bad state');
 const event=(session_date,sequence,from_status,to_status,fill_price)=>pickEvents.push({pick_id:p.id,session_date,sequence,from_status,to_status,fill_price});
 if(o.entryDate)event(o.entryDate,1,'PENDING','ACTIVE',o.entry);
 if(o.endDate)event(o.endDate,o.endDate===o.entryDate?2:1,o.entryDate?'ACTIVE':'PENDING',status,o.entryDate?o.price:null);
 const wait=sessions.indexOf(o.entryDate||o.endDate||latestDate)-sessions.indexOf(p.recommendation_date);
 return {...p,entry_date:o.entryDate,entry_price:o.entry,entry_factor:o.entryDate?1:null,end_date:o.endDate,exit_price:o.endDate&&o.entryDate?o.price:null,final_return_pct:o.endDate?o.pnl:null,status,held_sessions:o.holdingDays,wait_sessions:wait,split_factor:1,last_processed_date:o.endDate||latestDate};
});
const stats=performance(positions,latestDate),open=picks.filter(p=>!p.end_date).sort((a,b)=>b.recommendation_date.localeCompare(a.recommendation_date)),closed=picks.filter(p=>p.end_date).sort((a,b)=>b.end_date.localeCompare(a.end_date));
if(picks.some(p=>p.wait_sessions>3||p.held_sessions>15)||new Set(picks.map(p=>p.id)).size!==picks.length)throw Error('Fixture failed audit');
const payload={open,closed,selection,research,pickEvents,stats:{closed_count:stats.total,win_rate:stats.winRate,average_return_pct:stats.average,average_held_sessions:stats.holding},screens:screens.slice(0,10)};
console.log({picks:picks.length,stats,featured:open.filter(p=>p.recommendation_date===latestDate).map(p=>p.ticker),account:research[0].summary.account,regime:research[0].summary.regime.mode,screen:ranks.filter(r=>r.eligible).length});
fs.writeFileSync('lib/snapshot.json',JSON.stringify(payload)+'\n');
