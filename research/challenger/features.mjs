// Both tasks use the *same* observable cross-section, including stocks
// whose later holding period may have holes. No data from the fill window.
import {observe, outcome, specs} from '../horizons/model.mjs';
import {levels} from '../horizons/snapshot.mjs';
import {order, advance} from '../performance/execution.mjs';

export const tasks=['equity','swing'];
export const designs=['A','B'];
export const extra=['skip5Relative','range20','volRatio20','intraday20','overnight20',
  'downside20','logDollarVolume20','trackingRms20'];

export function rankUnit(values){
  if(!values.length||!values.every(Number.isFinite))throw Error('Invalid rank inputs');
  const sorted=values.map((v,i)=>i).sort((a,b)=>values[a]-values[b]);
  const out=Array(values.length);
  for(let i=0;i<sorted.length;){
    let j=i+1;
    while(j<sorted.length&&values[sorted[j]]===values[sorted[i]])j++;
    const value=(i+j-values.length)/Math.max(1,values.length-1);
    for(let k=i;k<j;k++)out[sorted[k]]=value;
    i=j;
  }
  return out;
}

function descriptor(bars,spy,t,period){
  const spec=specs[period];
  const obs=observe(bars,spy,t,spec);
  if(!obs)return null;
  let hi=-Infinity,lo=Infinity,sum=0,sum2=0,inside=0,gap=0,down=0,dollars=0,tracking=0;
  for(let i=t-19;i<=t;i++){
    const {open,high,low,close,volume}=bars[i];
    const prev=bars[i-1].close, r=close/prev-1;
    hi=Math.max(hi,high);lo=Math.min(lo,low);
    sum+=r;sum2+=r*r;
    inside+=close/open-1;
    gap+=open/prev-1;
    down+=Math.min(0,r)**2;
    dollars+=close*volume;
    tracking+=(r-(spy[i].close/spy[i-1].close-1))**2;
  }
  const start=t+1-spec.lookback;
  const {x,volatility,close}=obs;
  const more=[bars[t-5].close/bars[start].close-spy[t-5].close/spy[start].close,
    hi>lo?(close-lo)/(hi-lo):.5,x[5]?Math.sqrt(Math.max(0,sum2/20-(sum/20)**2))/x[5]:1,
    inside/20,gap/20,Math.sqrt(down/20),Math.log(dollars/20),Math.sqrt(tracking/20)];
  if(!more.every(Number.isFinite))throw Error('Nonfinite feature');
  return {A:x,B:[...x,...more],levels:levels(close,volatility,spec.days)};
}

export function crossSection({pool,spy},t,period){
  const rows=[];
  for(const [ticker,bars] of pool){
    const obs=descriptor(bars,spy,t,period);
    if(obs)rows.push({t,ticker,...obs});
  }
  if(rows.length)for(let col=0;col<rows[0].B.length;col++){
    const ranks=rankUnit(rows.map(row=>row.B[col]));
    for(let i=0;i<rows.length;i++)rows[i].B[col]=ranks[i];
  }
  return rows;
}

// At-risk cash is fixed at signal time. Closing early never shortens the
// embargo. Missing data even AFTER an early exit still voids a training
// label, matching H1's full-window sampling rule.
export function realized(data,row,days,through){
  const {t,ticker}=row;
  if(!Number.isSafeInteger(through)||through<t+days||through>=data.dates.length)
    throw Error('Unsealed result window');
  const stock=data.pool.get(ticker);
  const equity=outcome(stock,data.spy,t,days,through);
  if(equity===null)return null;
  const trade=order({ticker,budget:100,levels:row.levels,fee:.001});
  for(let d=1;d<=days;d++){
    advance(trade,stock[t+d],d,d===days);
    if(!['waiting','holding'].includes(trade.status))break;
  }
  if(trade.shares||['holding','waiting'].includes(trade.status)||!Number.isFinite(trade.pnl))
    throw Error('Open swing label');
  return {equity,swing:trade.pnl};
}
