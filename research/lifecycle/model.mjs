// H4 and S4 share observable inputs, but labels, coefficients and error
// calibration are separate. No I/O. This is also the cloud training engine.
import {specs} from '../horizons/model.mjs';
import {crossSection,rankUnit,tasks} from '../challenger/features.mjs';
import listings from '../../lib/listings.json' with {type:'json'};

export const V='HS4-20261231',width=27,lag=5;
const sectorOf=new Map(listings.map(s=>[s.ticker,s.sector]));
const clamp=x=>Math.min(1,Math.max(-1,x));
const finite=Number.isFinite;
const input=x=>Array.isArray(x)&&x.length===width&&x.every(v=>finite(v)&&Math.abs(v)<=1.000001);
export const quarter=d=>d.slice(0,4)+'Q'+Math.ceil(Number(d.slice(5,7))/3);
export const quantile=(sample,q)=>sample.length?sample.slice().sort((a,b)=>a-b)[Math.floor(q*(sample.length-1))]:null;

export function context(data,t){
  const {spy}=data;
  let sum=0,ss=0;
  for(let i=t-19;i<=t;i++){
    const r=spy[i].close/spy[i-1].close-1;
    sum+=r;ss+=r*r;
  }
  const vol=Math.sqrt(Math.max(0,ss/20-(sum/20)**2)*252);
  const trend=spy[t].close/spy[t-63].close-1;
  const ret20=spy[t].close/spy[t-20].close-1;
  return {regime:(trend>=0?'up':'down')+(vol>=.25?'High':'Calm'),vol,trend,ret20};
}

export function panel(data,t,period){
  const rows=crossSection(data,t,period);
  if(!rows.length)return rows;
  const {vol,trend,regime,ret20}=context(data,t),groups=new Map();
  let positive=0;
  for(const r of rows){
    const stock=data.pool.get(r.ticker);
    r.sector=sectorOf.get(r.ticker);
    if(!r.sector)throw Error('Unrecognized industry');
    r.price=stock[t].close;
    r.adv=0;
    for(let i=t-19;i<=t;i++)r.adv+=stock[i].volume*stock[i].close/20;
    r.ret=r.price/stock[t-20].close-1;
    const g=groups.get(r.sector)??{sum:0,count:0,rising:0};
    g.sum+=r.ret;g.count++;g.rising+=+(r.ret>0);
    positive+=+(r.ret>0);
    groups.set(r.sector,g);
  }
  const peers=rows.map(r=>{
    const g=groups.get(r.sector);
    return g.count>1?(g.sum-r.ret)/(g.count-1):ret20;
  });
  const leadership=rankUnit(peers.map(v=>v-ret20)),relative=rankUnit(rows.map((r,i)=>r.ret-peers[i]));
  const trendX=clamp(trend/.15),volX=clamp(vol/.25-1);
  for(const [i,r] of rows.entries()){
    const g=groups.get(r.sector);
    const breadth=g.count>1?2*(g.rising-+(r.ret>0))/(g.count-1)-1:0;
    r.x=[...r.B,leadership[i],relative[i],breadth,trendX,volX,2*positive/rows.length-1,
      trendX*r.B[3],volX*r.B[15],leadership[i]*r.B[16]];
    r.regime=regime;
    r.vol=r.A[5]*Math.sqrt(252);
    r.liquid=r.price>=5&&r.adv>=25e6&&r.vol<=1;
    if(!input(r.x))throw Error('Unexpected features');
  }
  return rows;
}

const vector=()=>Array(width).fill(0);
export function empty(period){
  if(!Object.hasOwn(specs,period))throw Error('Period');
  const target=()=>({sy:0,xy:vector(),errors:[]});
  return {version:V,period,n:0,dates:0,lastSignal:null,labelEnd:null,sx:vector(),xx:Array.from({length:width},vector),
    equity:target(),swing:target()};
}

// The labels may come only from a sealed horizon. All valid names have
// equal weight within a day. No later date can be merged before this one.
export function update(state,rows,signal,end,cutoff){
  const h=specs[state.period]?.days;
  if(state.version!==V||!h||!signal||!(end>signal&&end<=cutoff)||state.lastSignal&&signal<=state.lastSignal||
    state.labelEnd&&end<=state.labelEnd)throw Error('Out of order or unsealed labels');
  const valid=rows.filter(r=>r.y!=null);
  if(!valid.length)return false;
  if(new Set(valid.map(r=>r.ticker)).size!==valid.length||valid.some(r=>!input(r.x)||!tasks.every(k=>finite(r.y[k]))))
    throw Error('Invalid batch');
  const w=1/valid.length,limit=10*Math.sqrt(h);
  for(const r of valid){
    const {x}=r;
    for(let j=0;j<width;j++){
      const z=w*x[j];
      state.sx[j]+=z;
      const v=state.xx[j];
      for(let k=0;k<=j;k++)v[k]+=z*x[k];
    }
    for(const k of tasks){
      const obj=state[k],y=w*Math.max(-limit,Math.min(limit,r.y[k]));
      obj.sy+=y;
      for(let j=0;j<width;j++)obj.xy[j]+=x[j]*y;
    }
  }
  for(const k of tasks){
    const errors=valid.filter(r=>finite(r.pred?.[k+'V4'])).map(r=>Math.abs(r.y[k]-r.pred[k+'V4']));
    if(errors.length){
      if(errors.length!==valid.length)throw Error('Partial calibration sample');
      state[k].errors.push(quantile(errors,.8));
      if(state[k].errors.length>100)state[k].errors.shift();
    }
  }
  state.n+=valid.length;
  state.dates++;
  state.lastSignal=signal;
  state.labelEnd=end;
  return true;
}

export function solve(state,k,asOf){
  const n=state.dates,b=state[k];
  if(state.version!==V||!tasks.includes(k)||n<10||state.n<=width||!(state.labelEnd<asOf))throw Error('Unsafe fit');
  const g=state.xx.map(r=>r.slice()),beta=b.xy.slice();
  for(let i=0;i<width;i++){
    beta[i]-=state.sx[i]*b.sy/n;
    for(let j=0;j<=i;j++){
      let v=g[i][j]-state.sx[i]*state.sx[j]/n+(i===j ? .10*n : 0);
      for(let a=0;a<j;a++)v-=g[i][a]*g[j][a];
      if(i===j&&!(v>0))throw Error('Invalid covariance');
      g[i][j]=i===j?Math.sqrt(v):v/g[j][j];
    }
    for(let j=0;j<i;j++)beta[i]-=g[i][j]*beta[j];
    beta[i]/=g[i][i];
  }
  for(let i=width-1;i>=0;i--){
    for(let j=i+1;j<width;j++)beta[i]-=g[j][i]*beta[j];
    beta[i]/=g[i][i];
  }
  const intercept=(b.sy-beta.reduce((v,x,j)=>v+x*state.sx[j],0))/n;
  if(![intercept,...beta,...b.errors].every(finite))throw Error('Invalid parameters');
  return {period:state.period,task:k,intercept,beta,asOf,through:state.labelEnd,n:state.n,dates:n,
    calibration:b.errors.length,band:b.errors.length>=20?quantile(b.errors,.5):null};
}

export function score(model,x,date){
  if(!input(x)||!(model.through<model.asOf&&model.asOf<=date)||model.beta.length!==width)throw Error('Invalid forecast origin');
  const y=model.intercept+x.reduce((v,t,i)=>v+t*model.beta[i],0);
  if(!finite(y))throw Error('Non-finite score');
  return y;
}
export function paired(state,date){
  return Object.fromEntries(tasks.map(k=>[k,solve(state,k,date)]));
}
export function classify(row,k,model){
  if(!row.liquid)return 'RISK';
  if(!finite(model.band)||model.band<0)return 'UNCALIBRATED';
  const y=row.pred[k+'V4'];
  if(!finite(y)||y<=0)return 'NON_POSITIVE';
  return y>model.band/4?'ELIGIBLE':'LOW_CONVICTION';
}
export function select(rows,k,model){
  const sectors=new Map(),chosen=[];
  const key=k+'V4';
  for(const row of rows.filter(r=>classify(r,k,model)==='ELIGIBLE')
    .sort((a,b)=>b.pred[key]-a.pred[key]||a.ticker.localeCompare(b.ticker,'en'))){
    const n=sectors.get(row.sector)??0;
    if(n>=2)continue;
    sectors.set(row.sector,n+1);
    chosen.push({ticker:row.ticker,sector:row.sector,levels:row.levels});
    if(chosen.length===10)break;
  }
  return chosen;
}
