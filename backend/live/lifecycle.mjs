import {initialState,aligned,issueDay,settleDay,first,keys} from './paired.mjs';
import {specs} from '../../research/horizons/model.mjs';
import {tasks} from '../../research/challenger/features.mjs';
import {aggregate,decide} from '../../research/lifecycle/decision.mjs';
import {V} from '../../research/lifecycle/model.mjs';
import study from '../../research/lifecycle/study.json' with {type:'json'};
import seed from '../../research/lifecycle/seed.json' with {type:'json'};
import {planCohort,digestWindows,previousWindows,publishReport} from './reports.mjs';
import {hash} from './publish.mjs';
import {evidence} from './monitor.mjs';
const root='models/'+V+'/';
const issueKey=d=>root+'signals/'+d+'.json';
const stateKey=root+'state.json';
const receiptKey=d=>'receipts/'+V+'/'+d+'.json';

export async function receipt(signal){
  return {schema:1,version:V,asOf:signal.asOf,issuedAt:signal.issuedAt,input:signal.input,protocol:signal.contract,
    ordinal:signal.ordinal,digest:await hash(signal),
    periods:Object.fromEntries(keys.map(p=>{
      const {trainedThrough,fingerprint,rows}=signal.periods[p];
      return [p,{trainedThrough,fingerprint,n:rows.length}];
    }))};
}
export async function attest(store,signal,original,entry,clock=null){
  const cutoff=Date.parse(entry),issued=Date.parse(signal?.issuedAt);
  if(!original||!signal||signal.version!==V||signal.contract!==contract.protocol||
    signal.asOf!==original.asOf||signal.input!==original.version.inputSha256||
    original.revision!==1||!(issued>=Date.parse(original.publishedAt)&&issued<cutoff))return false;
  const path=receiptKey(signal.asOf);
  const expected=await receipt(signal);
  const old=await store.read(path);
  if(old)return await hash(old)===await hash(expected);
  if(!clock||clock()>=cutoff)return false;
  await store.write(path,expected,{once:true});
  return clock()<cutoff;
}

export function advanceOrdinal(state,dates){
  const i=dates.indexOf(state.ordinal<0?first:state.asOf);
  if(i===-1)throw Error('Restore study checkpoint');
  const gap=dates.length-1-i;
  if(state.ordinal<0){
    if(gap)state.continuity=false;
    state.ordinal=gap;
  }else{
    if(gap<1)throw Error('Duplicate session');
    if(gap>1)state.continuity=false;
    state.ordinal+=gap;
  }
}
const contract=study.contract;
const bytes=body=>new TextEncoder().encode(JSON.stringify(body)).length;
const safe=async(vault,path,body)=>{
  // Keep capacity for the bucket envelope. Partial writes are retried with
  // the original day and earlier timestamps, never backdated.
  if(bytes(body)>1990000)throw Error('State capacity');
  await vault.write(path,body);
};
// Alternate two bounded sample files when the private checkpoint approaches
// the per-object limit. Write the next slot before committing the pointer.
// A failed upload must leave the previous day completely readable.
const samplePath=slot=>root+'samples-'+slot+'.json';
export async function saveCheckpoint(vault,state){
  const compact={...state};
  delete compact.shard;
  if(bytes(compact)<=1650000)return safe(vault,stateKey,compact);
  const slot=state.shard?.slot===0?1:0;
  const part={asOf:state.asOf,version:state.version,samples:{}};
  compact.streams={};
  for(const p of keys){
    const {samples,...rest}=state.streams[p];
    if(!Array.isArray(samples)||samples.length>600)throw Error('Invalid sample window');
    part.samples[p]=samples;
    compact.streams[p]=rest;
  }
  compact.shard={slot,digest:await hash(part)};
  if(bytes(compact)>1990000)throw Error('State capacity');
  await safe(vault,samplePath(slot),part);
  await safe(vault,stateKey,compact);
}
export async function readCheckpoint(vault){
  const state=await vault.read(stateKey);
  if(!state?.shard)return state;
  const {slot,digest}=state.shard;
  if(slot!==0&&slot!==1)throw Error('Invalid sample slot');
  const part=await vault.read(samplePath(slot));
  if(part?.version!==V||part.asOf!==state.asOf||await hash(part)!==digest)throw Error('Invalid sample checkpoint');
  for(const p of keys){
    const samples=part.samples[p];
    if(!Array.isArray(samples)||samples.length>600)throw Error('Invalid sample window');
    state.streams[p].samples=samples;
  }
  return state;
}
export function currentHealth(observations,doc,row,now){
  try{
    const session={day:doc.asOf,open:Date.parse(row.opens_at),close:Date.parse(row.closes_at)};
    const x=evidence(observations,session,now);
    return {pass:x.best>=2,...x};
  }catch{return {pass:false,samples:0,valid:0,best:0,firstPass:null}}
}
function decisionSet(state,doc,proof,issue,predictions){
  const decisions={},active={};
  for(const p of keys){
    const stream=state.streams[p];
    const item={count:doc.horizons[p].count,closed:stream.closed,
      training:stream.training.at(-1)??null,waiting:stream.queue.length};
    for(const task of tasks){
      const verdict=decide({study,period:p,task,stream,proof,previous:stream.prior[task]===true});
      const metrics=aggregate(stream.samples,task,specs[p].days);
      const path=stream.paths[task].standard;
      const outcome=path?Object.fromEntries(['base','candidate'].map(k=>[k,{net:path[k].netPct,
        drawdown:path[k].maxDrawdownPct,sharpe:path[k].sharpe,trades:path[k].trades}])):null;
      const extra=stream.control?.[task];
      const control=extra?{missing:extra.missing,paths:Object.fromEntries(Object.entries(extra.paths).map(([cost,x])=>
        [cost,{net:x.netPct,drawdown:x.maxDrawdownPct,trades:x.trades,sharpe:x.sharpe,rounds:x.rounds}]))}:null;
      item[task]={...verdict,metrics,outcome,control,band:stream.fit?.[task].band??null};
      stream.prior[task]=verdict.active;
      if(verdict.active){
        if(!issue||!predictions)throw Error('No qualified forecast');
        const model=stream.fit[task],current=issue.periods[p];
        active[p]??={};
        active[p][task]={model:task==='equity'?'H4':'S4',through:model.through,band:model.band,
          intercept:model.intercept,fingerprint:current.fingerprint,selected:current.chosen[task],
          values:Object.fromEntries(Object.entries(predictions[p]).map(([t,s])=>[t,s[tasks.indexOf(task)]]))};
      }
    }
    decisions[p]=item;
  }
  return {decisions,active};
}
function originalReader(store,entries){
  return async day=>{
    const record=entries.find(r=>r.asOf===day&&r.revision===1);
    if(!record)return null;
    const path='history/'+day+'/r1.json';
    if(record.path!==path)throw Error('Unexpected cohort');
    const doc=await store.read(path);
    if(!doc||doc.asOf!==day||doc.publishedAt!==record.publishedAt||doc.revision!==1)throw Error('Missing first publication');
    return doc;
  };
}

// Isolated from live publication and order entry. The private checkpoint
// includes the public outbox so an upload retry never re-fits the same day.
export async function lifecycle({doc,entries,histories,forward,rows,store,vault,comparable=true,operational=true,clock=Date.now}){
  const {asOf:day,sessions}=doc;
  const curr=rows.find(s=>s.session_date===day),next=rows.find(s=>s.session_date>day);
  const now=clock();
  if(!curr||!next||!sessions||sessions.at(-1)!==day||forward?.asOf!==day||
     !(now>=Date.parse(curr.closes_at)+2700000&&now<Date.parse(next.opens_at))||
     doc.version?.weightsSha256!==contract.weights||await hash(seed)!==study.seedSha256||
     JSON.stringify(seed.contract)!==JSON.stringify(contract))throw Error('Lifecycle input mismatch');
  const state=await readCheckpoint(vault)??initialState();
  if(state.version!==V||state.schema!==1||JSON.stringify(state.contract)!==JSON.stringify(contract)||
      state.asOf>day)throw Error('Lifecycle checkpoint mismatch');
  if(state.asOf===day){
    const copy=state.outbox;
    if(copy?.asOf!==day)throw Error('Missing receipt');
    // A later revision can never activate a candidate for the first time.
    const result=doc.revision!==copy.revision?downgrade(copy,doc):copy;
    await publishReport(store,result);
    return result;
  }
  if(comparable===false&&doc.revision===1&&day>=first)throw Error('Changed study inputs');
  const records=await store.read('checks/'+day+'.json');
  const monitor=currentHealth(records,doc,curr,now);
  const ready=day>=first;
  const data=histories?aligned(doc,histories):null;
  const read=originalReader(store,entries),plans={};
  let signal=null,predictions=null;
  if(ready){
    advanceOrdinal(state,sessions);
    if(doc.revision===1&&data){
      const formed=await issueDay(state,data,doc,clock);
      signal=formed.signal;
      predictions=formed.predictions;
      const path=issueKey(day),sealed=await vault.read(path);
      if(sealed){
        // Only an identical rerun may reuse the earlier immutable receipt.
        if(await hash({...signal,issuedAt:sealed.issuedAt})!==await hash(sealed))throw Error('Changed issuance');
        signal=sealed;
      }else{
        if(Date.parse(signal.issuedAt)>=Date.parse(next.opens_at)||Date.parse(signal.issuedAt)<Date.parse(doc.publishedAt))
          throw Error('Missed forecast window');
        await vault.write(path,signal,{once:true});
      }
      if(!await attest(store,signal,doc,next.opens_at,clock))throw Error('Unconfirmed private issue');
    }else state.continuity=false;
  }
  for(const p of keys){
    const t=252-specs[p].days,signalDay=sessions[t],entry=rows.find(s=>s.session_date===sessions[t+1])?.opens_at;
    const original=await read(signalDay);
    if(data)plans[p]=planCohort(original,p,data,doc,entry);
    if(signalDay<first)continue;
    const stream=state.streams[p],past=await vault.read(issueKey(signalDay));
    if(!data||!past||!original||past.ordinal!==state.ordinal-specs[p].days||
       !await attest(store,past,original,entry)){
      stream.incomplete++;
      state.continuity=false;
      continue;
    }
    settleDay(stream,p,data,doc,past,original,entry);
  }
  const {windows,list}=digestWindows(state.history??[],doc,forward,plans,next.session_date);
  state.history=list;
  const proof={identity:signal?.contract===contract.protocol,ready:!!signal,
    acceptance:monitor.pass&&operational,fresh:doc.revision===1&&!Object.values(doc.issues??{}).some(r=>r!=='SHORT_HISTORY'),
    continuity:state.continuity};
  const decision=decisionSet(state,doc,proof,signal,predictions);
  const out={schema:1,version:V,asOf:day,revision:doc.revision,input:doc.version.inputSha256,
    protocol:contract.protocol,weights:contract.weights,first,
    checkedAt:new Date(clock()).toISOString(),issuedAt:signal?.issuedAt??null,
    regime:signal?.regime??null,receipt:signal?await hash(signal):null,monitor,windows,archive:previousWindows(state.outbox,day),...decision};
  state.asOf=day;state.outbox=out;
  await saveCheckpoint(vault,state);
  await publishReport(store,out);
  return out;
}
export function downgrade(old,doc){
  const summary=JSON.parse(JSON.stringify(old));
  summary.revision=doc.revision;summary.input=doc.version.inputSha256;
  summary.active={};
  for(const p of keys){
    summary.decisions[p].count=doc.horizons[p].count;
    for(const k of tasks){
      const r=summary.decisions[p][k];
      if(r.active){r.active=false;r.action='ROLLBACK';r.vetoes=['NEW_REVISION']}
    }
  }
  return summary;
}
