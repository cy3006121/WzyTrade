import {round} from '../horizons/model.mjs';

const sum=a=>a.reduce((s,v)=>s+v,0);
const mean=a=>sum(a)/a.length;
const divide=(a,b)=>b>0?round(a/b):null;
const pct=(n,d)=>divide(100*n,d);
const sd=a=> {
  if (a.length<2) return 0;
  const mu=mean(a);
  return Math.sqrt(sum(a.map(v=>(v-mu)**2))/(a.length-1));
};
const annualized=a=>divide(mean(a)*Math.sqrt(252),sd(a));

export function tradeStats(ledger) {
  const closed=ledger.orders.filter(o=>o.held);
  const wins=closed.filter(o=>o.pnl>0);
  const losses=closed.filter(o=>o.pnl<0);
  const avg=orders=>orders.length?mean(orders.map(o=>100*o.pnl/o.budget)):null;
  return {
    trades:closed.length,winPct:pct(wins.length,closed.length),
    expectancyPct:closed.length?round(avg(closed)):null,
    profitFactor:divide(sum(wins.map(o=>o.pnl)),-sum(losses.map(o=>o.pnl))),
    avgWinLoss:wins.length && losses.length?divide(avg(wins),-avg(losses)):null,
  };
}

export function planStats(ledger) {
  const {orders}=ledger;
  const count=key=>orders.filter(o=>o.status===key).length;
  const planned=orders.length, filled=orders.filter(o=>o.held).length;
  const expired=count('expired'), canceled=count('canceled');
  const tp1=orders.filter(o=>o.tp1).length, tp2=count('tp2'), stop=count('stop'), timeExit=count('timeExit');
  if (filled+expired+canceled!==planned || stop+tp2+timeExit!==filled || tp1<tp2)
    throw Error('Failed swing plan reconciliation');
  return {
    planned,filled,expired,canceled,stop,tp1,tp2,timeExit,
    ambiguous:sum(orders.map(o=>o.ambiguous)),gapStops:orders.filter(o=>o.gapStop).length,
    avgDays:divide(sum(orders.map(o=>o.held)),filled),
    avgWinLoss:tradeStats(ledger).avgWinLoss,
    fillPct:pct(filled,planned),expiredPct:pct(expired,planned),canceledPct:pct(canceled,planned),
    tp1Pct:pct(tp1,filled),tp2Pct:pct(tp2,filled),stopPct:pct(stop,filled),
  };
}

// Compute risk on all mark-to-market days, including days held in cash.
// Only month-end samples of the paths are shipped to the dashboard.
export function statistics(ledger, benchmark) {
  const {daily,initial}=ledger;
  if (!daily.length || daily.length!==benchmark.daily.length) throw Error('Unaligned benchmark');
  let previous=initial, high=initial, drawdownDays=0, daysBelow=0, worst=0;
  let previousSpy=benchmark.initial, turnover=0, priorMonth=initial;
  const returns=[], active=[], months=[], balances=[];
  const monthlyPct=[], drawdownPct=[], rolling12Pct=[];
  for (const [i,{equity,date,traded}] of daily.entries()) {
    const spy=benchmark.daily[i];
    if (date!==spy.date || (i>0 && date<=daily[i-1].date)) throw Error('Unaligned benchmark');
    const r=equity/previous-1;
    returns.push(r);
    active.push(r-(spy.equity/previousSpy-1));
    previousSpy=spy.equity;
    turnover+=traded/(2*previous);
    previous=equity;
    high=Math.max(high,equity);
    const dd=1-equity/high;
    worst=Math.max(worst,dd);
    daysBelow=dd>0?daysBelow+1:0;
    drawdownDays=Math.max(daysBelow,drawdownDays);
    const month=date.slice(0,7);
    if (daily[i+1]?.date.slice(0,7)!==month) {
      months.push(month);
      monthlyPct.push(round((equity/priorMonth-1)*100));
      priorMonth=equity;
      balances.push(equity);
      drawdownPct.push(round(-100*dd));
      const base=balances.length===12?initial:balances.at(-13);
      rolling12Pct.push(base?round(100*(equity/base-1)):null);
    }
  }
  const growth=previous/initial;
  const annual=growth**(252/returns.length)-1;
  const downside=Math.sqrt(mean(returns.map(r=>Math.min(0,r)**2)));
  return {months,summary:{
    netPct:round(100*(growth-1)),maxDrawdownPct:round(100*worst),
    cagrPct:round(100*annual),sharpe:annualized(returns),
    sortino:divide(mean(returns)*Math.sqrt(252),downside),calmar:divide(annual,worst),
    ...tradeStats(ledger),turnoverPct:round(100*252*turnover/returns.length),
    informationRatio:annualized(active),drawdownDays,
    equity:balances.map(n=>round(n,2)),monthlyPct,drawdownPct,rolling12Pct,
  }};
}

function byContribution(orders,key) {
  return [...Map.groupBy(orders,o=>o[key])].map(([name,group])=>({
    name,pnl:sum(group.map(o=>o.pnl)),
  })).sort((a,b)=>b.pnl-a.pnl||a.name.localeCompare(b.name,'en'));
}

export function concentration(ledger) {
  const {orders,rounds,daily,initial}=ledger;
  const stocks=byContribution(orders,'ticker');
  const sectors=byContribution(orders,'sector');
  for (const list of [stocks,sectors]) {
    if (Math.abs(sum(list.map(row=>row.pnl))-(daily.at(-1).equity-initial))>1e-5)
      throw Error('Failed contribution reconciliation');
  }
  const usd=({name,pnl})=>({name,pnl:round(pnl,2)});
  const best=rounds.reduce((a,b)=>a.netPct>=b.netPct?a:b);
  return {
    bestSignal:best.signal,bestTicker:best.best.ticker,bestRoundPct:round(best.netPct),
    bestContributionPct:round(best.best.points),
    lowLiquidity:orders.filter(o=>o.lowLiquidity).length,
    stocks:stocks.map(usd),sectors:sectors.map(usd),
  };
}
