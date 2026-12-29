// Usage: npm run horizons:train, then npm run horizons:infer on the same frozen inputs.
import {createHash} from 'node:crypto';
import {readFileSync,writeFileSync} from 'node:fs';
import {gzipSync} from 'node:zlib';
import universe from '../universe.json' with {type:'json'};
import {align, specs, validateFits} from './model.mjs';
import {experiment, backtest} from './validate.mjs';
import {auditRounds,snapshot} from './snapshot.mjs';
import {chartURL,verifySeries} from './download.mjs';

const mode=process.argv[2];
if (!['train','infer','verify'].includes(mode)) throw Error('Expected train, infer or verify');
const {symbols,dates}=universe;
const calendar=new Map(dates.map((d,i)=>[d,i]));
const root='research/horizons/';
const read=file=>readFileSync(file,'utf8');
const json=file=>JSON.parse(read(file));
const hash=text=>createHash('sha256').update(text).digest('hex');
const protocol=hash(read(root+'PROTOCOL.md'));
if (protocol!==read(root+'PROTOCOL.sha256').trim().split(/\s+/)[0])
  throw Error('Frozen H1 protocol changed. Use a separate study for a new design.');
const manifest=json('research-data/manifest.json');
if (manifest.source!==new URL('.',chartURL('SPY')).href ||
    manifest.basis!=='USD regular-session split-adjusted OHLCV, excluding dividends' ||
    manifest.start!==dates[0] || manifest.end!==dates.at(-1) ||
    Object.keys(manifest.errors).length || Object.keys(manifest.symbols).length!==symbols.length+1)
  throw Error('Incomplete or incompatible source manifest');
const pool=new Map();
let spy, bars=0, gaps=0, fingerprints='';
for (const ticker of ['SPY',...symbols]) {
  const audit=manifest.symbols[ticker];
  if (!audit || audit.last!==dates.at(-1)) throw Error('Missing or stale series: '+ticker);
  const raw=read('research-data/daily/'+ticker+'.json');
  const series=verifySeries(ticker,raw,audit);
  fingerprints+=ticker+' '+audit.sha256+'\n';
  bars+=series.length;
  gaps+=audit.gaps.length;
  const aligned=align(series,calendar);
  if (ticker==='SPY') spy=aligned;
  else pool.set(ticker,aligned);
}
if (pool.size!==617 || spy.some(b=>!b)) throw Error('Incomplete universe or benchmark');
const data={dates,pool,spy};
const provenance={
  source:manifest.source, start:dates[0], through:dates.at(-1), bars,gaps,
  sha256:hash(fingerprints),protocol,
};
const resultsFile=root+'results.json', modelsFile=root+'models.json';
const save=(file,object)=>writeFileSync(file,JSON.stringify(object,null,2)+'\n');
if (mode==='train') {
  const results={}, weights={};
  for (const [period,spec] of Object.entries(specs)) {
    const {models,...stats}=experiment(data,spec);
    validateFits(period,models,dates);
    weights[period]=models;
    const portfolio=backtest(data,models);
    results[period]={...stats,portfolio};
    console.log(period,stats.validation,portfolio[10].ridge.status);
  }
  save(modelsFile,{provenance,weights});
  save(resultsFile,{provenance,weightsSha256:hash(JSON.stringify(weights)),results});
} else {
  const trained=json(modelsFile), report=json(resultsFile);
  for (const doc of [trained,report]) {
    if (JSON.stringify(doc.provenance)!==JSON.stringify(provenance))
      throw Error('Snapshot inputs differ from training data or frozen protocol');
  }
  if (report.weightsSha256!==hash(JSON.stringify(trained.weights)))
    throw Error('Backtest and inference weights differ');
  const horizons={};
  for (const period of Object.keys(specs)) {
    const models=trained.weights[period];
    validateFits(period,models,dates);
    const {validation,portfolio}=report.results[period];
    const snap=snapshot(data,period,models,validation.n ? validation : null);
    snap.concentration={};
    const holdout=report.results[period].folds['2025'];
    snap.holdout=holdout.n ? holdout : null;
    snap.backtest={};
    for (const [fee,strategies] of Object.entries(portfolio)) {
      snap.backtest[fee]={};
      for (const [key,{rounds,...summary}] of Object.entries(strategies)) {
        snap.backtest[fee][key]=summary;
        const audit=auditRounds(data,strategies[key],key==='spy'?1:10);
        if (key==='ridge') snap.concentration[fee]=audit;
      }
    }
    horizons[period]=snap;
    console.log(period,snap.asOf,snap.count,'missing',symbols.filter(k=>snap.rows[k]?.[0]?.asOf!==snap.asOf));
  }
  // Public exports contain only derived results, never a copy of the input panel.
  const text=JSON.stringify(horizons);
  const file='lib/horizon-snapshot.json';
  if (mode==='verify') {
    const {gunzipSync}=await import('node:zlib');
    const saved=json(file);
    if (saved.schema!==1 || saved.sha256!==hash(text) ||
        gunzipSync(Buffer.from(saved.payload,'base64')).toString()!==text)
      throw Error('Saved forecasts disagree with fitted model predictions');
    console.log('All archived forecasts reproduced.');
  } else {
    const payload=gzipSync(text,{level:9}).toString('base64');
    save(file,{schema:1,sha256:hash(text),payload});
  }
}
