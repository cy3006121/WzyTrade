// All six models run on identical first-publication input. The working
// panel never goes to storage. Only derived private signals survive.
import {firstSession} from '../../research/horizons/bar-policy.mjs';
import {symbols} from '../../research/horizons/live.mjs';
import {specs,align} from '../../research/horizons/model.mjs';
import {simulate} from '../../research/performance/execution.mjs';
import {tasks,realized} from '../../research/challenger/features.mjs';
import {dailyIC} from '../../research/performance/drift.mjs';
import {costs} from '../../research/challenger/compare.mjs';
import {treeScore} from '../../research/lifecycle/tree-runtime.mjs';
import {panel,select,score,classify,paired,empty,update,quarter,V,lag} from '../../research/lifecycle/model.mjs';
import {extendPath} from '../../research/lifecycle/decision.mjs';
import seed from '../../research/lifecycle/seed.json' with {type:'json'};
import tree from '../../research/lifecycle/t3.json' with {type:'json'};
import {hash} from './publish.mjs';

export const keys=Object.keys(specs);
const clone=v=>JSON.parse(JSON.stringify(v));
const mean=(rows,fn)=>rows.length?rows.reduce((v,r)=>v+fn(r),0)/rows.length:null;
export const first=seed.firstEligible;
export function initialState(){
  return {schema:1,version:V,contract:seed.contract,ordinal:-1,asOf:null,continuity:true,previous:null,
    streams:Object.fromEntries(keys.map(p=>[p,{stats:clone(seed.states[p]),queue:[],fit:null,samples:[],
      paths:{equity:{},swing:{}},incomplete:0,closed:0,prior:{},training:[]}]))};
}

export function aligned(doc,histories){
  const index=new Map(doc.sessions.map((d,i)=>[d,i]));
  if(index.size!==253||doc.sessions.at(-1)!==doc.asOf)throw Error('Window mismatch');
  const pool=new Map(),spy=align(histories.SPY??[],index);
  if(spy.some(b=>!b))throw Error('Missing benchmark');
  // Match historical feature accumulation order, including sector sums.
  for(const ticker of symbols){
    const since=firstSession(ticker);
    if(histories[ticker])pool.set(ticker,align(histories[ticker].filter(b=>b.date>=since),index));
  }
  return {pool,spy,dates:doc.sessions};
}

export function quarterly(stream,dates){
  const date=dates.at(-1);
  if(date<first)throw Error('Before study');
  const cutoff=dates.at(-2-lag);
  if(stream.fit&&quarter(stream.fit.equity.asOf)===quarter(date))return;
  const s=stream.stats;
  for(const delta of stream.queue){
    if(delta.labelEnd>cutoff)continue;
    if(delta.version!==V||delta.period!==s.period||delta.dates!==1||!delta.n||
      delta.lastSignal<=s.lastSignal||delta.labelEnd<=s.labelEnd)throw Error('Duplicate or incompatible update');
    s.n+=delta.n;s.dates++;
    for(let i=0;i<s.sx.length;i++){
      s.sx[i]+=delta.sx[i];
      for(let j=0;j<=i;j++)s.xx[i][j]+=delta.xx[i][j];
    }
    for(const k of tasks){
      s[k].sy+=delta[k].sy;
      for(let i=0;i<s.sx.length;i++)s[k].xy[i]+=delta[k].xy[i];
      s[k].errors=s[k].errors.concat(delta[k].errors).slice(-100);
    }
    s.labelEnd=delta.labelEnd;s.lastSignal=delta.lastSignal;
  }
  stream.queue=stream.queue.filter(x=>x.labelEnd>cutoff);
  if(!cutoff||s.labelEnd>cutoff)throw Error('Training embargo');
  stream.fit=paired(s,date);
  stream.training.push({asOf:date,through:s.labelEnd,cutoff,n:s.n,dates:s.dates});
  stream.training=stream.training.slice(-40);
}

export async function issueDay(state,data,doc,clock){
  const {asOf}=doc, t=data.dates.length-1;
  if(asOf<first||doc.revision!==1||doc.version.weightsSha256!==seed.contract.weights||
     !Number.isSafeInteger(state.ordinal)||state.ordinal<0)throw Error('Not a valid first issue');
  const sample=state.ordinal%5===0;
  const signal={version:V,contract:seed.contract.protocol,asOf,ordinal:state.ordinal,sample,
    input:doc.version.inputSha256,periods:{}};
  const predictions={};
  for(const p of keys){
    const stream=state.streams[p];
    quarterly(stream,data.dates);
    const models=stream.fit;
    const rows=panel(data,t,p),f=doc.horizons[p];
    if(rows.length!==f.count||f.count<556)throw Error('Unequal evaluation panel');
    const record={fingerprint:await hash(models),trainedThrough:models.equity.through,
      rebalance:state.ordinal%specs[p].days===0,chosen:{},rows:[]};
    predictions[p]={};
    for(const r of rows){
      const base=f.rows[r.ticker]?.[0];
      if(!base||base.asOf!==asOf||!Number.isFinite(base.prediction))throw Error('Missing incumbent');
      r.h1=base.prediction;
      r.pred={};
      for(const k of tasks)r.pred[k+'V4']=score(models[k],r.x,asOf);
      const tuple=[r.ticker,r.h1,r.pred.equityV4,r.pred.swingV4,
        treeScore(tree.models[p].equity,r.B),treeScore(tree.models[p].swing,r.B)];
      if(sample)tuple.push(r.x);
      record.rows.push(tuple);
      const terms=r.x.map((x,i)=>[i,x*models.equity.beta[i]]).sort((a,b)=>Math.abs(b[1])-Math.abs(a[1]));
      predictions[p][r.ticker]=tasks.map(k=>k==='equity'
        ?[r.pred.equityV4,classify(r,k,models[k]),terms.slice(0,3)]
        :[r.pred.swingV4,classify(r,k,models[k])]);
    }
    record.chosen.base=rows.filter(r=>r.h1>0)
      .sort((a,b)=>b.h1-a.h1||a.ticker.localeCompare(b.ticker,'en')).slice(0,10).map(r=>r.ticker);
    for(const task of tasks)record.chosen[task]=select(rows,task,models[task]).map(x=>x.ticker);
    // A separately locked prospective control. It is never a candidate
    // for promotion and cannot authorize or veto an H4/S4 switch.
    record.control=Object.fromEntries(tasks.map((k,j)=>[k,record.rows.filter(a=>a[4+j]>0)
      .sort((a,b)=>b[4+j]-a[4+j]||a[0].localeCompare(b[0],'en')).slice(0,10).map(a=>a[0])]));
    signal.periods[p]=record;
    signal.regime=rows[0].regime;
  }
  signal.issuedAt=new Date(clock()).toISOString();
  return {signal,predictions};
}

function pairStats(rows,k){
  const ic=fn=>dailyIC(rows.map(row=>({prediction:fn(row),actual:row.y[k]})));
  const candidate=r=>r.pred[k+'V4'];
  return {baseIC:ic(r=>r.base),candidateIC:ic(candidate),treeIC:ic(r=>r.tree[k]),
    baseMAE:k==='equity'?mean(rows,r=>Math.abs(r.y[k]-r.base)):null,
    zeroMAE:mean(rows,r=>Math.abs(r.y[k])),
    candidateMAE:mean(rows,r=>Math.abs(r.y[k]-candidate(r))),
    treeMAE:mean(rows,r=>Math.abs(r.y[k]-r.tree[k])),
    treeHit:mean(rows,r=>Math.sign(r.tree[k])===Math.sign(r.y[k])?100:0),
    hit:mean(rows,r=>Math.sign(candidate(r))===Math.sign(r.y[k])?100:0)};
}

export function basis(doc,ticker,old,signal,bar){
  if(!bar||!doc.splitVerified?.includes(ticker))return undefined;
  if(old===null)return null;
  const ratio=(doc.splits?.[ticker]??[]).filter(e=>e.date>signal).reduce((v,e)=>v*e.ratio,1);
  if(!Number.isFinite(ratio)||ratio<=0||!old||Math.abs(bar.close*ratio-old.buyHigh)>.005001)return undefined;
  return Object.fromEntries(Object.entries(old).map(([k,value])=>[k,value/ratio]));
}

export function settleDay(stream,p,data,doc,issue,original,nextOpen){
  const days=specs[p].days,t=data.dates.length-1-days,signal=data.dates[t];
  const end=data.dates.at(-1);
  const origin=Date.parse(issue?.issuedAt),open=Date.parse(nextOpen);
  if(!issue||issue.version!==V||issue.contract!==seed.contract.protocol||issue.asOf!==signal||
      original?.asOf!==signal||original.revision!==1||original.version?.weightsSha256!==seed.contract.weights||
      issue.input!==original.version?.inputSha256||!(origin>=Date.parse(original.publishedAt)&&origin<open)||
      !(Date.parse(original.publishedAt)>=Date.parse(original.closeAt)+2700000)||
      stream.lastExit&&stream.lastExit>=end)throw Error('Unverifiable cohort');
  const q=issue.periods[p],base=original.horizons[p];
  if(q.rows.length!==base.count||new Set(q.rows.map(x=>x[0])).size!==base.count||
    !(q.trainedThrough<signal)||q.rebalance!==(issue.ordinal%days===0)||issue.sample!==(issue.ordinal%5===0))
    throw Error('Cohort mismatch');
  const pairs=[],prices=new Map();
  for(const [ticker,h1,eq,sw,a,b,x] of q.rows){
    const forecast=base.rows[ticker]?.[0],bars=data.pool.get(ticker);
    if(!forecast||forecast.prediction!==h1||![eq,sw,a,b].every(Number.isFinite))throw Error('Invalid paired forecast');
    const levels=basis(doc,ticker,forecast.plan,signal,bars?.[t]);
    if(levels===undefined||bars.slice(t).some(v=>!v))continue;
    const row={t,ticker,levels,x,base:h1,pred:{equityV4:eq,swingV4:sw},tree:{equity:a,swing:b}};
    row.y=realized(data,row,days,data.dates.length-1);
    if(row.y){pairs.push(row);prices.set(ticker,levels)}
  }
  const record={signal,exit:end,n:pairs.length,missing:q.rows.length-pairs.length,
    equity:pairStats(pairs,'equity'),swing:pairStats(pairs,'swing')};
  if(issue.sample){
    const delta=empty(p);
    if(update(delta,pairs,signal,end,end))stream.queue.push(delta);
    stream.samples.push(record);
    stream.samples=stream.samples.slice(-600);
  }
  if(q.rebalance){
    const complete=Object.values(q.chosen).every(arr=>arr.length<=10&&new Set(arr).size===arr.length&&arr.every(s=>prices.has(s)));
    if(!complete||stream.incomplete)stream.incomplete++;
    else{
      for(const k of tasks)for(const [cost,rates] of Object.entries(costs)){
        const path=stream.paths[k][cost]??={};
        for(const side of ['base','candidate']){
          const names=q.chosen[side==='base'?'base':k];
          const schedule=[{t,choices:{ridge:names.map(ticker=>({ticker,levels:prices.get(ticker)}))}}];
          const ledger=simulate(data,schedule,days,{...rates,strategy:k==='equity'?'ridge':'swing'});
          path[side]=extendPath(path[side],ledger);
        }
      }
    }
  }
  if(q.rebalance){
    stream.control??={};
    for(const k of tasks){
      const state=stream.control[k]??={missing:0,paths:{}};
      const names=q.control?.[k];
      if(!names||names.length>10||new Set(names).size!==names.length||names.some(t=>!prices.has(t))){
        state.missing++;continue;
      }
      if(state.missing)continue;
      const next={};
      try{
        for(const [cost,rates] of Object.entries(costs)){
          const schedule=[{t,choices:{ridge:names.map(ticker=>({ticker,levels:prices.get(ticker)}))}}];
          next[cost]=extendPath(state.paths[cost],simulate(data,schedule,days,
            {...rates,strategy:k==='equity'?'ridge':'swing'}));
        }
        state.paths=next;
      }catch{state.missing++}
    }
  }
  stream.closed++;stream.lastExit=end;
  return record;
}
