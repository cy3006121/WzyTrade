import {names, specs} from '../horizons/model.mjs';
import {tasks,designs,extra} from './features.mjs';

export const embargo=5;
const clamp=(x,lo,hi)=>Math.max(lo,Math.min(hi,x));
const z=(v,m,s)=>clamp((v-m)/s,-4,4);
const finite=values=>values.every(Number.isFinite);
export function columns(period,design){
  const base=names(specs[period]);
  return design==='A'?base:base.concat(extra).map(k=>'rank:'+k);
}

// Cholesky solve of the centered normal equations for penalized slopes.
// Never regularize the intercept or assume the clipped variables are centered.
function solve(g,b){
  const p=b.length;
  for(let i=0;i<p;i++){
    for(let j=0;j<=i;j++){
      let v=g[i][j];
      for(let k=0;k<j;k++)v-=g[i][k]*g[j][k];
      if(j===i&&!(v>0))throw Error('Singular design');
      g[i][j]=j===i?Math.sqrt(v):v/g[j][j];
    }
    for(let k=0;k<i;k++)b[i]-=g[i][k]*b[k];
    b[i]/=g[i][i];
  }
  for(let i=p-1;i>=0;i--){
    for(let k=i+1;k<p;k++)b[i]-=g[k][i]*b[k];
    b[i]/=g[i][i];
  }
  if(!finite(b))throw Error('Invalid coefficients');
  return Array.from(b);
}

export function fit(rows,dates,first,period,task,design){
  const spec=specs[period];
  if(!spec||!tasks.includes(task)||!designs.includes(design)||!dates[first])throw Error('Unknown model');
  const features=columns(period,design),p=features.length;
  const eligible=rows.filter(row=>row.t+spec.days<first-embargo&&row.y!=null);
  const n=eligible.length;
  if(n<=p)throw Error('Too few training rows');
  const values=new Float64Array(n),mean=new Float64Array(p),scale=new Float64Array(p);
  let last=-1;
  for(let i=0;i<n;i++){
    const row=eligible[i], x=row[design], y=row.y[task];
    if(!Number.isInteger(row.t)||row.t<spec.lookback-1||!finite(x)||x.length!==p||!Number.isFinite(y))
      throw Error('Invalid training row');
    last=Math.max(last,row.t);
    values[i]=y;
    for(let j=0;j<p;j++){
      const d=x[j]-mean[j];
      mean[j]+=d/(i+1);
      scale[j]+=d*(x[j]-mean[j]);
    }
  }
  for(let j=0;j<p;j++)scale[j]=scale[j]>1e-20?Math.sqrt(scale[j]/n):1;
  values.sort();
  const lower=values[Math.floor(.025*(n-1))],upper=values[Math.floor(.975*(n-1))];
  const g=Array.from({length:p},()=>new Float64Array(p));
  const rhs=new Float64Array(p), sums=new Float64Array(p), v=new Float64Array(p);
  let sy=0;
  for(const row of eligible){
    const x=row[design],y=clamp(row.y[task],lower,upper);
    sy+=y;
    for(let j=0;j<p;j++){
      const u=v[j]=z(x[j],mean[j],scale[j]);
      sums[j]+=u;
      rhs[j]+=u*y;
      const gj=g[j];
      for(let k=0;k<=j;k++)gj[k]+=u*v[k];
    }
  }
  const alpha=n*.1;
  for(let j=0;j<p;j++){
    rhs[j]-=sy*sums[j]/n;
    for(let k=0;k<=j;k++)g[j][k]-=sums[j]*sums[k]/n;
    g[j][j]+=alpha;
  }
  const weights=solve(g,rhs);
  const intercept=(sy-weights.reduce((s,w,j)=>s+w*sums[j],0))/n;
  return {period,task,design,features,first:dates[first],n,alpha,embargo,
    lastSignal:dates[last],trainedThrough:dates[last+spec.days],lower,upper,intercept,
    mean:Array.from(mean),scale:Array.from(scale),weights};
}

export function checkFit(model,dates,period,task,first){
  const {design,features,n,mean,scale,weights,intercept,lower,upper}=model;
  const p=columns(period,design),spec=specs[period];
  const last=dates.indexOf(model.lastSignal);
  if(model.period!==period||model.task!==task||!tasks.includes(task)||!designs.includes(design)||
    model.first!==dates[first]||!dates[first]||!Number.isSafeInteger(n)||n<=p.length||
    last<spec.lookback-1||last%5||last+spec.days>=first-embargo||
    dates[last+spec.days]!==model.trainedThrough||model.embargo!==embargo||model.alpha!==n*.1||
    JSON.stringify(features)!==JSON.stringify(p)||!finite([intercept,lower,upper])||lower>upper||
    ![mean,scale,weights].every(a=>Array.isArray(a)&&a.length===p.length&&finite(a))||scale.some(v=>v<=0))
    throw Error('Invalid or unsealed fit');
}

export function forecast(model,row,date){
  const {mean,scale,weights,intercept,design}=model;
  if(!date||date<model.first||model.trainedThrough>=model.first)throw Error('Unsafe date');
  const x=row[design];
  if(x.length!==weights.length)throw Error('Wrong column count');
  let prediction=intercept;
  for(let j=0;j<weights.length;j++)prediction+=weights[j]*z(x[j],mean[j],scale[j]);
  if(!Number.isFinite(prediction))throw Error('Nonfinite forecast');
  return prediction;
}
