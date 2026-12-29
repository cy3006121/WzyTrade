import {test} from 'node:test';
import assert from 'node:assert/strict';
import {build} from 'esbuild';

const {outputFiles}=await build({
  stdin:{contents:"export * from './lib/personal-ledger'; export * from './lib/analysis-tools';",resolveDir:process.cwd()},
  format:'esm',bundle:true,platform:'node',write:false,
});
const {
  shareRatio,planRatio,adjustPlan,comparePlan,rankedPlans,reminderDay,markRead,observeDirections,
  readTools,readLedger,account,validateChange,
}=await import('data:text/javascript;base64,'+Buffer.from(outputFiles[0].contents).toString('base64'));

// Unit values only, no synthetic quotes are sent to the product or production endpoints.
const [a,b,c,d]=['2026-12-21','2026-12-22','2026-12-23','2026-12-24'];
const basis={asOf:d,sessions:[a,b,c,d],splitVerified:['NOK','CRWV'],splits:{NOK:[{date:b,ratio:2},{date:d,ratio:.25}]}};
const levels={stop:8,buyLow:9,buyHigh:10,tp1:11,tp2:12};
const saved={asOf:a,ticker:'NOK',period:'short',close:10,levels};
const row=(asOf,prediction,close=10)=>({asOf,prediction,close,plan:levels});
const series={...basis,days:15,rows:{NOK:[row(d,-1,22),row(c,1),row(b,-1),row(a,1)]}};
const models={short:series};
test('Reported splits and reverse splits adjust only after their effective sessions',()=>{
  assert.equal(shareRatio(basis,'NOK',a),.5);
  assert.equal(shareRatio(basis,'NOK',b,c),1);
  assert.equal(shareRatio(basis,'NOK',b),.25);
  assert.equal(shareRatio(basis,'NOK',d),1);
  assert.equal(shareRatio(basis,'CRWV',b),1);
  assert.equal(shareRatio(basis,'AMD',b),null);
  assert.equal(shareRatio(basis,'CRWV','2026-12-18'),null);
  assert.equal(shareRatio({...basis,splits:{NOK:[...basis.splits.NOK,{date:b,ratio:2}]}},'NOK',a),null);
  assert.equal(adjustPlan(saved,.5).levels.tp1,22);
  assert.equal(saved.levels.tp1,11);
  assert.match(comparePlan(models,saved),/達第一目標/);
  assert.match(comparePlan({short:{...series,splitVerified:[]}},saved),/基準未確認/);
  assert.match(comparePlan(models,{...saved,levels:{...levels,tp1:11.1}}),/不符/);
  const older={...saved,asOf:'2026-12-16'};
  const full={...basis,sessions:[older.asOf,'2026-12-17','2026-12-18',...basis.sessions],
    splits:{NOK:[{date:'2026-12-17',ratio:3},...basis.splits.NOK]}};
  assert.equal(shareRatio(full,'NOK',older.asOf),1.5);
  assert.equal(planRatio(full,older),.5);
});
test('Plans require a canonical forecast and usable levels for the current date',()=>{
  const short={...series,rows:{...series.rows,AMD:[row(a,200)],CRWV:[row(d,5)],
    TSM:[{...row(d,100),plan:null}],AAPL:[row(d,5)]}};
  assert.deepEqual(rankedPlans({short},'short').map(s=>[s.rank,s.ticker]),[[1,'AAPL'],[2,'CRWV'],[3,'NOK']]);
});
test('Replay catches a missed reversal even after an opposite close, re-arms once and persists',()=>{
  const watch={ticker:'NOK',period:'short',condition:'positive',after:a};
  assert.equal(reminderDay(models,watch),c);
  const empty=readTools(null);
  const saved=readTools(JSON.stringify(observeDirections({...empty,reminders:[watch]},models)));
  const latest={short:{...series,rows:{NOK:[row(d,-1)]}}};
  assert.equal(reminderDay(latest,saved.reminders[0]),c);
  const seen=markRead(saved,models,watch);
  assert.equal(seen.reminders[0].readThrough,c);
  assert.equal(reminderDay(models,seen.reminders[0]),null);
  const reset=observeDirections(seen,latest);
  assert.equal(reset.reminders[0].resetAt,d);
  const next={short:{asOf:'2026-12-28',rows:{NOK:[row('2026-12-28',1)]}}};
  assert.equal(reminderDay(next,seen.reminders[0]),null);
  assert.equal(reminderDay(next,reset.reminders[0]),'2026-12-28');
  const missed={short:{...series,rows:{NOK:[row(c,2)]}}};
  assert.equal(reminderDay(missed,{...watch,condition:'update'}),c);
  const update=observeDirections({...empty,reminders:[{...watch,condition:'update'}]},missed);
  assert.equal(reminderDay({short:{...series,rows:{}}},update.reminders[0]),c);
  assert.equal(reminderDay(models,update.reminders[0]),d);
});
const buy={id:1,ticker:'NOK',date:a,side:'buy',quantity:10,price:10,fee:2};
const more={...buy,id:2,date:b,price:9,fee:0};
const sale={...more,id:3,date:c,side:'sell',price:8,fee:1};
test('Average cost includes fees, splits apply before that day’s trades, chronological replay is stable',()=>{
  const state=account([sale,buy,more],basis,()=>30);
  assert.equal(state.holdings[0].quantity,5);
  assert.equal(state.realized,15);
  assert.equal(state.cost,128);
  assert.equal(state.marketValue,150);
  assert.equal(state.unrealized,22);
  assert.equal(state.realized+state.unrealized,150+79-192);
  const closed=account([buy,more,sale,{...sale,id:4,date:d,quantity:5,price:30}],basis,()=>null);
  assert.equal(closed.realized,36);
  assert.equal(closed.marketValue,0);
  assert.equal(closed.cost,0);
  assert.equal(closed.unrealized,0);
});
test('No valuation when prices/splits are missing. Reject oversells, invalid dates and invalid local records',()=>{
  const missing=account([buy],basis,()=>null);
  assert.equal(missing.marketValue,null);
  assert.equal(missing.unrealized,null);
  assert.equal(missing.cost,102);
  const offline={...basis,splitVerified:[]};
  assert.equal(account([buy],offline,()=>30).realized,null);
  assert.match(validateChange([buy],[buy,sale],offline,sale.id),/拆併股/);
  assert.match(validateChange([buy,sale],[sale],basis,buy.id),/超過/);
  assert.equal(validateChange([buy],[buy,{...sale,quantity:20}],basis,sale.id),null);
  assert.match(validateChange([],[{...buy,date:'2026-12-20'}],basis,buy.id),/交易日/);
  assert.deepEqual(readLedger(null),[]);
  assert.deepEqual(readLedger(JSON.stringify([buy])),[buy]);
  for(const value of ['{','null','[];',JSON.stringify([buy,buy]),JSON.stringify([{...buy,price:-1}])])
    assert.equal(readLedger(value),null);
});
test('Fractional full exits do not leave machine rounding positions or allow short selling',()=>{
  const state=account([{...buy,quantity:.1},{...buy,id:2,quantity:.2},{...sale,date:a,quantity:.3}],basis,()=>null);
  assert.equal(state.holdings[0].quantity,0);
  assert.equal(state.cost,0);
  assert.equal(account([{...buy,quantity:.1},{...sale,date:a,quantity:.10000001}],basis,()=>10).holdings[0].paused,'short');
});
