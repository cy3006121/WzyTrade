// Outputs are ignored and never include credentials or provider payloads.
import {build} from 'esbuild';
import {mkdirSync,readFileSync,writeFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import models from '../research/horizons/models.json' with {type:'json'};
import report from '../research/horizons/results.json' with {type:'json'};
import listings from '../lib/listings.json' with {type:'json'};
if(createHash('sha256').update(JSON.stringify(models.weights)).digest('hex')!==report.weightsSha256||
  JSON.stringify(models.provenance)!==JSON.stringify(report.provenance))throw Error('Unexpected frozen model');
const symbols=listings.map(s=>s.ticker).concat('SPY');
if(new Set(symbols).size!==618||symbols.some(s=>!/^[A-Z]{1,6}(?:\.[A-Z])?$/.test(s)))throw Error('Unexpected universe');
mkdirSync('scratchpad',{recursive:true});
const sql=readFileSync('backend/live/queue.sql','utf8')
  .replace('/* symbols */',symbols.map(s=>"'"+s+"'").join(','));
writeFileSync('scratchpad/queue.sql',sql);
await build({
  entryPoints:['backend/live/worker.mjs'],outfile:'scratchpad/worker.mjs',
  platform:'neutral',format:'esm',target:'es2022',bundle:true,minify:true,charset:'utf8',external:['npm:*']
});

await build({
  entryPoints:['backend/private-desk/worker.mjs'],outfile:'scratchpad/private-desk.mjs',
  platform:'neutral',format:'esm',target:'es2022',bundle:true,minify:true,charset:'utf8',external:['npm:*']
});
