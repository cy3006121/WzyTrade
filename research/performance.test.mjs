import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {order,advance,simulate} from './performance/execution.mjs';
import {statistics,planStats,tradeStats,concentration} from './performance/metrics.mjs';
import {dailyIC,icInterval} from './performance/drift.mjs';
import {makeSchedule} from './performance/study.mjs';
import report from '../lib/performance.json' with {type:'json'};
import frozen from './horizons/results.json' with {type:'json'};
import models from './horizons/models.json' with {type:'json'};
import universe from './universe.json' with {type:'json'};

// Hypothetical candles to exercise order timing. Never used for returns
// published by run.mjs or as a fallback for absent production data.
const levels={buyLow:95,buyHigh:100,stop:85,tp1:110,tp2:120};
const candle=(open,high=open,low=open,close=open)=>({open,high,low,close});
const plan=()=>order({ticker:'TEST',sector:'Example',budget:1000,fee:0,levels});
const near=(x,y,tol=1e-6)=>assert.ok(Math.abs(x-y)<tol,x+' vs '+y);

test('P1 reserves budget, waits until day three inclusive, and never fills an expired or canceled order',()=>{
  const active=plan(), expired=plan(), canceled=plan();
  for (const o of [active,expired]) {
    for (const i of [1,2]) assert.equal(advance(o,candle(111),i,false).cash,0);
  }
  advance(expired,candle(103),3,false);
  assert.equal(expired.status,'expired');
  advance(expired,candle(100),4,false);
  assert.equal(expired.held,0);
  advance(canceled,candle(94,103,85,100),1,false);
  assert.equal(canceled.status,'canceled');
  assert.equal(advance(active,candle(95),3,false).cash,-1000);
  const {cash}=advance(active,candle(99),4,true);
  near(cash,1000*99/95);
  assert.equal(active.held,2);
  assert.equal(active.status,'timeExit');
  const stats=planStats({orders:[active,expired,canceled]});
  assert.equal(stats.planned,3);
  assert.equal(stats.expired,1);
  assert.equal(stats.canceled,1);
});

test('P1 same-day stop wins when order of intraday touches is unknown',()=>{
  const o=plan();
  const day=advance(o,candle(100,128,79,125),1,false);
  assert.deepEqual(day,{cash:-150,mark:0,traded:1850});
  assert.equal(o.status,'stop');
  assert.equal(o.ambiguous,1);
  assert.equal(o.tp1,false);
});

test('P1 delayed intraday entry cannot claim an earlier high, but the close can confirm the first target',()=>{
  const o=plan();
  const first=advance(o,candle(128,129,99,111),1,false);
  assert.equal(first.cash,-450);
  assert.equal(o.tp1,true);
  assert.equal(o.shares,5);
  assert.equal(o.ambiguous,1);
  const next=advance(o,candle(121,125,77,88),2,true);
  assert.equal(next.cash,600);
  assert.equal(o.sold,1150);
  assert.equal(o.status,'tp2');
  assert.equal(o.ambiguous,1);
});

test('P1 gap exits use the observed open for a stop and conservative target fills for a positive gap',()=>{
  const o=plan(), other=plan();
  advance(o,candle(100),1,false);
  advance(o,candle(76,118,60,112),2,false);
  assert.equal(o.sold,760);
  assert.equal(o.gapStop,true);
  advance(other,candle(100),1,false);
  advance(other,candle(111,130,72,96),2,false);
  assert.equal(other.tp1,true);
  assert.equal(other.status,'stop');
  assert.equal(other.ambiguous,1);
  assert.equal(other.sold,975);
});

test('P1 gaps are fatal for an active plan, data after closing is immaterial',()=>{
  const schedule=[{t:0,choices:{ridge:[{ticker:'X',levels}]}}];
  const dates=['t','u','v','w'];
  const pool=new Map([['X',[null,candle(100),null,null]]]);
  const data={dates,pool};
  const policy={strategy:'swing'};
  assert.deepEqual(simulate(data,schedule,3,policy),{status:'missing',ticker:'X',date:'v',signal:'t'});
  pool.set('X',[null,candle(100,102,80),null,null]);
  const ledger=simulate(data,schedule,3,policy);
  assert.equal(ledger.status,'complete');
  assert.equal(ledger.daily.at(-1).equity,ledger.daily[0].equity);
  assert.equal(planStats(ledger).stop,1);
});

test('P1 charges entry and exit costs once, sizes from initial NAV, caps capacity, leaves unused slots in cash',()=>{
  const dates=['s','t'];
  const row={ticker:'X',levels,adv:10_000,sector:'A',price:100};
  const data={dates,pool:new Map([['X',[null,candle(100)]]])};
  const schedule=[{t:0,choices:{ridge:[row]}}];
  const stressed=simulate(data,schedule,1,{capacity:true});
  const {budget,limited,slippage}=stressed.orders[0];
  assert.equal(budget,100);
  assert.equal(limited,true);
  near(slippage,.025);
  near(stressed.daily[0].equity,99_900+100*.999*.975/1.001/1.025);
  const screened=simulate(data,schedule,1,{minAdv:25e6});
  assert.equal(screened.daily[0].equity,100_000);
  assert.equal(screened.orders.length,0);
  const fees=simulate(data,schedule,1,{feeBps:20,slipBps:20});
  near(fees.daily[0].equity,90_000+10_000*(.998/1.002)**2);
});

test('P1 sector caps keep ranking order and reconcile all stocks, sectors and skipped cash',()=>{
  const rows=['X','Y','Z','W'].map((ticker,i)=>({ticker,sector:i===3?'B':'A',adv:30e6}));
  const pool=new Map(rows.map(({ticker},i)=>[ticker,[null,candle(100,150,90,[110,95,150,90][i])]]));
  const data={dates:['s','t'],pool};
  const schedule=[{t:0,choices:{ridge:rows}}];
  const ledger=simulate(data,schedule,1,{maxSector:2,feeBps:0});
  assert.deepEqual(ledger.rounds[0].chosen,['X','Y','W']);
  assert.equal(ledger.rounds[0].equity,99_500);
  const {stocks,sectors,bestTicker}=concentration(ledger);
  assert.equal(bestTicker,'X');
  assert.deepEqual(stocks,[{name:'X',pnl:1000},{name:'Y',pnl:-500},{name:'W',pnl:-1000}]);
  assert.deepEqual(sectors,[{name:'A',pnl:500},{name:'B',pnl:-1000}]);
  assert.equal(simulate(data,schedule,1,{skipSignal:'s'}).daily[0].equity,100_000);
});

test('P1 selection, volatility bands and liquidity remain computable with all future inputs inaccessible',()=>{
  const {dates}=universe;
  const modelsByYear=models.weights.long;
  const t=dates.indexOf(modelsByYear['2023'].first);
  const observed=Array.from({length:t+1},(_,i)=>({...candle(100+i/10),volume:1e6}));
  const prohibit=new Proxy(observed,{get(target,key){
    if (typeof key==='string' && Number(key)>t) throw Error('Read later price');
    return target[key];
  }});
  const selections=makeSchedule({dates:dates.slice(0,t+253),pool:new Map([['X',prohibit]]),spy:prohibit},
    modelsByYear,new Map([['X','A']]));
  assert.equal(selections.length,1);
  const {adv,levels:band}=selections[0].choices.momentum[0];
  near(adv,1e6*(100+(t-9.5)/10));
  assert.ok(band.stop<band.buyHigh);
});

test('P1 drawdowns use daily marks even after month-end recovery and undefined ratios are null',()=>{
  const daily=[['2025-01-02',80],['2025-01-03',90],['2025-01-04',110],['2025-02-01',99]]
    .map(([date,equity])=>({date,equity,traded:0}));
  const ledger={daily,initial:100,orders:[]};
  const {summary}=statistics(ledger,ledger);
  assert.equal(summary.maxDrawdownPct,20);
  assert.equal(summary.drawdownDays,2);
  assert.deepEqual(summary.monthlyPct,[10,-10]);
  assert.deepEqual(summary.equity,[110,99]);
  assert.equal(summary.drawdownPct[1],-10);
  assert.equal(summary.informationRatio,null);
  assert.equal(summary.winPct,null);
  const stats=tradeStats({orders:[{pnl:5,held:1,budget:20},{pnl:-2,held:1,budget:20}]});
  assert.deepEqual(stats,{trades:2,winPct:50,expectancyPct:7.5,profitFactor:2.5,avgWinLoss:2.5});
});

test('P1 rank correlations respect ties and refuse a spurious interval for thin or constant series',()=>{
  const tied=[1,1,2,3,3].map(prediction=>({prediction,actual:-prediction}));
  assert.equal(dailyIC(tied),-1);
  assert.equal(dailyIC(tied.map(r=>({...r,actual:7}))),null);
  assert.equal(icInterval(Array(148).fill(.2),252),null);
  assert.deepEqual(icInterval(Array(12).fill(.2),15),[.2,.2]);
});

test('P1 summary binds frozen H1 inputs and protocol and exports no order book or raw panel',()=>{
  const protocol=readFileSync('research/performance/PROTOCOL.md');
  assert.equal(report.protocolSha256,createHash('sha256').update(protocol).digest('hex'));
  assert.equal(report.protocolSha256,readFileSync('research/performance/PROTOCOL.sha256','utf8').slice(0,64));
  assert.equal(report.dataSha256,frozen.provenance.sha256);
  assert.equal(report.weightsSha256,frozen.weightsSha256);
  assert.equal(report.through,frozen.provenance.through);
  assert.doesNotMatch(JSON.stringify(report),/"(?:open|high|low|close|volume|orders|daily|bars|manifest)":/);
});

for (const [period,p] of Object.entries(report.periods)) {
  test('P1 '+period+' reproduces both H1 fees, monthly paths, sector totals, annual validation and settlement',()=>{
    const h1=frozen.results[period];
    const plan=p.swing;
    for (const [name,summary] of Object.entries(p.strategies)) {
      if (name!=='swing') for (const bps of [10,20]) {
        const s=bps===10?summary:p.stress.find(row=>row.id===name+'20');
        for (const field of ['netPct','maxDrawdownPct','trades']) assert.equal(s[field],h1.portfolio[bps][name][field]);
      }
      const {equity,monthlyPct,drawdownPct,rolling12Pct}=summary;
      for (const a of [equity,monthlyPct,drawdownPct,rolling12Pct]) assert.equal(a.length,p.months.length);
      let capital=report.initial;
      monthlyPct.forEach((v,i)=>{
        capital*=1+v/100;
        near(capital/equity[i],1,2e-6);
        assert.ok(drawdownPct[i]<=0 && drawdownPct[i]>=-summary.maxDrawdownPct);
        if (i<11) assert.equal(rolling12Pct[i],null);
        else near(rolling12Pct[i],100*(equity[i]/(equity[i-12]??report.initial)-1),.003);
      });
      near(equity.at(-1),report.initial*(1+summary.netPct/100),.006);
    }
    assert.equal(plan.expired+plan.canceled+plan.filled,plan.planned);
    assert.equal(plan.stop+plan.timeExit+plan.tp2,plan.filled);
    assert.equal(p.strategies.swing.trades,plan.filled);
    assert.equal(p.stress.length,17);
    assert.equal(p.stress.find(s=>s.id==='liquid').trades+p.concentration.lowLiquidity,p.strategies.ridge.trades);
    near(p.concentration.sectors.reduce((s,c)=>s+c.pnl,0),p.strategies.ridge.equity.at(-1)-report.initial,.065);
    for (const {year,...stats} of p.drift.years)
      for (const [key,value] of Object.entries(stats)) assert.equal(value,h1.folds[year][key]);
    assert.equal(p.drift.validationIC,h1.validation.meanDailyIC);
    assert.equal(p.drift.bins.reduce((s,d)=>s+d.n,0),h1.validation.n);
    assert.equal(p.drift.state,period==='long'?'pending':'watch');
  });
}
