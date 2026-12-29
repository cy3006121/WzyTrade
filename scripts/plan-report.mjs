// Supplemental, read-only batch in the existing close check. Only aggregate
// outcomes leave this process. Neither an order service nor a training input.
import {setTimeout as pause} from 'node:timers/promises';
import {closedBars} from '../backend/live/publish.mjs';
import {symbolFor} from '../research/horizons/bar-policy.mjs';
import {symbols} from '../research/horizons/live.mjs';
import {align,round} from '../research/horizons/model.mjs';
import {simulate} from '../research/performance/execution.mjs';
import {planStats,statistics,tradeStats} from '../research/performance/metrics.mjs';

const periods={short:15,medium:63,long:252};
const minute=60000;
const known=new Set(['SPY',...symbols]);
const source='https://query1.finance.yahoo.com/v8/finance/chart/';
const refuse=new Set([401,403,429]);

// Rank BEFORE reading any subsequent data. Do not refill an untradeable
// position with a lower-ranked ticker. A null plan is a canceled slot.
export function shortlist(rows){
  return Object.entries(rows).map(([ticker,[r]])=>({ticker,score:r.prediction,levels:r.plan}))
    .filter(r=>r.score>0)
    .sort((a,b)=>b.score-a.score||a.ticker.localeCompare(b.ticker,'en'))
    .slice(0,10).map(({ticker,levels})=>({ticker,levels}));
}

export async function cohorts(api,current,manifest,get,now){
  const {asOf,sessions}=current;
  const paths=api.historyPaths(manifest,asOf,now);
  const last=manifest.entries.at(-1);
  if(!last||last.asOf!==asOf||last.revision!==current.revision||last.publishedAt!==current.publishedAt)
    throw Error('Unaligned manifest');
  const rows=[];
  for(const [key,days] of Object.entries(periods)){
    const signal=sessions.at(-days-1),entry=sessions.at(-days);
    const first=paths.find(p=>p.asOf===signal);
    const row={key,days,signal,entry,exit:asOf};
    if(!first){
      rows.push({...row,status:signal<manifest.entries[0].asOf?'pending':'unavailable'});
      continue;
    }
    if(Date.parse(first.publishedAt)>=api.sessionTimes(entry).open){
      rows.push({...row,status:'late'});
      continue;
    }
    const original=api.parseClose(await get(first.url),now);
    if(original.revision!==1||original.asOf!==signal||original.publishedAt!==first.publishedAt||
      original.version?.weightsSha256!==current.version?.weightsSha256||
      original.version?.model!==current.version?.model||!original.version||original.source!=='Yahoo Finance')
      throw Error('Unverified original');
    rows.push({...row,status:'due',plans:shortlist(original.horizons[key].rows)});
  }
  return rows;
}

// Validate the split timeline independently against the public close. All
// later splits must be applied to the original *rounded* levels exactly once.
export function sourceSeries(ticker,payload,current,now){
  const {sessions,splits,splitVerified,asOf}=current;
  const bars=closedBars(ticker,payload,new Set(sessions),Date.parse(current.closeAt),now);
  if(bars?.at(-1)?.date!==asOf)return null;
  const events=Object.values(payload.chart.result[0].events?.splits??{})
    .map(v=>({date:new Date(v.date*1000).toISOString().slice(0,10),ratio:v.numerator/v.denominator}))
    .filter(e=>e.date>=sessions[0]).sort((a,b)=>a.date.localeCompare(b.date));
  if(ticker!=='SPY'&&(!splitVerified?.includes(ticker)||
    JSON.stringify(events)!==JSON.stringify(splits?.[ticker]??[])))return null;
  const calendar=new Map(sessions.map((d,i)=>[d,i]));
  return {bars:align(bars,calendar),events};
}

function adjusted(plan,series,t,signal){
  const ratio=series.events.filter(e=>e.date>signal).reduce((x,e)=>x*e.ratio,1);
  if(!Number.isFinite(ratio)||ratio<=0||!series.bars[t]||
    Math.abs(series.bars[t].close*ratio-plan.buyHigh)>.005001)return null;
  const prices=Object.entries(plan).map(([key,price])=>[key,price/ratio]);
  if(prices.some(([,price])=>!Number.isFinite(price)||price<=0))return null;
  return Object.fromEntries(prices);
}

export function measure(row,dates,series){
  if(row.status!=='due')return row;
  const {plans,...meta}=row;
  const {days,signal,entry,exit}=meta;
  const t=dates.length-days-1;
  if(t<0||dates[t]!==signal||dates[t+1]!==entry||dates.at(-1)!==exit)
    throw Error('Unsettled session');
  const missing={...meta,status:'incomplete'};
  const spy=series.get('SPY')?.bars;
  if(!spy||spy.length!==dates.length||spy.slice(t+1).some(v=>!v))return missing;
  const pool=new Map(),choices={ridge:[],spy:[{ticker:'SPY'}]};
  for(const {ticker,levels} of plans){
    if(!levels){choices.ridge.push({ticker,levels:null});continue}
    const input=series.get(ticker);
    if(!input||input.bars.length!==dates.length)return missing;
    const verified=adjusted(levels,input,t,signal);
    if(!verified)return missing;
    pool.set(ticker,input.bars);
    choices.ridge.push({ticker,levels:verified});
  }
  const data={dates,pool,spy},schedule=[{t,choices}];
  const ledger=simulate(data,schedule,days,{strategy:'swing',feeBps:10});
  const benchmark=simulate(data,schedule,days,{strategy:'spy',feeBps:10});
  if(ledger.status!=='complete'||benchmark.status!=='complete')return missing;
  const {netPct,maxDrawdownPct}=statistics(ledger,benchmark).summary;
  const {planned,filled,fillPct,expired,canceled,stop,tp1,tp2,timeExit}=planStats(ledger);
  return {...meta,status:'settled',planned,filled,fillPct,expired,canceled,stop,tp1,tp2,timeExit,
    netPct,maxDrawdownPct,winPct:tradeStats(ledger).winPct,spyPct:round(benchmark.rounds[0].netPct)};
}

export async function prices(current,rows,fetcher=fetch,wait=pause,clock=Date.now){
  const due=rows.filter(r=>r.status==='due');
  const inputs=new Map();
  if(!due.length)return inputs;
  const tickers=new Set(['SPY',...due.flatMap(r=>r.plans.filter(t=>t.levels).map(t=>t.ticker))]);
  const close=Date.parse(current.closeAt);
  if(!Number.isFinite(close)||clock()<close+45*minute||tickers.size>31||[...tickers].some(t=>!known.has(t)))
    throw Error('Invalid input scope');
  for(const ticker of tickers){
    if(ticker!=='SPY')await wait(1000);
    const url=new URL(symbolFor(ticker),source);
    url.search=new URLSearchParams({interval:'1d',period1:Date.parse(current.sessions[0])/1000,
      period2:(close+5*minute)/1000,events:'splits',includePrePost:'false'});
    const r=await fetcher(url,{redirect:'error',signal:AbortSignal.timeout(9000),
      headers:{'User-Agent':'WzyTrade/2.7 (daily plan verification)'}});
    if(refuse.has(r.status))break;
    const series=r.ok?sourceSeries(ticker,await r.json(),current,clock()):null;
    if(series)inputs.set(ticker,series);
    else if(ticker==='SPY')break;
  }
  return inputs;
}

const labels={pending:'尚未到期',unavailable:'缺少首版',late:'發布逾時',incomplete:'行情或拆股待核'};
const pct=v=>Number.isFinite(v)?v.toFixed(2)+'%':'—';
export function summary(rows){
  const text=['### P1 波段計畫 · 本日到期的首版訊號','',
    '|持有上限|訊號日|狀態|成交／計畫|成交率|費後報酬|SPY 同期|最大回撤|勝率|停損／第二目標／到期|',
    '|---|---|---|---:|---:|---:|---:|---:|---:|---:|'];
  for(const row of rows){
    const ok=row.status==='settled';
    text.push('|'+[row.days+' 日',row.signal,ok?'已核對':labels[row.status],ok?row.filled+'/'+row.planned:'—',
      pct(row.fillPct),pct(row.netPct),pct(row.spyPct),pct(row.maxDrawdownPct),pct(row.winPct),
      ok?[row.stop,row.tp2,row.timeExit].join('/'):'—'].join('|')+'|');
  }
  return [...text,'','採開盤前已發布的 H1 正分前十檔，依 P1 日線規則驗算，每邊費用 10 bp。'+
    '以 Yahoo Finance 當次拆股調整日線重算，缺少必要行情則不計報酬。各日部位重疊，不能加總或視為實際下單。'].join('\n');
}

export async function report(api,asOf){
  const get=async url=>{
    const r=await fetch(url,{redirect:'error',signal:AbortSignal.timeout(15000)});
    if(!r.ok)throw Error('Public document unavailable');
    return r.json();
  };
  const current=api.parseClose(await get(api.closeUrl));
  if(current.asOf!==asOf||!current.version||current.source!=='Yahoo Finance')throw Error('Unverified close');
  const manifest=await get(api.publicResource('manifest.json'));
  const rows=await cohorts(api,current,manifest,get,Date.now());
  const series=await prices(current,rows);
  const results=rows.map(r=>measure(r,current.sessions,series));
  return {text:summary(results),warning:results.some(r=>!['settled','pending'].includes(r.status))};
}
