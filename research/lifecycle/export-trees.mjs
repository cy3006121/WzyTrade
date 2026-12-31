import {writeFileSync,existsSync,readFileSync} from 'node:fs';
import {execFileSync} from 'node:child_process';
import {specs} from '../horizons/model.mjs';
import {loadPanel,hash} from '../challenger/data.mjs';
import {crossSection,realized} from '../challenger/features.mjs';
import {block,lock} from '../challenger/trees/run.mjs';
import {treeScore} from './tree-runtime.mjs';

const data=loadPanel(true),dates=data.dates;
const file='research/lifecycle/t3.json';
const pack={protocol:lock().protocol,asOf:dates.at(-1),eligibleFrom:'2027-01-01',models:{}};
if(pack.asOf!=='2024-12-31')throw Error('Unsealed dates');
for(const [period,spec] of Object.entries(specs)){
  const train=[],t=dates.length-1;
  for(let i=0;i+spec.days+5<t;i+=5){
    if(i<spec.lookback-1)continue;
    for(const row of crossSection(data,i,period)){
      const y=realized(data,row,spec.days,t-6);
      if(y)train.push({t:i,B:row.B,y});
    }
  }
  const samples=crossSection(data,t,period);
  const input=block(train,samples,spec.days,t,dates.length);
  const fits=JSON.parse(execFileSync(process.env.WZY_STUDY_PYTHON||'python',
    ['-B','-m','research.lifecycle.export_trees',train.length,t,dates.length,spec.days].map(String),
    {windowsHide:true,timeout:240000,env:{...process.env,OPENBLAS_NUM_THREADS:'1',OMP_NUM_THREADS:'1'},input,maxBuffer:5e6}));
  const row={training:train.length,through:dates[train.at(-1).t+spec.days],parityRows:samples.length};
  for(const [k,task] of ['equity','swing'].entries()){
    const {check,...model}=fits[k];
    if(check.length!==samples.length||samples.some((s,i)=>Math.abs(treeScore(model,s.B)-check[i])>1e-10))
      throw Error('Tree runtime parity');
    row[task]=model;
  }
  pack.models[period]=row;
  console.log(period,train.length,row.through,samples.length,'both tasks matched sklearn');
}
const encoded=JSON.stringify(pack)+'\n';
if(existsSync(file)){
  if(readFileSync(file,'utf8')!==encoded)throw Error('Tree artifact changed');
}else if(process.argv.includes('--freeze'))writeFileSync(file,encoded,{flag:'wx'});
else throw Error('Missing tree artifact');
console.log('T3 forward-only digest',hash(encoded));
