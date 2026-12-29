import {selections} from '../horizons/validate.mjs';
import {observe, round} from '../horizons/model.mjs';
import {levels} from '../horizons/snapshot.mjs';
import {simulate} from './execution.mjs';
import {statistics,planStats,concentration} from './metrics.mjs';
import {modelDrift} from './drift.mjs';

// No execution bar participates in screening, volatility or liquidity.
export function makeSchedule(data, models, sectors, offset=0) {
  const {dates,pool,spy}=data;
  const first=dates.indexOf(models['2023'].first), {days}=models['2023'].spec;
  const schedule=[];
  for (let t=first+offset;t+days<dates.length;t+=days) {
    const model=models[dates[t].slice(0,4)];
    const selected=selections(data,model,t);
    const describe=ticker=>{
      const sector=ticker==='SPY'?'SPY':sectors.get(ticker);
      const bars=ticker==='SPY'?spy:pool.get(ticker);
      const obs=observe(bars,spy,t,model.spec);
      if (!sector || !obs) throw Error('Unclassified or unobservable '+ticker);
      const adv=bars.slice(t-19,t+1).reduce((total,b)=>total+b.close*b.volume,0)/20;
      if (!(adv>0)) throw Error('Invalid liquidity');
      return {ticker,sector,adv,price:obs.close,levels:levels(obs.close,obs.volatility,days)};
    };
    const choices=Object.fromEntries(Object.entries(selected).map(([k,v])=>[k,v.map(describe)]));
    schedule.push({t,choices});
  }
  return schedule;
}

function matchArchive(ledger,summary,reference) {
  if (ledger.status!==reference.status || ledger.rounds.length!==reference.rounds.length ||
      summary.netPct!==reference.netPct || summary.maxDrawdownPct!==reference.maxDrawdownPct ||
      summary.trades!==reference.trades) throw Error('P1 differs from H1 totals');
  for (const [i,r] of ledger.rounds.entries()) {
    const archived=reference.rounds[i];
    if (round(r.equity,2)!==archived.equity || r.chosen.join()!==archived.chosen.join() ||
        r.entry!==archived.entry || r.exit!==archived.exit || r.signal!==archived.signal)
      throw Error('P1 differs from H1 at '+r.signal);
  }
}

function requireComplete(ledger) {
  if (ledger.status!=='complete') throw Error('No history for '+ledger.ticker+' on '+ledger.date);
  return ledger;
}

export function study(data,models,sectors,archive) {
  const {days}=models['2023'].spec;
  const schedule=makeSchedule(data,models,sectors);
  const base=strategy=>requireComplete(simulate(data,schedule,days,{strategy}));
  const spy=base('spy'),ridge=base('ridge'),swing=base('swing');
  const attribution=concentration(ridge);
  const methods={ridge,momentum:base('momentum'),spy,swing};
  const strategies={};
  for (const [key,ledger] of Object.entries(methods)) {
    const {summary}=statistics(ledger,spy);
    if (key!=='swing') matchArchive(ledger,summary,archive.portfolio[10][key]);
    strategies[key]=summary;
  }
  const stress=[];
  function scenario(id,label,policy,calendar=schedule) {
    const ledger=simulate(data,calendar,days,policy);
    const {status}=ledger;
    if (status==='missing') {
      const {ticker,date,signal}=ledger;
      stress.push({id,label,status,ticker,date,signal,netPct:null,maxDrawdownPct:null,trades:null});
      return;
    }
    const benchmark=calendar===schedule?spy:
      requireComplete(simulate(data,calendar,days,{strategy:'spy'}));
    const {summary}=statistics(ledger,benchmark);
    if (policy.feeBps===20 && policy.strategy!=='swing')
      matchArchive(ledger,summary,archive.portfolio[20][policy.strategy]);
    const {netPct,maxDrawdownPct,trades}=summary;
    stress.push({id,label,status,netPct,maxDrawdownPct,trades,
      from:ledger.daily[0].date,to:ledger.daily.at(-1).date,rounds:ledger.rounds.length,
      scaled:ledger.orders.filter(o=>o.limited&&o.held).length});
  }
  for (const [strategy,name] of Object.entries({ridge:'Ridge',momentum:'動能',spy:'SPY',swing:'波段'}))
    scenario(strategy+'20',name+' 單邊費用 0.20%',{strategy,feeBps:20});
  scenario('slippage','Ridge 另計單邊滑價 0.20%',{slipBps:20});
  scenario('swingSlippage','波段另計單邊滑價 0.20%',{strategy:'swing',slipBps:20});
  scenario('liquid','20 日均成交額至少 2,500 萬美元',{minAdv:25e6});
  scenario('price','訊號收盤至少 5 美元',{minPrice:5});
  scenario('both','同時限制成交額與價格',{minPrice:5,minAdv:25e6});
  scenario('capacity','Ridge 限均成交額 1% 並計衝擊',{capacity:true});
  scenario('swingCapacity','波段限均成交額 1% 並計衝擊',{strategy:'swing',capacity:true});
  scenario('sector','同產業最多兩檔',{maxSector:2});
  const best=attribution.stocks[0].name;
  scenario('withoutWinner','事後排除累計獲利最高的 '+best,{exclude:best});
  scenario('withoutBestRound','事後排除最佳輪 '+attribution.bestSignal,{skipSignal:attribution.bestSignal});
  for (const part of [1,2,3]) {
    const offset=Math.floor(days*part/4);
    scenario('offset'+part,'首次訊號延後 '+offset+' 個交易日',{},makeSchedule(data,models,sectors,offset));
  }
  return {days,from:spy.daily[0].date,to:spy.daily.at(-1).date,rounds:schedule.length,
    months:statistics(spy,spy).months,strategies,swing:planStats(swing),stress,
    concentration:attribution,drift:modelDrift(data,models,archive)};
}
