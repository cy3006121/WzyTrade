// Isolated worker contract exercise with in-memory Supabase, Deno and source
// fixtures. No production credentials, integrations, market data or writes.
import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash,randomBytes} from 'node:crypto';
import {build} from 'esbuild';
import {runInNewContext} from 'node:vm';
import universe from '../research/universe.json' with {type:'json'};
import listings from '../lib/listings.json' with {type:'json'};

const today='2026-12-18';
const symbols=[...listings,{ticker:'SPY',exchange:'Arca'}];
const venues={NASDAQ:'NMS',NYSE:'NYQ',AMEX:'ASE',BATS:'BTS',Arca:'PCX'};
const iso=(day,hour)=>day+'T'+hour+':00Z';
const sessions=[...universe.dates.slice(-255),'2026-12-21'].map(day=>({
  session_date:day, opens_at:iso(day,'14:30'), closes_at:iso(day,day==='2026-11-27'?'18:00':'21:00')
}));
const stamp=date=>Date.parse(date)/1000;
const dates=sessions.slice(-254,-1).map(s=>stamp(s.opens_at));
const identity=({ticker,exchange})=>({
  symbol:ticker.replace('.','-'),currency:'USD',exchangeTimezoneName:'America/New_York',
  exchangeName:venues[exchange],instrumentType:ticker==='SPY'?'ETF':'EQUITY'
});
function staged(row){
  const delta=row.ticker.charCodeAt(0)/10;
  const price=dates.map((_,i)=>20+delta+Math.sin(i+delta));
  const quote={open:price,high:price.map(p=>p+1),low:price.map(p=>p-1),close:price,volume:dates.map((_,i)=>1000+i)};
  const result={meta:{...identity(row),regularMarketTime:stamp(iso(today,'21:00')),dataGranularity:'1d'},
    indicators:{quote:[quote]},timestamp:dates};
  return {ticker:row.ticker,payload:{chart:{result:[result]}}};
}

async function worker(options){
  const files=new Map(),calls=[];
  const key=randomBytes(32).toString('hex');
  const hash=createHash('sha256').update(key).digest('hex');
  const secretMessage='private cause';
  const db={
    from(name){
      const filters={};
      return {
        select(){return this},
        eq(k,v){filters[k]=v; return this},
        gt(){filters.future=true;return this},
        lte(){return this},
        order(){return this},
        async limit(){
          if(name==='alphaswing_callers')return {data:filters.token_hash===hash&&filters.purpose==='cron'?[{}]:[]};
          if(name==='market_sessions')return {data:filters.future?sessions.slice(-1):sessions.slice(0,-1).reverse()};
          throw Error('Unknown table');
        }
      };
    },
    async rpc(name,args){
      calls.push([name,args]);
      switch(name){
        case 'wzy_live_start':return {data:options.busy?null:{token:1,attempts:1}};
        case 'wzy_live_finish':return {data:true};
        case 'wzy_rate_limited':return {data:options.limited};
        case 'wzy_quote_inputs':return {data:options.limited?[]:listings.map(row=>{
          const meta=identity(row);
          return {symbol:meta.symbol,meta:{...meta,regularMarketPrice:21,previousClose:20,
            regularMarketTime:options.now/1000,range:'1d',dataGranularity:'5m'}};
        })};
        case 'wzy_close_review':return {data:null};
        case 'wzy_analytics_inputs':return {data:listings.slice(args.offset_rows,args.offset_rows+20).map(staged)};
        case 'wzy_close_inputs':return {data:symbols.slice(args.offset_rows,args.offset_rows+20).map(s=>options.missing===s.ticker?{ticker:s.ticker,payload:null}:staged(s))};
        default:throw Error('Unknown RPC');
      }
    },
    storage:{
      async getBucket(name){return {data:{public:name==='wzytrade-live-public'}}},
      from(bucket){
        const storageKey=path=>bucket+'/'+path;
        return {
          async download(path){
            const content=files.get(storageKey(path));
            return content?{data:new Blob([content])}:{error:{message:'not found'}};
          },
          async list(){return {data:[]}},
          async upload(path,text,opts){
            if(options.fail===path)return {error:{message:secretMessage}};
            if(!opts.upsert&&files.has(storageKey(path)))throw Error('already exists');
            if(text.includes(secretMessage)||text.includes(hash)||text.includes(key))throw Error('unexpected metadata');
            files.set(storageKey(path),text);
            return {data:{}};
          }
        };
      }
    }
  };
  const {outputFiles}=await build({entryPoints:['backend/live/worker.mjs'],platform:'neutral',
    format:'cjs',target:'es2022',write:false,minify:true,bundle:true,external:['npm:*']});
  let handler;
  const Deno={serve:f=>{handler=f},env:{get:()=>undefined}};
  class Clock extends Date {
    constructor(...args){super(...(args.length?args:[options.now]))}
    static now(){return options.now}
  }
  runInNewContext(outputFiles[0].text,{
    Deno,Date:Clock,TextEncoder,crypto,Response,require:name=>{
      if(!name.startsWith('npm:@supabase/supabase-js@'))throw Error('No external modules');
      return {createClient:()=>db};
    }
  });
  const request=(mode,token=key,method='POST')=>handler(new Request('https://worker.invalid',{
    method,body:method==='POST'?JSON.stringify({mode}):undefined,headers:{'x-alphaswing-token':token}
  }));
  const read=(path,bucket='wzytrade-live-public')=>JSON.parse(files.get(bucket+'/'+path));
  return {files,request,read,calls};
}

test('Worker enforces scheduler auth, leases, throttling and redacted health reports',async()=>{
  const options={now:Date.parse(iso(today,'14:34'))};
  const {request,read,files,calls}=await worker(options);
  assert.equal((await request('market','bad','GET')).status,405);
  assert.equal((await request('market','bad')).status,403);
  assert.equal((await request('market','a'.repeat(64))).status,403);
  assert.equal((await request('other')).status,400);
  assert.equal(files.size+calls.length,0);
  options.busy=true;
  assert.equal((await (await request('market')).json()).state,'busy');
  assert.equal(files.size,0);
  options.busy=false;
  const response=await request('market');
  assert.equal(response.status,200);
  assert.equal(read('market.json').groups.all.count,617);
  assert.equal(read('health.json').market.status,'ok');
  const audit=read('checks/'+today+'.json');
  assert.equal(audit.samples.length,1);
  assert.equal(audit.samples[0].sectors.length,11);
  assert.equal(audit.summary.firstPass,null);
  options.now+=300000;
  options.limited=true;
  const limited=await request('market');
  assert.equal(limited.status,503);
  assert.equal((await limited.json()).reason,'RATE_LIMIT');
  assert.equal(read('health.json').market.status,'failed');
  assert.equal(read('health.json').market.reason,'RATE_LIMIT');
  options.limited=false;
  options.fail='market.json';
  const failed=await request('market');
  assert.deepEqual(await failed.json(),{mode:'market',reason:'UPLOAD_ERROR'});
  assert.equal(read('health.json').market.reason,'UPLOAD_ERROR');
  assert.equal(Date.parse(read('market.json').updatedAt),options.now-300000);
  assert.equal(calls.at(-1)[1].outcome,'failed');
});

test('Bundled worker publishes independent public and private files accepted by browser parsers',async()=>{
  const options={now:Date.parse(iso(today,'22:00'))};
  const {request,read,files,calls}=await worker(options);
  const response=await request('close');
  const body=await response.json();
  assert.equal(response.status,200,body.reason);
  assert.equal(body.state,'published');
  assert.equal(calls.filter(([k])=>k==='wzy_close_inputs').length,31);
  assert.ok(files.has('wzytrade-research-private/forward/'+today+'/r1.json'));
  assert.equal(read('state.json','wzytrade-research-private').asOf,today);
  assert.equal(read('risk.json').asOf,today);
  assert.ok(read('risk.json').names.length>600);
  assert.equal(read('charts.json').dates.length,64);
  assert.equal((await request('analytics')).status,503);
  const digest=await request('reports');
  const data=await digest.json();
  assert.equal(digest.status,200,data.reason);
  assert.equal(read('performance.json').asOf,today);
  assert.deepEqual(read('performance.json').active,{});
  assert.equal(read('performance.json').decisions.short.equity.action,'KEEP_BASELINE');
  for(const [name,text] of files){
    if(name.startsWith('wzytrade-live-public/'))assert.doesNotMatch(text,/"(?:points|open|high|low|close|volume|payload|timestamp|indicators)":\s*(?:\[|\d)/);
    assert.ok(Buffer.byteLength(text)<2_000_000);
  }
  const {outputFiles}=await build({stdin:{contents:"export * from './lib/live-feed';export * from './lib/live-support';",
    resolveDir:process.cwd()},bundle:true,write:false,platform:'node',format:'esm'});
  const api=await import('data:text/javascript;base64,'+Buffer.from(outputFiles[0].contents).toString('base64'));
  const asOf=options.now;
  const close=api.parseClose(read('close.json'),asOf);
  assert.deepEqual(Object.values(close.horizons).map(h=>h.count),body.counts);
  assert.equal(api.parseHealth(read('health.json'),asOf).close.asOf,today);
  assert.equal(api.parseLean(read('trends.json'),asOf).counts.short,body.counts[0]);
  assert.equal(api.parseForward(read('forward.json'),asOf).periods.short.n,0);
  assert.equal(api.historyPaths(read('manifest.json'),'2026-12-21',asOf).length,1);
});

test('Pre-open repair adds only missing signals and leaves the first prediction and forward ledger untouched',async()=>{
  const options={now:Date.parse(iso(today,'22:00')),missing:'TSM'};
  const {request,read,files}=await worker(options);
  assert.equal((await request('close')).status,200);
  const old=read('close.json'),original=read('history/'+today+'/r1.json');
  assert.equal(old.issues.TSM,'NO_RESPONSE');
  const forward=files.get('wzytrade-live-public/forward.json');
  assert.equal((await request('repair')).status,503);
  options.now=Date.parse('2026-12-19T11:10:00Z');
  options.missing=null;
  const response=await request('repair');
  const result=await response.json();
  assert.equal(response.status,200,result.reason);
  const amended=read('close.json');
  assert.deepEqual(amended.amendment.added,['TSM']);
  assert.equal(read('charts.json').revision,2);
  assert.equal(read('risk.json').input,amended.version.inputSha256);
  assert.ok(read('risk.json').names.includes('TSM'));
  assert.equal(Object.keys(read('models/latest-risk.json','wzytrade-research-private').values).length,0);
  assert.equal(amended.revision,2);
  assert.equal(amended.horizons.short.count,old.horizons.short.count+1);
  assert.ok(amended.horizons.short.rows.TSM);
  assert.deepEqual(amended.trends,old.trends);
  assert.deepEqual(read('history/'+today+'/r1.json'),original);
  assert.equal(files.get('wzytrade-live-public/forward.json'),forward);
  assert.equal((await request('repair')).status,200);
  assert.equal(read('close.json').revision,2);
  const metrics=await request('analytics');
  assert.equal(metrics.status,200);
  assert.equal(read('charts.json').revision,2);
  assert.ok(read('risk.json').names.includes('TSM'));
  assert.deepEqual(read('close.json'),amended);
  assert.equal(files.get('wzytrade-live-public/forward.json'),forward);
  options.now=Date.parse('2026-12-21T14:30:00Z');
  assert.equal((await request('repair')).status,503);
});
