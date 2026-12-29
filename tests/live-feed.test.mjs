import test from 'node:test';
import assert from 'node:assert/strict';
import {build} from 'esbuild';
import {groupQuotes} from '../scripts/quotes.mjs';
import trends from '../lib/market-trends.json' with {type:'json'};
import scope from '../lib/watch-scope.json' with {type:'json'};

const {outputFiles}=await build({
  stdin:{resolveDir:process.cwd(),contents:`
    export * from './lib/live-feed';
    export * from './lib/horizon-data';
    export * from './lib/analysis-tools';
    export * from './lib/public-feed';
  `},
  bundle:true,write:false,format:'esm',platform:'node',
});
const {marketUrl,closeUrl,parseMarket,parseClose,marketDay,marketTime,publishedHorizons,horizons,
  observeDirections,due,planFor,comparePlan,readTools,tvFrame}=
  await import('data:text/javascript;base64,'+Buffer.from(outputFiles[0].contents).toString('base64'));

const now=Date.parse('2026-12-29T06:00:00Z');
const asOf='2026-12-28';
const at=asOf+'T18:00:00.000Z';
// Contract fixtures only. No network or fabricated production observations.
const market={
  asOf,updatedAt:at,openAt:asOf+'T14:30:00Z',closeAt:asOf+'T21:00:00Z',source:'Test',
  groups:groupQuotes(Object.fromEntries(scope.symbols.map(t=>[t,{price:t==='NOK'?11:9,prev:10,at}]))),
};
function publication() {
  const sessions=[...scope.dates,'2026-12-21','2026-12-22','2026-12-23','2026-12-24',asOf].slice(-253);
  const item={asOf,closeAt:market.closeAt,sessions,source:'Test',horizons:{},trends:{...trends,dates:sessions.slice(-64)}};
  for(const [key,{days,lookback,rows}] of Object.entries(horizons)){
    const members={};
    for(const [ticker,records] of Object.entries(rows)){
      if(ticker==='CRWV'||records[0].asOf!==horizons[key].asOf) continue;
      const {close,...row}=records[0];
      members[ticker]=[{...row,asOf}];
    }
    item.horizons[key]={days,lookback,asOf,rows:members,count:Object.keys(members).length};
  }
  return structuredClone(item);
}

test('市場統計保留真實日期與缺值，過期、未來、名單或家數錯誤不會混入',()=>{
  assert.deepEqual(parseMarket({...market,ignored:1,quotes:{private:1}},now),market);
  assert.equal(marketDay(Date.parse('2027-01-01T04:00:00Z')),'2026-12-31');
  assert.equal(marketTime('2026-07-01T13:30:00Z'),'09:30');
  assert.equal(marketTime('2026-12-28T14:30:00Z'),'09:30');
  for(const patch of [{asOf:'2026-12-27'},{updatedAt:'2026-12-30T18:00:00Z'},{openAt:at,closeAt:at},
    ...[{count:3},{total:616},{flat:-1},{at:'2026-12-24T18:00:00Z'},{at:'2026-12-28T21:00:00Z'}]
      .map(all=>({groups:{...market.groups,all:{...market.groups.all,...all}}}))])
    assert.throws(()=>parseMarket({...market,...patch},now));
});

test('每日推論逐期更新，保留歷史驗證，遺漏當天的代號不能沿用舊預測',()=>{
  const doc=publication();
  doc.horizons.short.backtest={invalid:true};
  const published=parseClose(doc,now);
  assert.deepEqual(parseClose(JSON.parse(JSON.stringify(published)),now),published);
  const latest=publishedHorizons(published);
  for(const [key,item] of Object.entries(latest)){
    assert.equal(item.asOf,asOf);
    assert.equal(item.rows.NOK[0].asOf,asOf);
    assert.equal(item.rows.NOK[0].close,item.rows.NOK[0].plan.buyHigh);
    assert.equal(item.rows.NOK[1],horizons[key].rows.NOK[0]);
    assert.equal(item.backtest,horizons[key].backtest);
    assert.equal(item.validation,horizons[key].validation);
    assert.equal(item.rows.CRWV[0].asOf,horizons[key].asOf);
    assert.equal(due(latest,{period:key,ticker:'CRWV',condition:'update',after:'2026-12-18'}),false);
  }
  for(const change of [
    x=>x.sessions.pop(),x=>x.sessions[1]=x.sessions[0],x=>x.trends.dates.splice(0,1),
    x=>x.horizons.long.rows.NOK[0].trainedThrough=asOf,x=>x.horizons.medium.asOf='2026-12-24',
    x=>x.horizons.long.count=617,x=>x.horizons.short.rows.NOK[0].prediction+=1,
    x=>x.horizons.medium.rows.NOK[0].plan.buyHigh+=0.01,
  ]) {
    const invalid=publication();
    change(invalid);
    assert.throws(()=>parseClose(invalid,now));
  }
  assert.throws(()=>parseClose(doc,Date.parse('2026-12-24T23:59:59Z')));
  assert.throws(()=>parseClose(doc,Date.parse(market.closeAt)+44*60_000));
});

test('跨年保留已讀、反向提醒與計畫。交易日數使用正式日曆，缺值不補',()=>{
  const latest=publishedHorizons(parseClose(publication(),now));
  const choice={ticker:'NOK',period:'short'};
  const saved=planFor(latest,choice,latest.short.rows.NOK[0]);
  const reminder={...choice,condition:'negative',after:'2026-11-30',readThrough:'2026-12-18'};
  const tools=observeDirections({reminders:[reminder],plans:[saved]},latest);
  const recovered=readTools(JSON.stringify(tools));
  assert.equal(recovered.reminders[0].resetAt,asOf);
  assert.deepEqual(recovered.plans,[saved]);
  const next='2027-01-04';
  const sessions=[...latest.short.sessions,'2026-12-29','2026-12-30','2026-12-31',next].slice(-253);
  const updated={...latest.short.rows.NOK[0],asOf:next,prediction:-1};
  const models={...latest,short:{...latest.short,sessions,asOf:next,rows:{NOK:[updated]}}};
  assert.equal(due(models,reminder),false);
  assert.equal(due(models,recovered.reminders[0]),true);
  assert.match(comparePlan(models,saved),/2027-01-04/);
  assert.match(comparePlan({...models,short:{...models.short,sessions:[]}},saved),/交易日曆不足/);
});

test('僅使用固定公開物件及外部行情元件，不提供評級元件',()=>{
  for (const [name,url] of [['market',marketUrl],['close',closeUrl]]) {
    const target=new URL(url);
    assert.equal(target.protocol,'https:');
    assert.equal(target.pathname,'/storage/v1/object/public/wzytrade-live-public/'+name+'.json');
    assert.equal(target.search,'');
  }
  for (const widget of ['single-quote','ticker-tape']) {
    const url=new URL(tvFrame(widget,{},''));
    assert.equal(url.pathname,'/embed-widget/'+widget+'/');
    assert.ok(!url.hash.includes('page-uri'));
  }
  assert.throws(()=>tvFrame('technical-analysis',{},''));
});
