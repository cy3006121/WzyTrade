// Only the current, untraded issue can be exported. No arguments, alternate
// destinations, future labels, raw inputs or overwrites are supported.
import {mkdirSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import acceptance from '../../scripts/acceptance.cjs';
import {readJSON,root} from './data.mjs';
import {frozenModels,receipt,signalWindow,work} from './shadow.mjs';
import {verifyIssue} from './maturity.mjs';

if(process.argv.length!==2)throw Error('Expected no arguments');
const api=await acceptance.contracts();
const {day,nextOpen}=signalWindow(api,Date.now());
const signal=readJSON(join(work,'private-signals',day,'signal.json'));
const proof=receipt(signal);
verifyIssue(api,signal,proof,frozenModels());
const folder=join(root,'receipts');
mkdirSync(folder,{recursive:true});
const bytes=JSON.stringify(proof,null,2)+'\n';
const now=Date.now();
if(proof.day!==day||Date.parse(proof.issuedAt)>now||now>=nextOpen)
  throw Error('Outside current observation window');
writeFileSync(join(folder,day+'.json'),bytes,{flag:'wx',flush:true});
console.log(bytes.trimEnd());
