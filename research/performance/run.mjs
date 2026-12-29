// Run at repository root. Private input files stay outside version control.
import {readFileSync,writeFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {align,specs,validateFits} from '../horizons/model.mjs';
import {verifySeries,chartURL} from '../horizons/download.mjs';
import universe from '../universe.json' with {type:'json'};
import listings from '../../lib/listings.json' with {type:'json'};
import archive from '../horizons/results.json' with {type:'json'};
import models from '../horizons/models.json' with {type:'json'};
import {initial} from './execution.mjs';
import {study} from './study.mjs';

const mode=process.argv[2]??'--write';
if (!['--write','--verify','--contributions'].includes(mode))
  throw Error('Expected --write, --verify or --contributions');
const text=path=>readFileSync(path,'utf8');
const hash=s=>createHash('sha256').update(s).digest('hex');
const protocol=dir=>{
  const sha=hash(text(dir+'/PROTOCOL.md'));
  if (sha!==text(dir+'/PROTOCOL.sha256').trim().split(/\s+/)[0])
    throw Error('Frozen protocol changed in '+dir);
  return sha;
};
const protocolSha256=protocol('research/performance');
const weightsSha256=hash(JSON.stringify(models.weights));
const basis=models.provenance;
if (JSON.stringify(archive.provenance)!==JSON.stringify(basis) ||
    archive.weightsSha256!==weightsSha256 || protocol('research/horizons')!==basis.protocol ||
    !text('research/performance/PROTOCOL.md').includes(basis.sha256))
  throw Error('Frozen H1 and P1 inputs differ');
const {dates,symbols}=universe;
const calendar=new Map(dates.map((day,i)=>[day,i]));
const sectors=new Map(listings.map(s=>[s.ticker,s.sector]));
const manifest=JSON.parse(text('research-data/manifest.json'));
if (dates[0]!==basis.start || dates.at(-1)!==basis.through ||
    manifest.source!==new URL('.',chartURL('SPY')).href || manifest.source!==basis.source ||
    manifest.start!==basis.start || manifest.end!==basis.through ||
    manifest.basis!=='USD regular-session split-adjusted OHLCV, excluding dividends' ||
    symbols.length!==617 || sectors.size!==617 || !symbols.every(s=>sectors.has(s)) ||
    Object.keys(manifest.errors).length || Object.keys(manifest.symbols).length!==618)
  throw Error('Unexpected input manifest or coverage');

const digest=createHash('sha256'),pool=new Map();
let spy, count=0, gaps=0;
for (const ticker of ['SPY',...symbols]) {
  const audit=manifest.symbols[ticker];
  const bars=verifySeries(ticker,text('research-data/daily/'+ticker+'.json'),audit);
  digest.update(ticker+' '+audit.sha256+'\n');
  count+=bars.length;
  gaps+=audit.gaps.length;
  const series=align(bars,calendar);
  if (ticker==='SPY') spy=series;
  else pool.set(ticker,series);
}
const dataSha256=digest.digest('hex');
if (basis.sha256!==dataSha256 || count!==basis.bars || gaps!==basis.gaps || spy.some(b=>!b))
  throw Error('Input fingerprint or coverage differs from H1');

const periods={}, contributions={};
for (const period of Object.keys(specs)) {
  const fits=models.weights[period];
  validateFits(period,fits,dates);
  const result=study({dates,pool,spy},fits,sectors,archive.results[period]);
  const {stocks,sectors:groups,...summary}=result.concentration;
  contributions[period]={stocks,sectors:groups};
  periods[period]={...result,concentration:{...summary,topStocks:stocks.slice(0,10),sectors:groups}};
  const {netPct,maxDrawdownPct}=result.strategies.swing;
  if (mode!=='--contributions') console.log(period,{netPct,maxDrawdownPct,swing:result.swing,icInterval:result.drift.icInterval,
    incomplete:result.stress.filter(s=>s.status!=='complete')});
}
const payload=JSON.stringify({schema:1,through:basis.through,initial,protocolSha256,weightsSha256,
  dataSha256,periods},(k,v)=>{
    if (typeof v==='number'&&!Number.isFinite(v)) throw Error('Invalid '+k);
    return v;
  })+'\n';
const file='lib/performance.json';
if (mode!=='--write') {
  if (text(file)!==payload) throw Error('Published P1 performance differs from reconstruction');
  if (mode==='--contributions') console.log(JSON.stringify(contributions));
  else console.log('P1 reproduced, including all H1 rebalances at both fees.');
} else {
  writeFileSync(file,payload);
  console.log('Saved',file,Buffer.byteLength(payload),'bytes');
}
