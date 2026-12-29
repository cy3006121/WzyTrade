// Generate from audited artefacts only. A model update requires an explicit
// version change and regenerated research, worker and client in a single PR.
import {createHash} from 'node:crypto';
import {readFileSync,writeFileSync} from 'node:fs';
import assert from 'node:assert/strict';
import fit from '../research/horizons/models.json' with {type:'json'};
import report from '../lib/performance.json' with {type:'json'};
import {validateFits} from '../research/horizons/model.mjs';
import scope from '../research/universe.json' with {type:'json'};

const hash=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
const weightsSha256=hash(fit.weights);
assert.equal(weightsSha256,report.weightsSha256);
assert.equal(fit.provenance.sha256,report.dataSha256);
const index={model:'H1-2026',features:'H1-10-v1',weightsSha256,protocolSha256:fit.provenance.protocol,
  trainedFrom:fit.provenance.start,snapshotThrough:fit.provenance.through};
for (const [period,folds] of Object.entries(fit.weights)){
  validateFits(period,folds,scope.dates);
  const {spec:{days,lookback},features,n,alpha,trainedThrough,lastSignal}=folds['2026'];
  assert.equal(days,report.periods[period].days);
  index[period]={model:index.model,features:index.features,days,lookback,columns:features,n,alpha,trainedThrough,lastSignal,
    folds:Object.fromEntries(Object.entries(folds).map(([year,model])=>[year,{
      role:year==='2026'?'inference':'validation',through:model.trainedThrough,n:model.n,sha256:hash(model)
    }]))};
}
const file=new URL('../lib/model-registry.json',import.meta.url);
const text=JSON.stringify(index,null,2)+'\n';
if(process.argv.includes('--write'))writeFileSync(file,text);
assert.equal(readFileSync(file,'utf8').replaceAll('\r\n','\n'),text,'Model registry is stale');
console.log(index.model,'· 3 horizons × 4 fits ·',weightsSha256);
