// Optional, read-only first-observation research. Do not import in the UI,
// cloud worker or production release. No vendor credentials or raw files.
import {existsSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {setTimeout as wait} from 'node:timers/promises';
import acceptance from '../../scripts/acceptance.cjs';
import {closedBars} from '../../backend/live/publish.mjs';
import {symbols} from '../horizons/live.mjs';
import {chartURL} from '../horizons/download.mjs';
import universe from '../universe.json' with {type:'json'};
import {buildSignal,createOnce,frozenModels,receipt,signalWindow,verifyReceipt,work} from './shadow.mjs';

const minute=60_000;
const destination=join(work,'private-signals');
const fatal=new Set([401,403,429]);
const transportFaults=new Set(['ECONNRESET','ETIMEDOUT','UND_ERR_CONNECT_TIMEOUT','UND_ERR_SOCKET']);

// One missing row is reported as missing, never retried or filled. A
// refusal, unsafe redirect, configuration error or code defect must abort.
export function missingObservation(error){
  return ['TimeoutError','AbortError','SyntaxError'].includes(error?.name)||
    (error instanceof TypeError&&error.message==='fetch failed'&&transportFaults.has(error.cause?.code));
}

export function dailyURL(ticker,window,now){
  if(!Number.isSafeInteger(now)||now<window.close+minute||now>=window.nextOpen)
    throw Error('Outside collection window');
  const url=chartURL(ticker);
  url.searchParams.set('period1',String(Date.parse(window.dates[0])/1000));
  // No next-session records even if the job runs before the next open.
  url.searchParams.set('period2',String(Math.floor((window.close+minute)/1000)));
  return url;
}

export async function requestDay(ticker,window,fetcher=fetch,clock=Date.now,onSplits=()=>{}){
  const url=dailyURL(ticker,window,clock());
  const response=await fetcher(url,{redirect:'error',signal:AbortSignal.timeout(12000),
    headers:{'Accept':'application/json','User-Agent':'WzyTrade/2.7 study (single closing observation)'}});
  if(fatal.has(response.status))throw Error('Provider refused access '+response.status);
  if(!response.ok)return null;
  const payload=await response.json();
  const at=clock();
  if(at>=window.nextOpen)throw Error('Next session started');
  const bars=closedBars(ticker,payload,new Set(window.dates),window.close,at);
  if(bars?.at(-1)?.date!==window.day)return null;
  // closedBars has already validated the provider identity and every action.
  const splits=Object.values(payload.chart.result[0].events?.splits??{}).map(e=>({
    date:new Date(e.date*1000).toISOString().slice(0,10),ratio:e.numerator/e.denominator
  })).sort((a,b)=>a.date.localeCompare(b.date));
  onSplits(ticker,splits);
  return bars;
}

// Start at most one request per 900 ms. Wait for benchmark validation before
// fetching stocks. No rotating hosts, no retries on refusal or rate limits.
export async function gather(window){
  const histories={},splits={};
  const load=t=>requestDay(t,window,fetch,Date.now,(k,v)=>{splits[k]=v});
  const begin=Date.now();
  histories.SPY=await load('SPY');
  if(histories.SPY?.length!==253)throw Error('Benchmark not ready');
  let lastStart=begin,index=0,done=0,failed=0,stopped=false;
  let slot=Promise.resolve();
  async function reserve(){
    const waitForTurn=slot.then(async()=>{
      while(!stopped&&Date.now()-lastStart<900)await wait(900-Date.now()+lastStart);
      lastStart=Date.now();
    });
    slot=waitForTurn;
    await waitForTurn;
  }
  async function loadOne(){
    while(index<symbols.length&&!stopped){
      const i=index++;
      await reserve();
      if(stopped)return;
      if(Date.now()>=window.nextOpen-minute){stopped=true;throw Error('Close discovery expired')}
      const key=symbols[i];
      let bars;
      try{bars=await load(key)}
      catch(e){
        if(!missingObservation(e)){
          stopped=true;
          throw e;
        }
      }
      if(bars)histories[key]=bars;
      else if(++failed>61){stopped=true;throw Error('Coverage cannot reach 556')}
      if(++done%100===0||done===symbols.length)
        console.log('Reviewed',done,'of',symbols.length,'no current valid bar',failed);
    }
  }
  await Promise.all([loadOne(),loadOne()]);
  return {begin,histories,splits};
}

export async function main(){
  const api=await acceptance.contracts();
  const window=signalWindow(api,Date.now());
  if(window.day<=universe.dates.at(-1)||!window.day.startsWith('2026-12-'))
    throw Error('Outside the registered prospective quarter');
  if(existsSync(join(destination,window.day)))throw Error('Signal already archived');
  const models=frozenModels();
  const {begin,histories}=await gather(window);
  const record=buildSignal(window,models,histories,begin);
  const proof=receipt(record);
  verifyReceipt(api,proof);
  createOnce(destination,window.day,record);
  console.log(JSON.stringify(proof,null,2));
}

if(process.argv[1]&&pathToFileURL(resolve(process.argv[1])).href===import.meta.url){
  if(process.argv.length!==2)throw Error('No backdating or parameter overrides');
  await main();
}
