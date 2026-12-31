import universe from './listings.json';
import {sessionTimes,preceding} from './session-clock';
import type {Holding} from './personal-ledger';

const sectors=new Map(universe.map(r=>[r.ticker,r.sector]));
export type Candle=[number,number,number,number,number|null];
type Metadata={
  schema:1; asOf:string; from:string; sessions:64; revision:number; input:string; source:'Yahoo Finance'; backups?:string[];
};
export type CandleTape=Metadata & {dates:string[];rows:Record<string,(Candle|null)[]>};
export type RiskMatrix=Metadata & {names:string[];vol:number[];pairs:number[]};

function meta(input:Metadata,now:number){
  const s=sessionTimes(input?.asOf);
  if(input?.schema!==1||input.sessions!==64||input.source!=='Yahoo Finance'||!s||s.close+2700000>now||
    !Number.isInteger(input.revision)||input.revision<1||!/^[a-f0-9]{64}$/.test(input.input))throw Error('Invalid analytics');
  if(input.backups!==undefined&&(!Array.isArray(input.backups)||input.backups.some(t=>!sectors.has(t))))throw Error('Unknown fallback');
  const dates=[input.asOf];
  for(let i=0;i<63;i++)dates.unshift(preceding(dates[0]));
  if(!dates[0]||dates[0]!==input.from)throw Error('Inconsistent calendar');
  return dates;
}

export function parseCandles(input:unknown,now=Date.now()){
  const d=input as CandleTape;
  const dates=meta(d,now);
  if(!Array.isArray(d.dates)||d.dates.length!==64||dates.some((v,i)=>v!==d.dates[i])||
    Object.keys(d.rows).length<556)throw Error('Missing candles');
  for(const [t,row] of Object.entries(d.rows)){
    if(!sectors.has(t)||!Array.isArray(row)||row.length!==64||!row.at(-1)||
      row.find(x=>x)?.[3]!==1000)throw Error('Inconsistent base');
    for(const v of row){
      if(v===null)continue;
      if(!Array.isArray(v)||v.length!==5||v.slice(0,4).some(n=>n===null||!Number.isSafeInteger(n)||n<=0)||
        v[1]<Math.max(v[0],v[3])||v[2]>Math.min(v[0],v[3])||
        v[4]!==null&&(!Number.isSafeInteger(v[4])||v[4]<0))throw Error('Invalid candle');
    }
  }
  return d;
}

export function parseMatrix(input:unknown,now=Date.now()){
  const d=input as RiskMatrix;
  meta(d,now);
  const n=d.names?.length;
  if(!Array.isArray(d.names)||n<556||n>617||new Set(d.names).size!==n||d.names.some(t=>!sectors.has(t))||
    !Array.isArray(d.vol)||d.vol.length!==n||d.vol.some(v=>!Number.isFinite(v)||v<=0)||
    !Array.isArray(d.pairs)||d.pairs.length!==(n-1)*n/2||
    d.pairs.some(x=>!Number.isInteger(x)||Math.abs(x)>10000))throw Error('Invalid risk matrix');
  return d;
}

export function rho(matrix:RiskMatrix,i:number,j:number){
  const hi=Math.max(i,j),lo=Math.min(i,j);
  if(!Number.isInteger(lo)||!Number.isInteger(hi)||lo<0||hi>=matrix.names.length)return null;
  return i===j?1:matrix.pairs[hi*(hi-1)/2+lo]/10000;
}

export type ReleaseInfo={asOf:string;revision?:number;input?:string};
export function matchesModel(doc:Metadata,model:ReleaseInfo){
  if(doc.asOf!==model.asOf)return false;
  if(model.revision===undefined&&model.input===undefined)return true;
  return doc.revision===model.revision&&doc.input===model.input;
}

export function exposure(holdings:Holding[],matrix:RiskMatrix|null,date:string,model?:ReleaseInfo){
  const own:{ticker:string;sector:string;value:number;weight:number}[]=[];
  for(const h of holdings){
    if('paused' in h||h.marketValue===null||!Number.isFinite(h.marketValue)||h.marketValue<0)return null;
    if(h.quantity>0)own.push({ticker:h.ticker,sector:sectors.get(h.ticker)??'未分類',value:h.marketValue,weight:0});
  }
  const total=own.reduce((s,h)=>s+h.value,0);
  if(!(total>0&&total<=Number.MAX_SAFE_INTEGER))return null;
  const buckets=new Map<string,number>();
  let hhi=0;
  for(const h of own){
    h.weight=h.value/total;
    hhi+=h.weight**2;
    buckets.set(h.sector,(buckets.get(h.sector)??0)+h.weight);
  }
  own.sort((a,b)=>b.weight-a.weight||a.ticker.localeCompare(b.ticker));
  const groups=Array.from(buckets,([name,weight])=>({name,weight})).sort((a,b)=>b.weight-a.weight);
  const available=matrix?.asOf===date&&(!model||matchesModel(matrix,model))?matrix:null;
  const missing=own.filter(h=>!available?.names.includes(h.ticker)).map(h=>h.ticker);
  const pairs:{a:string;b:string;correlation:number}[]=[];
  let volatility=null,diversification=null;
  if(available&&!missing.length){
    const indexes=own.map(h=>available.names.indexOf(h.ticker));
    let variance=0,standalone=0;
    for(let i=0;i<own.length;i++){
      const x=own[i].weight*available.vol[indexes[i]];
      standalone+=x;
      variance+=x*x;
      for(let j=0;j<i;j++){
        const r=rho(available,indexes[i],indexes[j])!;
        const y=own[j].weight*available.vol[indexes[j]];
        variance+=2*x*y*r;
        pairs.push({a:own[j].ticker,b:own[i].ticker,correlation:r});
      }
    }
    // The coefficients have four decimals. Reject inconsistent negative
    // portfolio variance instead of presenting a spurious risk estimate.
    if(Number.isFinite(variance)&&variance>=0){
      volatility=Math.sqrt(variance);
      if(volatility>0)diversification=standalone/volatility;
    }
    pairs.sort((a,b)=>b.correlation-a.correlation);
  }
  return {own,groups,hhi,effective:1/hhi,volatility,diversification,missing,pairs:pairs.slice(0,10)};
}
