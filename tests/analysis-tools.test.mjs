import test from 'node:test';
import assert from 'node:assert/strict';
import {build} from 'esbuild';

const {outputFiles} = await build({
  entryPoints:['lib/analysis-tools.ts'], bundle:true, write:false, format:'esm', platform:'node',
});
const {
  readTools,visit,togglePin,setReminder,togglePlan,due,latestFor,planFor,comparePlan,
} = await import('data:text/javascript;base64,'+Buffer.from(outputFiles[0].contents).toString('base64'));

// Unit fixtures only. No test observation is bundled with model forecasts.
const day = '2026-12-18';
const choice = {ticker:'NOK', period:'short'};
const levels = {stop:5,buyLow:6,buyHigh:7,tp1:8,tp2:9};
const old = {asOf:'2026-11-30',close:7,prediction:-1,plan:levels};
const now = {asOf:day,close:8,prediction:1,plan:levels};
const saved = {...choice,asOf:old.asOf,close:old.close,levels};
const reminder = {...choice,after:old.asOf,condition:'positive'};
const models = {
  short:{days:15,asOf:day,rows:{NOK:[now,old],CRWV:[old]}},
  medium:{days:63,asOf:day,rows:{NOK:[{...now,prediction:-1}],CRWV:[{...now,plan:null}]}},
  long:{days:252,asOf:day,rows:{}},
};
const empty = {pinned:[],recent:[],reminders:[],plans:[]};

test('Migrate only whitelisted tickers and keep dedicated per-browser analysis storage',()=>{
  const data = JSON.stringify({pinned:['NOK','SPY','CRWV','NOK',42],recent:['unknown','BRK.B'],
    plans:[saved],reminders:[reminder],private:{note:'do not transfer'}});
  assert.deepEqual(readTools(data,true),{...empty,pinned:['NOK','CRWV'],recent:['BRK.B']});
  for (const raw of ['{','null',null,'true','"bad"']) assert.deepEqual(readTools(raw),empty);
  const extras = {...saved,private:'discard',levels:{...levels,bogus:1}};
  const tools = readTools(JSON.stringify({
    plans:[null,'',extras,extras,{...saved,period:'other'},{...saved,asOf:'2026-02-30'},
      {...saved,ticker:'ZZZZ404'},{...saved,ticker:'CRWV',levels:{...levels,stop:9}}],
    reminders:[reminder,reminder,null,42,{...reminder,ticker:'AAPL',after:'2026-12-19'},
      {...reminder,period:'long',condition:'unknown'},{...reminder,ticker:'XSS'}],
  }));
  assert.deepEqual(tools,{...empty,reminders:[reminder],plans:[saved]});
});

test('Recent choices are distinct, limited to eight symbols and independent of favorites',()=>{
  let tools = togglePin(empty,'NOK');
  for (const t of ['NOK','MSFT','AAPL','BRK.B','AMD','NVDA','TSM','MU','CRWV','AMD','__proto__'])
    tools = visit(tools,t);
  assert.deepEqual(tools.recent,['AMD','CRWV','MU','TSM','NVDA','BRK.B','AAPL','MSFT']);
  assert.deepEqual(tools.pinned,['NOK']);
  assert.deepEqual(togglePin(tools,'NOK').pinned,[]);
  assert.equal(togglePin(tools,'SPY'),tools);
  assert.deepEqual(readTools(JSON.stringify(tools)),tools);
});

test('Reminders respect ticker, horizon, publication date and predicted sign',()=>{
  assert.ok(due(models,reminder));
  assert.ok(due(models,{...reminder,condition:'update',after:null}));
  for (const patch of [{ticker:'CRWV'},{period:'long'},{period:'medium'},
    {after:day},{condition:'negative'}])
    assert.equal(due(models,{...reminder,...patch}),false);
  assert.ok(due(models,{...reminder,period:'medium',condition:'negative'}));
  assert.equal(latestFor(models,{...choice,ticker:'CRWV'}),null);
  let tools = setReminder(empty,choice,reminder);
  assert.equal(setReminder(tools,choice,{...reminder,period:'long'}),tools);
  const next = {...reminder,after:day,condition:'update'};
  tools = setReminder(tools,choice,next);
  assert.deepEqual(tools.reminders,[next]);
  assert.deepEqual(setReminder(tools,choice,null),empty);
});

test('Only the selected canonical model row can supply levels, never another ticker or period',()=>{
  assert.equal(planFor(models,choice,null),null);
  assert.equal(planFor(models,{...choice,ticker:'CRWV'},now),null);
  assert.equal(planFor(models,{...choice,period:'medium'},now),null);
  assert.equal(planFor(models,{ticker:'CRWV',period:'medium'},models.medium.rows.CRWV[0]),null);
  assert.deepEqual(planFor(models,choice,old),saved);
  const tracked = togglePlan(empty,saved);
  assert.deepEqual(tracked.plans,[saved]);
  assert.deepEqual(togglePlan(tracked,saved),empty);
  assert.equal(togglePlan(empty,{...saved,levels:{...levels,tp1:levels.tp2}}),empty);
});

test('Plans compare later closes only within the selected holding window on a consistent basis',()=>{
  assert.match(comparePlan(models,saved),/達第一目標/);
  assert.match(comparePlan(models,planFor(models,choice,now)),/等待/);
  assert.match(comparePlan(models,{...saved,close:1}),/基準已改變/);
  assert.match(comparePlan(models,{...saved,levels:{...levels,tp1:7.9}}),/不符/);
  assert.match(comparePlan(models,{...saved,ticker:'CRWV'}),/資料不足/);
  assert.match(comparePlan(models,{...saved,asOf:'2026-10-30'}),/超出快照/);
  const sample = {...old,asOf:'2026-09-30'};
  const series = {...models.short,rows:{NOK:[now,sample]}};
  assert.match(comparePlan({...models,short:series},{...saved,asOf:sample.asOf}),/已超過 15 個交易日/);
});
