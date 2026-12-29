// One isolated slot per signal. An unspent or released balance remains cash
// until the next scheduled rebalance. Execution never inspects a later bar.
export const initial = 100_000;

// Undefined levels means market-on-open with fixed horizon. Null means an
// attempted swing plan whose rounded levels were invalid at the signal.
export function order({ticker, sector, budget, levels, fee=0.001, slippage=0}) {
  if (!Number.isFinite(budget) || budget<=0 || ![fee,slippage].every(v=>v>=0 && v<1))
    throw Error('Invalid allocation or execution cost');
  return {ticker, sector, budget, levels, fee, slippage,
    status:levels===null?'canceled':'waiting',
    shares:0, sold:0, pnl:0, tp1:false, ambiguous:0, gapStop:false, held:0};
}

// Process one regular-session candle after the signal. age=1 is t+1.
// Dollars are internal only. Prices, raw orders and bars are never exported.
export function advance(o, bar, age, last) {
  let cash=0, traded=0;
  const flow=()=>({cash,traded,mark:o.shares ? o.shares*bar.close : 0});
  if (o.status!=='waiting' && o.status!=='holding') return flow();
  if (!bar) throw Error('Missing active order price');
  const p=o.levels;
  let touch=false;
  if (o.status==='waiting') {
    let price=bar.open;
    if (p) {
      if (bar.open<p.buyLow) {
        o.status='canceled';
        return flow();
      }
      if (bar.open>p.buyHigh) {
        if (bar.low>p.buyHigh) {
          if (age>=3 || last) o.status='expired';
          return flow();
        }
        touch=true;
        price=p.buyHigh;
      }
    }
    traded=o.budget/(1+o.fee);
    o.shares=traded/(price*(1+o.slippage));
    cash=-o.budget;
    o.status='holding';
  }
  o.held++;
  function sell(price,reason) {
    const partial=reason==='tp1';
    const qty=partial?o.shares/2:o.shares;
    const notional=qty*price*(1-o.slippage);
    const net=notional*(1-o.fee);
    traded+=notional;
    cash+=net;
    o.sold+=net;
    o.shares-=qty;
    if (partial) o.tp1=true;
    else {
      o.status=reason;
      o.pnl=o.sold-o.budget;
    }
  }
  function targets(price) {
    if (!o.tp1 && price>=p.tp1) sell(p.tp1,'tp1');
    if (price>=p.tp2) sell(p.tp2,'tp2');
  }
  if (p) {
    // Opening gap has a known ordering relative to intraday extremes.
    if (o.held>1) {
      if (bar.open<=p.stop) {
        o.gapStop=bar.open<p.stop;
        sell(bar.open,'stop');
        return flow();
      }
      targets(bar.open);
      if (!o.shares) return flow();
    }
    const stopped=bar.low<=p.stop;
    const next=o.tp1?p.tp2:p.tp1;
    if ((stopped && bar.high>=next) ||
        (touch && [p.tp1,p.tp2].some(x=>bar.high>=x && bar.close<x))) o.ambiguous++;
    if (stopped) sell(p.stop,'stop');
    // On a downward touch the day's high can predate entry. The close
    // establishes a lower bound on the highest price *after* the fill.
    else targets(touch?bar.close:bar.high);
  }
  if (last && o.shares) sell(bar.close,'timeExit');
  return flow();
}

function allocate(candidates, capital, policy) {
  const {strategy='ridge',feeBps=10,slipBps=0,maxSector,exclude,capacity}=policy;
  const sectors=new Map(), allocations=[];
  for (const {ticker,sector,adv,price,levels} of candidates) {
    if (ticker===exclude || (policy.minAdv && adv<policy.minAdv) ||
        (policy.minPrice && price<policy.minPrice)) continue;
    const count=sectors.get(sector)??0;
    if (maxSector && count>=maxSector) continue;
    sectors.set(sector,count+1);
    const slot=capital/(strategy==='spy'?1:10);
    const budget=capacity?Math.min(slot,adv*.01):slot;
    const slippage=capacity?Math.min(.03,.25*Math.sqrt(budget/adv)):slipBps/10000;
    const position=order({ticker,sector,budget,slippage,fee:feeBps/10000,
      levels:strategy==='swing'?levels:undefined});
    allocations.push({...position,lowLiquidity:adv<25_000_000,limited:budget<slot});
  }
  return allocations;
}

export function simulate({dates,pool,spy}, schedule, days, policy={}) {
  const strategy=policy.strategy??'ridge';
  const ledger={status:'complete',initial,daily:[],rounds:[],orders:[]};
  let cash=initial;
  for (const {t,choices} of schedule) {
    if (!dates[t+days] || (ledger.daily.length && dates[t]!==ledger.daily.at(-1).date))
      throw Error('Invalid, overlapping or discontinuous rebalance schedule');
    const start=cash;
    const selected=choices[strategy==='swing'?'ridge':strategy];
    const allocated=dates[t]===policy.skipSignal?[]:allocate(selected,start,policy);
    for (let age=1;age<=days;age++) {
      const date=dates[t+age];
      let traded=0, marked=0;
      for (const o of allocated) {
        if (o.status!=='waiting' && o.status!=='holding') continue;
        const bar=(o.ticker==='SPY'?spy:pool.get(o.ticker))[t+age];
        if (!bar) return {status:'missing',ticker:o.ticker,date,signal:dates[t]};
        const flow=advance(o,bar,age,age===days);
        cash+=flow.cash;
        traded+=flow.traded;
        marked+=flow.mark;
      }
      if (cash < -1e-6 || !(cash+marked>0) || !Number.isFinite(cash+marked))
        throw Error('Negative cash or invalid equity');
      ledger.daily.push({date,equity:cash+marked,traded});
    }
    let gains=0;
    for (const o of allocated) {
      if (o.shares || ['holding','waiting'].includes(o.status)) throw Error('Unresolved plan');
      o.points=100*o.pnl/start;
      gains+=o.pnl;
    }
    if (Math.abs(start+gains-cash)>1e-5) throw Error('Failed round reconciliation');
    ledger.rounds.push({signal:dates[t],entry:dates[t+1],exit:dates[t+days],
      chosen:allocated.map(o=>o.ticker),equity:cash,netPct:100*(cash/start-1),
      best:allocated.reduce((best,o)=>best && best.points>=o.points?best:o,null)});
    ledger.orders.push(...allocated);
  }
  return ledger;
}
