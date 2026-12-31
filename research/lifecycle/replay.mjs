import {existsSync,writeFileSync,readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {pathToFileURL} from 'node:url';
import {specs,predict} from '../horizons/model.mjs';
import {hash,read,loadPanel,provenance,weights} from '../challenger/data.mjs';
import {realized,tasks} from '../challenger/features.mjs';
import {pick} from '../challenger/walk.mjs';
import {comparison} from '../challenger/compare.mjs';
import {implementationDigest} from '../challenger/shadow.mjs';
import {empty,panel,update,lag,quarter,paired,score,select,classify,V} from './model.mjs';
const root='research/lifecycle/';
const sampleKey=Object.fromEntries(tasks.map(k=>[k,'V4']));
const digest=obj=>hash(JSON.stringify(obj));
export function identity(){
  const frozen=provenance(),protocol=hash(read(root+'PROTOCOL.md'));
  if(!read(root+'PROTOCOL.md').includes(frozen.data)||protocol!==read(root+'PROTOCOL.sha256').split(/\s/)[0])
    throw Error('Unexpected experiment');
  const base=implementationDigest();
  if(base!==JSON.parse(read('research/challenger/results.json')).codeSha256)throw Error('Dependency drift');
  return {version:V,protocol,sourceData:frozen.data,through:frozen.through,weights:frozen.weightsSha256,
    code:hash([base,hash(read(root+'model.mjs')),hash(read(root+'replay.mjs'))].join('\n'))};
}
export function walkV4(data,period){
  const {dates}=data, spec=specs[period], days=spec.days;
  const first=dates.findIndex(d=>d>='2023'),start=dates.findIndex(d=>d>='2025');
  const state=empty(period),audit=[],pending=[],predicted=[],schedules={base:[],equity:[],swing:[]};
  if(first<0||start<0)throw Error('Insufficient history');
  let fold,models,latest;
  const digestor=createHash('sha256');
  const signals={equity:{},swing:{}},regimes={};
  // Called only at a fold boundary. No result before maturity, even when
  // the swing position exited early. Rebalance dates never change fitting.
  function settle(through){
    while(pending.length&&pending[0].t+days<=through){
      const {t,rows}=pending.shift();
      for(const r of rows)r.y=realized(data,r,days,through);
      update(state,rows,dates[t],dates[t+days],dates[through]);
    }
  }
  for(let t=spec.lookback-1;t<dates.length;t++){
    const date=dates[t];
    if(t>=first&&quarter(date)!==fold){
      fold=quarter(date);settle(t-1-lag);
      models=paired(state,date);
      audit.push({quarter:fold,first:date,cutoff:dates[t-1-lag],lastSignal:state.lastSignal,
        end:state.labelEnd,training:state.n,days:state.dates,bands:tasks.map(k=>models[k].band),fingerprint:digest(models)});
    }
    const sample=t%5===0,trade=t>=start&&(t-start)%days===0&&t+days<dates.length;
    const final=t===dates.length-1;
    if(!sample&&!trade&&!final)continue;
    const rows=panel(data,t,period);
    if(models){
      for(const row of rows){
        row.h1=predict(weights[period][date.slice(0,4)],row.A,date).prediction;
        row.pred={};
        for(const k of tasks){
          row.pred[k+'V4']=score(models[k],row.x,date);
          if(sample&&t>=start){
            const category=classify(row,k,models[k]);
            signals[k][category]=(signals[k][category]??0)+1;
          }
        }
      }
      const fingerprint=digest([date,rows.map(r=>[r.ticker,r.h1,r.pred])]);
      digestor.update(fingerprint);
      if(sample&&t>=start){
        const regime=rows[0].regime;
        regimes[regime]=(regimes[regime]??0)+1;
        predicted.push({t,date,rows});
      }
      if(trade){
        const spy=[{ticker:'SPY',sector:'SPY'}];
        schedules.base.push({t,choices:{spy,ridge:pick(rows,r=>r.h1)}});
        for(const k of tasks)schedules[k].push({t,choices:{spy,ridge:select(rows,k,models[k])}});
      }
      if(final)latest={date,coverage:rows.length,fingerprint};
    }
    if(sample)pending.push({t,rows});
  }
  // Seal every prediction before measuring or forming the next quarter seed.
  const predictionSha256=digestor.digest('hex');
  settle(dates.length-1);
  const result=comparison(data,{predicted,schedules,audit,latest,predictionSha256},period,sampleKey);
  return {state,result:{...result,signals,regimes}};
}
function writeOnce(name,value,mode){
  const s=JSON.stringify(value,null,2)+'\n',path=root+name;
  if(mode==='--freeze')writeFileSync(path,s,{flag:'wx'});
  else if(readFileSync(path,'utf8')!==s)throw Error('Replication mismatch '+name);
}
function main(mode){
  if(!['--verify','--freeze'].includes(mode))throw Error('Require explicit mode');
  if(mode==='--freeze'&&['study.json','seed.json'].some(f=>existsSync(root+f)))throw Error('Already sealed');
  const contract=identity(),data=loadPanel(),states={},periods={};
  for(const period of Object.keys(specs)){
    const {state,result}=walkV4(data,period);
    states[period]=state;periods[period]=result;
    console.log(period,'dates',result.audit.length,'train rows',state.n);
  }
  const seed={contract,firstEligible:'2027-01-04',states};
  const research={contract,seedSha256:digest(seed),periods};
  writeOnce('seed.json',seed,mode);
  writeOnce('study.json',research,mode);
  console.log('Verified source, protocol, chronological predictions and six tasks',digest(research));
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href)main(process.argv[2]);
