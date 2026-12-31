import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {align,validateFits,specs} from '../horizons/model.mjs';
import {verifySeries,chartURL} from '../horizons/download.mjs';
import universe from '../universe.json' with {type:'json'};
import baseline from '../horizons/models.json' with {type:'json'};
import archived from '../horizons/results.json' with {type:'json'};
import listings from '../../lib/listings.json' with {type:'json'};

export const hash=content=>createHash('sha256').update(content).digest('hex');
export const read=file=>readFileSync(file,'utf8');
export const readJSON=file=>JSON.parse(read(file));
export const root='research/challenger/';
export const sectors=new Map(listings.map(s=>[s.ticker,s.sector]));
const {dates,symbols}=universe;
export const weights=baseline.weights;
export function provenance(){
  const spec=read(root+'PROTOCOL.md'),protocol=hash(spec);
  const frozen=read(root+'PROTOCOL.sha256').split(/\s/)[0];
  const basis=baseline.provenance;
  const weightsSha256=hash(JSON.stringify(weights));
  if(protocol!==frozen||!spec.includes(basis.sha256)||!spec.includes(weightsSha256)||
    weightsSha256!==archived.weightsSha256||JSON.stringify(archived.provenance)!==JSON.stringify(basis)||
    hash(read('research/horizons/PROTOCOL.md'))!==basis.protocol||
    hash(read('research/performance/PROTOCOL.md'))!==read('research/performance/PROTOCOL.sha256').split(/\s/)[0])
    throw Error('Protocol, data or H1 weights changed');
  for(const period of Object.keys(specs))validateFits(period,weights[period],dates);
  return {protocol,data:basis.sha256,weightsSha256,source:basis.source,start:basis.start,
    through:basis.through,bars:basis.bars,gaps:basis.gaps};
}

export function loadPanel(dev=false){
  const frozen=provenance();
  const manifest=readJSON('research-data/manifest.json');
  if(manifest.source!==new URL('.',chartURL('SPY')).href||manifest.source!==frozen.source||
    manifest.start!==dates[0]||manifest.end!==dates.at(-1)||manifest.end!==frozen.through||
    manifest.basis!=='USD regular-session split-adjusted OHLCV, excluding dividends'||
    Object.keys(manifest.errors).length||Object.keys(manifest.symbols).length!==618||
    symbols.length!==617||new Set(symbols).size!==617||sectors.size!==617||
    symbols.some(k=>!sectors.has(k)))throw Error('Invalid universe or input source');
  // Check whole-file provenance, then fence the development process at
  // 2024-12-31: its panel has no later slots, even for horizon settlement.
  const size=dev?dates.findIndex(d=>d>='2025-01-01'):dates.length;
  const calendar=new Map(dates.map((d,i)=>[d,i]));
  const pool=new Map();
  let spy,bars=0,gaps=0,keys='';
  for(const ticker of ['SPY',...symbols]){
    const meta=manifest.symbols[ticker];
    const series=verifySeries(ticker,read('research-data/daily/'+ticker+'.json'),meta);
    keys+=ticker+' '+meta.sha256+'\n';
    bars+=series.length;
    gaps+=meta.gaps.length;
    const slots=align(series,calendar).slice(0,size);
    if(ticker==='SPY')spy=slots;
    else pool.set(ticker,slots);
  }
  if(!size||hash(keys)!==frozen.data||bars!==frozen.bars||gaps!==frozen.gaps||spy.some(b=>!b))
    throw Error('Input drift');
  return {pool,spy,dates:dates.slice(0,size)};
}
