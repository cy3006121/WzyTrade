// Run with Node 24 from the repository root. No network, database or
// production writes. The second stage requires the sealed first stage.
import {writeFileSync,mkdirSync,existsSync} from 'node:fs';
import {Worker,isMainThread,workerData,parentPort} from 'node:worker_threads';
import {specs} from '../horizons/model.mjs';
import {hash,loadPanel,provenance,read,readJSON,root} from './data.mjs';
import {walk} from './walk.mjs';
import {development,comparison} from './compare.mjs';

const periods=Object.keys(specs);
const stringify=o=>JSON.stringify(o,null,2)+'\n';
const file=root+'development.json';
const report=root+'results.json';
const work='scratchpad/h2/';
const codeSha256=hash(['data.mjs','features.mjs','ridge.mjs','walk.mjs','compare.mjs','run.mjs',
  '../horizons/model.mjs','../horizons/snapshot.mjs','../performance/drift.mjs',
  '../performance/execution.mjs','../performance/metrics.mjs'].map(f=>f+' '+hash(read(root+f))).join('\n'));

if(!isMainThread){
  const {dev,period,selected}=workerData;
  const data=loadPanel(dev);
  const results=walk(data,period,selected);
  const out=dev?development(results,period):comparison(data,results,period,selected);
  if(!dev){
    // Private audit output. No test scores are used to fit these models.
    mkdirSync(work,{recursive:true});
    writeFileSync(work+period+'-last-fit.json',stringify(results.models));
  }
  parentPort.postMessage(out);
}

async function compute(dev,locked){
  const inputs=provenance();
  if(!dev&&(locked?.codeSha256!==codeSha256||JSON.stringify(locked.inputs)!==JSON.stringify(inputs)))
    throw Error('Different inputs or implementation since the development lock');
  const rounds=await Promise.all(periods.map(period=>new Promise((resolve,reject)=>{
    let delivered=false;
    const worker=new Worker(new URL(import.meta.url),{workerData:{
      period,dev,selected:dev?null:locked.periods[period].selected}});
    worker.once('message',v=>{delivered=true;resolve([period,v])});
    worker.once('error',reject);
    worker.once('exit',code=>{if(code!==0||!delivered)reject(Error('Failed '+period+' worker'))});
  })));
  return {schema:1,stage:dev?'development':'temporal-replay',inputs,codeSha256,
    ...(dev?{sealedThrough:'2024-12-31'}:{developmentSha256:hash(stringify(locked)),from:'2025-01-02'}),
    periods:Object.fromEntries(rounds)};
}

if(isMainThread){
  const mode=process.argv[2];
  if(!['--develop','--evaluate','--verify'].includes(mode))throw Error('Expected --develop, --evaluate or --verify');
  if(mode==='--develop'){
    if(existsSync(file)||existsSync(report))throw Error('Existing study. Use --verify');
    const locked=await compute(true);
    writeFileSync(file,stringify(locked),{flag:'wx'});
    for(const p of periods)console.log(p,locked.periods[p].selected);
    console.log('Development frozen',hash(stringify(locked)));
  }else{
    if(mode==='--evaluate'&&existsSync(report))throw Error('Existing evaluation. Use --verify');
    const locked=readJSON(file);
    if(stringify(await compute(true))!==read(file))throw Error('Development result mismatch');
    const result=await compute(false,locked);
    if(mode==='--verify'){
      if(read(report)!==stringify(result))throw Error('Replay differs from the frozen report');
      console.log('All six models, forecasts, audits and portfolios reproduced.');
    }else writeFileSync(report,stringify(result),{flag:'wx'});
    for(const [k,p] of Object.entries(result.periods)){
      for(const [task,r] of Object.entries(p.records)){
        const {base,candidate}=r.portfolios.standard;
        console.log(k,task,r.design,r.all.n,r.all.baseIC,r.all.candidateIC,
          base.netPct,candidate.netPct,r.historicalPass,r.deployment);
      }
    }
  }
}
