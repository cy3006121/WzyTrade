import {initialState,aligned,issueDay,settleDay,first,keys} from './paired.mjs';
import {specs} from '../../research/horizons/model.mjs';
import {tasks} from '../../research/challenger/features.mjs';
import {aggregate,decide} from '../../research/lifecycle/decision.mjs';
import {V} from '../../research/lifecycle/model.mjs';
import study from '../../research/lifecycle/study.json' with {type:'json'};
import seed from '../../research/lifecycle/seed.json' with {type:'json'};
import {planCohort,digestWindows,publishReport} from './reports.mjs';
import {hash} from './publish.mjs';
import {evidence} from './monitor.mjs';
const root='models/'+V+'/';
const issueKey=d=>root+'signals/'+d+'.json';
const stateKey=root+'state.json';
const contract=study.contract;
const safe=async(vault,path,body)=>{
  // Keep capacity for the bucket envelope. Partial writes are retried with
  // the original day and earlier timestamps, never backdated.
  if(new TextEncoder().encode(JSON.stringify(body)).length>1990000)throw Error('State capacity');
  await vault.write(path,body);
};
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
      item[task]={...verdict,metrics,outcome,band:stream.fit?.[task].band??null};
      stream.prior[task]=verdict.active;
      if(verdict.active){
        if(!issue||!predictions)throw Error('No qualified forecast');
        const model=stream.fit[task],current=issue.periods[p];
        active[p]??={};
        active[p][task]={model:task==='equity'?'H4':'S4',through:model.through,band:model.band,
          fingerprint:current.fingerprint,selected:current.chosen[task],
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
export async function lifecycle({doc,entries,histories,forward,rows,store,vault,clock=Date.now}){
  const {asOf:day,sessions}=doc;
  const curr=rows.find(s=>s.session_date===day),next=rows.find(s=>s.session_date>day);
  const now=clock();
  if(!curr||!next||!sessions||sessions.at(-1)!==day||forward?.asOf!==day||
     !(now>=Date.parse(curr.closes_at)+2700000&&now<Date.parse(next.opens_at))||
     doc.version?.weightsSha256!==contract.weights||await hash(seed)!==study.seedSha256||
     JSON.stringify(seed.contract)!==JSON.stringify(contract))throw Error('Lifecycle input mismatch');
  const state=await vault.read(stateKey)??initialState();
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
  const records=await store.read('checks/'+day+'.json');
  const monitor=currentHealth(records,doc,curr,now);
  const ready=day>=first;
  const previous=sessions.at(-2);
  if(ready&&((state.ordinal>=0&&state.asOf!==previous)||(state.ordinal<0&&day!==first)))state.continuity=false;
  const data=histories?aligned(doc,histories):null;
  const read=originalReader(store,entries),plans={};
  let signal=null,predictions=null;
  if(ready){
    state.ordinal++;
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
    }else state.continuity=false;
  }
  for(const p of keys){
    const t=252-specs[p].days,signalDay=sessions[t],entry=rows.find(s=>s.session_date===sessions[t+1])?.opens_at;
    const original=await read(signalDay);
    if(data)plans[p]=planCohort(original,p,data,doc,entry);
    if(signalDay<first)continue;
    const stream=state.streams[p],past=await vault.read(issueKey(signalDay));
    if(!data||!past||!original||past.ordinal!==state.ordinal-specs[p].days){
      stream.incomplete++;
      state.continuity=false;
      continue;
    }
    settleDay(stream,p,data,doc,past,original,entry);
  }
  const {windows,list}=digestWindows(state.history??[],doc,forward,plans,next.session_date);
  state.history=list;
  const proof={identity:signal?.contract===contract.protocol,ready:!!signal,
    acceptance:monitor.pass,fresh:doc.revision===1&&!Object.values(doc.issues??{}).some(r=>r!=='SHORT_HISTORY'),
    continuity:state.continuity};
  const decision=decisionSet(state,doc,proof,signal,predictions);
  const out={schema:1,version:V,asOf:day,revision:doc.revision,input:doc.version.inputSha256,
    protocol:contract.protocol,weights:contract.weights,first,
    checkedAt:new Date(clock()).toISOString(),issuedAt:signal?.issuedAt??null,
    regime:signal?.regime??null,receipt:signal?await hash(signal):null,monitor,windows,...decision};
  state.asOf=day;state.outbox=out;
  await safe(vault,stateKey,state);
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
