import listings from '../../lib/listings.json' with {type:'json'};

// IDs link to related ETF charts. Sector returns use the WzyTrade universe.
export const sectors = {
  XLK:'資訊科技', XLC:'通訊服務', XLY:'非必需消費', XLP:'必需消費', XLE:'能源',
  XLF:'金融', XLV:'醫療保健', XLI:'工業', XLB:'原物料', XLRE:'房地產', XLU:'公用事業',
};

// Descriptive only. The cohort is selected at the end of the window and
// must never feed the model, backtest or a historical portfolio decision.
export function grossReturns(dates, bars) {
  if (bars.length!==dates.length ||
      !bars.every((b,i)=>b?.date===dates[i] && Number.isFinite(b.close) && b.close>0))
    return null;
  return bars.slice(1).map((b,i)=>b.close/bars[i].close);
}

function compound(id,name,returns) {
  const members=returns.filter(Boolean);
  if (!members.length) throw Error('No complete series for '+id);
  const values=[100];
  let index=100;
  for (let i=0; i<members[0].length; i++) {
    index*=members.reduce((sum,row)=>sum+row[i],0)/members.length;
    if (!Number.isFinite(index) || index<=0) throw Error('Invalid index for '+id);
    values.push(Number(index.toFixed(6)));
  }
  return {id,name,count:members.length,total:returns.length,values};
}

export function indexSeries(id,name,dates,histories) {
  return compound(id,name,histories.map(bars=>grossReturns(dates,bars)));
}

export function marketTrends(dates,returns) {
  const groups=new Map(Object.values(sectors).map(name=>[name,[]]));
  for (const {ticker,sector} of listings) groups.get(sector).push(returns[ticker]);
  if (!returns.SPY || [...groups.values()].some(rows=>!rows.some(Boolean))) return null;
  return {dates,series:[
    compound('SPY','標普 500（SPY）',[returns.SPY]),
    compound('all','全股票池',listings.map(({ticker})=>returns[ticker])),
    ...Object.entries(sectors).map(([id,name])=>compound(id,name,groups.get(name))),
  ]};
}
