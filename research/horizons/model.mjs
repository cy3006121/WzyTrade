// All inputs are dense calendar slots. A missing bar occupies its own null slot.
import {validBar} from '../../scripts/engine/features.mjs';

export const specs = {
  short:  {days:15,  lookback:100, fast:5,  slow:20,  average:20},
  medium: {days:63,  lookback:150, fast:21, slow:63,  average:50},
  long:   {days:252, lookback:253, fast:63, slow:252, average:200},
};
export const names = s => [
  s.fast+' 日報酬', s.slow+' 日報酬', s.fast+' 日相對 SPY', s.slow+' 日相對 SPY',
  s.average+' 日均線乖離', '日波動率', '最大回撤', '相對成交量', '14 日真實波幅比', '與 SPY 相關性',
];
export const alpha = 4000;
export const round = (v, decimals=6) => {
  if (!Number.isFinite(v)) throw Error('Non-finite result');
  return Number(v.toFixed(decimals));
};
export function align(bars, calendar) {
  const slots = Array(calendar.size).fill(null);
  let previous = -1;
  for (const bar of bars) {
    const at = calendar.get(bar.date);
    if (at === undefined || at <= previous || !validBar(bar)) throw Error('Invalid or unordered bar '+bar.date);
    slots[at] = bar;
    previous = at;
  }
  return slots;
}

// At the close of t. This function must never inspect a slot after t.
export function observe(stock, spy, t, s) {
  const start = t + 1 - s.lookback;
  if (start < 0 || !stock[start] || !spy[start]) return null;
  let peak = stock[start].close, drawdown = 0, prices = 0, volume = 0, tr = 0;
  let a=0, b=0, aa=0, bb=0, ab=0;
  for (let i=start+1; i<=t; i++) {
    const bar = stock[i];
    if (!bar || !spy[i]) return null;
    const prev = stock[i-1].close;
    const u = bar.close/prev-1, v = spy[i].close/spy[i-1].close-1;
    a+=u; b+=v; aa+=u*u; bb+=v*v; ab+=u*v;
    peak = Math.max(peak,bar.close);
    drawdown = Math.max(drawdown,1-bar.close/peak);
    if (i>t-s.average) prices+=bar.close;
    if (i>=t-20 && i<t) volume+=bar.volume;
    if (i>t-14) tr+=Math.max(prev,bar.high)-Math.min(prev,bar.low);
  }
  const close = stock[t].close, n = s.lookback-1;
  const variance = Math.max(0, aa-a*a/n);
  const vol = Math.sqrt(variance/n);
  const denom = Math.sqrt(variance*Math.max(0,bb-b*b/n));
  const ret = (bars,h) => bars[t].close/bars[t-h].close-1;
  const r1 = ret(stock,s.fast), r2 = ret(stock,s.slow);
  const x = [
    r1, r2, r1-ret(spy,s.fast), r2-ret(spy,s.slow), close/(prices/s.average)-1,
    vol, drawdown, stock[t].volume/(volume/20), tr/(14*close), denom ? (ab-a*b/n)/denom : 0,
  ];
  if (!x.every(Number.isFinite)) throw Error('Invalid observation');
  return {x, close, drawdown, volatility:vol*Math.sqrt(252), momentum:ret(stock,20)};
}

// Labels are accessed only after a seal date is supplied. Missing holding days are not imputed.
export function outcome(stock, spy, t, days, through) {
  const end=t+days;
  if (end>through) return null;
  for (let i=t+1; i<=end; i++) if (!stock[i] || !spy[i]) return null;
  return 100*(stock[end].close/stock[t+1].open-spy[end].close/spy[t+1].open);
}

const clip = z => Math.max(-4,Math.min(4,z));
const transform = (x, mean, scale) => x.map((v,i)=>clip((v-mean[i])/scale[i]));
const zeros = n => Array(n).fill(0);

// Solve a small positive definite linear system by Cholesky factorization.
// Only the slopes are penalized. Center the clipped features again for the intercept.
function solve(g, b) {
  const n = b.length;
  for (let i=0; i<n; i++) {
    for (let j=0; j<=i; j++) {
      let entry=g[i][j];
      for (let k=0; k<j; k++) entry-=g[i][k]*g[j][k];
      g[i][j] = i===j ? Math.sqrt(entry) : entry/g[j][j];
    }
    for (let j=0; j<i; j++) b[i]-=g[i][j]*b[j];
    b[i]/=g[i][i];
  }
  for (let i=n-1; i>=0; i--) {
    for (let j=i+1; j<n; j++) b[i]-=g[j][i]*b[j];
    b[i]/=g[i][i];
  }
  if (!b.every(Number.isFinite)) throw Error('Invalid coefficients');
  return b;
}

export function fit(samples, s, dates, first) {
  if (!dates[first]) throw Error('Unknown fold');
  const train = samples.filter(r=>r.t+s.days<first && r.y!==null);
  const n=train.length, p=names(s).length;
  if (n<=p) throw Error('Insufficient training rows');
  let last=-1, target=0;
  const mean=zeros(p), scale=zeros(p);
  for (const {t,x,y} of train) {
    if (t<s.lookback-1 || !Number.isFinite(y) || x.length!==p || !x.every(Number.isFinite))
      throw Error('Invalid training data');
    last=Math.max(last,t);
    target+=y/n;
    for (let j=0; j<p; j++) mean[j]+=x[j]/n;
  }
  for (const {x} of train) for (let j=0; j<p; j++) scale[j]+=(x[j]-mean[j])**2/n;
  for (let j=0; j<p; j++) scale[j]=scale[j]>1e-20 ? Math.sqrt(scale[j]) : 1;
  const g=Array.from({length:p},()=>zeros(p)), rhs=zeros(p), center=zeros(p);
  for (const {x,y} of train) {
    const z=transform(x,mean,scale);
    for (let j=0; j<p; j++) {
      center[j]+=z[j]/n;
      rhs[j]+=z[j]*(y-target);
      for (let k=0; k<=j; k++) g[j][k]+=z[j]*z[k];
    }
  }
  for (let j=0; j<p; j++) {
    for (let k=0; k<=j; k++) g[j][k]-=n*center[j]*center[k];
    g[j][j]+=alpha;
  }
  const weights=solve(g,rhs);
  const intercept=weights.reduce((v,w,i)=>v-center[i]*w,target);
  return {kind:'ridge',spec:s,features:names(s),alpha,n,first:dates[first],lastSignal:dates[last],
    trainedThrough:dates[last+s.days],mean,scale,weights,intercept};
}

function evaluate(model, x, date) {
  if (model.kind!=='ridge' || typeof date!=='string' || date<model.first || !(model.trainedThrough<model.first) ||
      x.length!==model.features.length || !x.every(Number.isFinite)) throw Error('Unsafe inference');
  const z=transform(x,model.mean,model.scale);
  const terms=z.map((v,j)=>v*model.weights[j]);
  const prediction=terms.reduce((sum,term)=>sum+term,model.intercept);
  if (!Number.isFinite(prediction)) throw Error('Non-finite prediction');
  return {prediction,terms};
}

// Backtests are strictly annual. Only the last frozen fit can roll forward
// for live observations. Its original training cutoff remains on every row.
export function predict(model, x, date) {
  if (typeof date!=='string' || date.slice(0,4)!==model.first.slice(0,4)) throw Error('Unsafe inference');
  return evaluate(model,x,date);
}

export function predictLive(model, x, date) {
  if (model.first.slice(0,4)!==years.at(-1)) throw Error('Unsafe inference');
  return evaluate(model,x,date);
}

// Ten inputs for every horizon makes a simple vector-length check insufficient.
// Reject swapped artifacts, invalid normalization and incorrect label cutoffs
// before computing even the first displayed observation.
export const years = ['2023','2024','2025','2026'];
export function validateFits(period, models, dates) {
  const spec=specs[period];
  if (!spec || !models || Object.keys(models).length!==years.length) throw Error('Incomplete model set');
  const features=names(spec);
  for (const year of years) {
    const m=models[year];
    const signal=dates.indexOf(m?.lastSignal);
    const first=dates.findIndex(d=>d.startsWith(year));
    if (!m || m.kind!=='ridge' || m.alpha!==alpha || !Number.isInteger(m.n) || m.n<=features.length ||
        first<0 || m.first!==dates[first] || signal<spec.lookback-1 || signal%5!==0 ||
        signal+spec.days>=first || dates[signal+spec.days]!==m.trainedThrough ||
        !Object.keys(spec).every(k=>m.spec?.[k]===spec[k]) ||
        !Array.isArray(m.features) || m.features.length!==features.length ||
        !features.every((name,i)=>m.features[i]===name) ||
        !Number.isFinite(m.intercept) || ![m.mean,m.scale,m.weights].every(
          vector=>Array.isArray(vector) && vector.length===features.length && vector.every(Number.isFinite)
        ) || m.scale.some(v=>v<=0)) throw Error('Invalid '+period+' model for '+year);
  }
}
