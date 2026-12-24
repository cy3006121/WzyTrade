// Training and deployed inference both consume exactly 100 adjacent XNYS closes.
export const LOOKBACK = 100;
export const HORIZON = 17;
export const names = ['rsi14','macd','hist','hist_delta','ma20','ma50','trend',
  'return1','return5','return20','return60','relative5','relative20','volume_ratio',
  'atr_pct','range_pos','high20','low20','volatility','gap','relative_volatility',
  'drawdown60','spy20','spy5','spy_vol'];
const avg = a => a.reduce((s,x)=>s+x,0)/a.length;
function exp(values,n) {
  let s=values[0];
  return values.map(x=>s += (x-s)*2/(n+1));
}
const vol = a => {
  const mu=avg(a);
  return Math.sqrt(avg(a.map(x=>(x-mu)**2)));
};
function wilder(a) {
  let v=avg(a.slice(0,14));
  for(let i=14;i<a.length;i++) v=(13*v+a[i])/14;
  return v;
}
const price = x=>Math.round(x*100)/100;
export const validBar = b=> b && [b.open,b.high,b.low,b.close,b.volume].every(x=>Number.isFinite(x)&&x>0)
  && b.low<=Math.min(b.open,b.close) && b.high>=Math.max(b.open,b.close);
export function marketFeatures(spy) {
  if(spy.length!==LOOKBACK || !spy.every(validBar)) throw Error('SPY_INCOMPLETE');
  const c=spy.at(-1).close;
  return {r20:c/spy.at(-21).close-1,r5:c/spy.at(-6).close-1,
    volatility:vol(spy.slice(-20).map((b,i)=>b.close/spy[i+79].close-1))};
}

export function features(rows,m) {
  if(rows.length!==LOOKBACK || !rows.every(validBar)) return null;
  const closes=rows.map(b=>b.close), b=rows.at(-1), c=b.close;
  const recent=rows.slice(-20);
  const liquidity=avg(recent.map(x=>x.close*x.volume));
  if (c<5 || liquidity<25_000_000) return null;
  const deltas=closes.slice(1).map((v,i)=>v-closes[i]);
  const gain=wilder(deltas.map(x=>Math.max(0,x))), loss=wilder(deltas.map(x=>Math.max(0,-x)));
  const rsi=gain+loss ? 100*gain/(gain+loss) : 50;
  const atr=wilder(rows.slice(1).map((x,i)=>Math.max(x.high,closes[i])-Math.min(x.low,closes[i])));
  if (atr/c<0.005 || atr/c>0.10) return null;
  const slow=exp(closes,26), macd=exp(closes,12).map((v,i)=>v-slow[i]);
  const sig=exp(macd,9), hist=macd.at(-1)-sig.at(-1);
  const ma20=avg(closes.slice(-20)),ma50=avg(closes.slice(-50));
  const ret=n=>c/closes.at(-n-1)-1;
  const ratio=b.volume/avg(rows.slice(-21,-1).map(x=>x.volume));
  const rv=vol(recent.map((x,i)=>x.close/closes[i+79]-1));
  const x=[rsi,macd.at(-1)/atr,hist/atr,(hist-macd.at(-2)+sig.at(-2))/atr,
    (c-ma20)/atr,(c-ma50)/atr,(ma20-ma50)/atr,ret(1),ret(5),ret(20),ret(60),
    ret(5)-m.r5,ret(20)-m.r20,Math.min(10,ratio),atr/c,b.high>b.low?(c-b.low)/(b.high-b.low):0.5,
    (c-Math.max(...recent.map(x=>x.high)))/atr,(c-Math.min(...recent.map(x=>x.low)))/atr,
    rv,b.open/closes.at(-2)-1,rv/Math.max(0.001,m.volatility),c/Math.max(...closes.slice(-60))-1,
    m.r20,m.r5,m.volatility];
  if(x.length!==names.length || !x.every(Number.isFinite)) return null;
  const plan={buy_low:price(c-0.9*atr),buy_high:price(c+0.1*atr),
    stop_loss:price(c-2*atr),tp1:price(c+1.8*atr),tp2:price(c+3*atr)};
  return {x,plan,close:c,atr,rsi,ma20,ma50,ratio,hist,relative20:x[12]};
}
