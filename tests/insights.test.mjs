// Isolated arithmetic and delivery contracts only. No quotes, accounts or
// outbound requests. Performance and coverage reports use real feeds only.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {build} from 'esbuild';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
import {centered,correlations,normalized,metrics,publishMetrics} from '../backend/live/analytics.mjs';
import {capability,random,validPacket,destination,subscription,digest,seal,unseal,evaluate,deliver} from '../backend/private-desk/notify.mjs';
import universe from '../research/universe.json' with {type:'json'};
import study from '../research/lifecycle/study.json' with {type:'json'};
import registry from '../lib/model-registry.json' with {type:'json'};
import {digestWindows} from '../backend/live/reports.mjs';
const {outputFiles}=await build({stdin:{contents:['portfolio-insights','performance-gate','personal-ledger',
  'plan-status','private-client','analysis-tools'].map(f=>"export * from './lib/"+f+"';").join('\n'),resolveDir:process.cwd()},
  bundle:true,format:'esm',platform:'node',write:false});
const api=await import('data:text/javascript;base64,'+Buffer.from(outputFiles[0].contents).toString('base64'));
const sessions=universe.dates.slice(-253),day=sessions.at(-1);
const iso=day+'T22:00:00Z',now=Date.parse(iso)+60000;
const emptyRows=()=>({rows:{},count:610});
const periods=api.periods;
const version={weightsSha256:registry.weightsSha256,inputSha256:'a'.repeat(64),features:registry.features,model:registry.model};
const doc={sessions,revision:1,asOf:day,version,publishedAt:iso,
  horizons:Object.fromEntries(periods.map(p=>[p,emptyRows()]))};
const surface=Array.from({length:64},(_,i)=>{
  const v=100+Math.sin(i/3);
  return {date:sessions.at(i-64),open:v,high:v+1,low:v-1,close:v,volume:50000};
});

test('Index candles never bridge a gap or invent volume; zero-variance history is not a correlation',()=>{
  const gap=surface.map((v,i)=>i===42?null:v);
  const tape=normalized(gap);
  assert.equal(tape[0][3],1000);
  assert.equal(tape[42],null);
  assert.equal(tape[52][4],null);
  assert.equal(tape[53][4],10);
  assert.equal(centered(gap),null);
  assert.equal(centered(surface.map(()=>({close:1}))),null);
  const a=centered(surface);
  assert.equal(correlations([a,a])[0],10000);
  assert.equal(correlations([a,{x:a.x.map(v=>-v)}])[0],-10000);
  assert.equal(normalized([...surface.slice(0,-1),null]),null);
});

test('Common-day portfolio risk, sector exposure and safe missing-data results',()=>{
  const matrix={asOf:day,names:['AAPL','MSFT','TSM'],vol:[20,40,30],pairs:[5000,100,-6000]};
  assert.equal(api.rho(matrix,1,2),-.6);
  assert.equal(api.rho(matrix,0,1),.5);
  assert.equal(api.rho(matrix,2,0),.01);
  assert.equal(api.rho(matrix,-1,2),null);
  const h=matrix.names.slice(0,2).map(ticker=>({ticker,quantity:1,marketValue:50}));
  const x=api.exposure(h,matrix,day);
  const sameDay={...matrix,revision:2,input:'b'.repeat(64)};
  assert.equal(api.exposure(h,sameDay,day,sameDay).volatility,x.volatility);
  for(const model of [{...sameDay,revision:1},{...sameDay,input:'a'.repeat(64)},{...sameDay,input:undefined}])
    assert.equal(api.exposure(h,sameDay,day,model).volatility,null);
  assert.equal(x.hhi,.5);assert.equal(x.effective,2);assert.equal(x.groups[0].weight,1);
  assert.ok(Math.abs(x.volatility-Math.sqrt(700))<1e-10);
  assert.equal(api.exposure(h,matrix,'2026-12-17').volatility,null);
  assert.equal(api.exposure([...h,{ticker:'NOK',quantity:1,marketValue:100}],matrix,day).volatility,null);
  assert.equal(api.exposure([...h,{ticker:'NOK',quantity:1,marketValue:null}],matrix,day),null);
  assert.equal(api.exposure([{ticker:'NOK',paused:'short'}],matrix,day),null);
});

test('Browser checks input shape, calendar, boundary and symmetry before plotting',async()=>{
  const histories=Object.fromEntries(universe.symbols.map(t=>[t,surface]));
  const {risk,charts}=metrics(doc,histories);
  assert.equal(api.parseCandles(charts,now).asOf,day);
  assert.equal(api.parseMatrix(risk,now).pairs.length,risk.names.length*(risk.names.length-1)/2);
  assert.throws(()=>api.parseMatrix({...risk,pairs:[1]},now));
  assert.throws(()=>api.parseMatrix({...risk,names:risk.names.map(()=>risk.names[0])},now));
  assert.throws(()=>api.parseMatrix(risk,now-3600000));
  assert.throws(()=>api.parseCandles({...charts,dates:charts.dates.slice().reverse()},now));
  assert.throws(()=>api.parseCandles({...charts,rows:{...charts.rows,NOK:Array(64).fill([1000,900,700,1000,null])}},now));
  const memory={read:async()=>({...charts,revision:2}),write:async()=>assert.fail('stale write')};
  await assert.rejects(publishMetrics(memory,doc,histories),/Stale/);
});

const trade=(id,date,side='buy',quantity=2)=>({id,ticker:'NOK',side,date,quantity,price:15,fee:0,plan:'NOK/short/'+sessions.at(-6)});
test('Plan board requires explicit linked trades and never invents a fill from a reference price',()=>{
  const p={ticker:'NOK',period:'short',close:15,asOf:sessions.at(-6),levels:{buyLow:14,buyHigh:15,stop:12,tp1:17,tp2:20}};
  const series={asOf:day,sessions,days:15,splitVerified:['NOK'],splits:{},rows:{NOK:[{asOf:day,prediction:1,close:22}]}};
  const x={short:series};
  const a=trade(1,sessions.at(-5)),b=trade(2,sessions.at(-3),'sell',1),c=trade(3,day,'sell',1);
  assert.equal(api.planStatus(x,p,[]).stage,'expired');
  assert.equal(api.planStatus(x,p,[{...a,plan:undefined}]).stage,'expired');
  assert.equal(api.planStatus(x,p,[a]).stage,'held');
  assert.match(api.planStatus(x,p,[a]).note,/第二目標/);
  assert.equal(api.planStatus(x,p,[a,b]).stage,'partial');
  assert.equal(api.planStatus(x,p,[a,b,c]).stage,'closed');
  assert.equal(api.planStatus(x,p,null).stage,'review');
  assert.equal(api.validTrade({...a,date:p.asOf}),false);
  assert.equal(api.validTrade({...a,ticker:'AMD'}),false);
  assert.match(api.validateChange([a,b,c],[b,c],series,1),/計畫/);
  assert.equal(api.validateChange([a,b],[a,b,c],series,3),null);
  const active={...series.rows.NOK[0],prediction:-4,h1Prediction:2,plan:p.levels};
  series.rows.NOK=[active];
  assert.equal(api.rankedPlans(x,'short')[0].row.prediction,2);
  active.swing={prediction:.3,selected:true};
  assert.equal(api.rankedPlans(x,'short')[0].row.prediction,.3);
});

test('Ledger pairing uses random scoped credentials, authenticated encryption and revision checks',async()=>{
  const code=api.pairingCode(),x=await api.connect(code),y=await api.connect(code),z=await api.connect(api.pairingCode());
  assert.equal(x.key.extractable,false);
  assert.ok(capability(x.auth)&&x.auth!==x.id&&x.auth!==code.slice(5));
  const item=trade(1,day);
  const a=await api.lock(x,1,[{...item,other:'unrelated'}]),b=await api.lock(y,1,[item]);
  assert.ok(validPacket(a));assert.notEqual(a.iv,b.iv);assert.notEqual(a.data,b.data);
  assert.deepEqual(await api.unlock(y,1,a),[item]);
  await assert.rejects(api.unlock(z,1,a));
  await assert.rejects(api.unlock(y,2,a));
  await assert.rejects(api.unlock(y,1,{...a,iv:b.iv}));
  await assert.rejects(api.connect('bad code'));
  assert.equal(validPacket({...a,extra:[]}),false);
  assert.throws(()=>api.canonical([item,item]));
  const shadow={revision:5,content:'first'};
  assert.equal(api.syncDirection(shadow,'first',6,'next'),'download');
  assert.equal(api.syncDirection(shadow,'changed',5,'first'),'upload');
  assert.equal(api.syncDirection(shadow,'changed',6,'other'),'conflict');
  assert.equal(api.syncDirection(shadow,'changed',5,'other'),'conflict');
  assert.equal(api.syncDirection(shadow,'first',0,null),'conflict');
});

test('Endpoint validation, scoped subscription encryption and no out-of-scope delivery',async()=>{
  const url='https://fcm.googleapis.com/fcm/send/isolated-subscription';
  for(const bad of ['http://example.org/','https://fcm.googleapis.com.example.org/fcm/send/subscription',
    url+'?x=1',url+'#invalid','https://127.0.0.1/token','https://user@web.push.apple.com/not-permitted',
    'https://fcm.googleapis.com:8443/fcm/send/not-permitted'])assert.equal(destination(bad),false);
  assert.equal(destination(url),true);
  const pair=await crypto.subtle.generateKey({name:'ECDH',namedCurve:'P-256'},true,['deriveBits']);
  const keys={auth:api.encode(crypto.getRandomValues(new Uint8Array(16))),
    p256dh:api.encode(new Uint8Array(await crypto.subtle.exportKey('raw',pair.publicKey)))};
  const rule={ticker:'NOK',period:'short',condition:'positive',after:'2026-12-15',armed:true};
  const source={subscription:{endpoint:url,keys},week:true,month:false,rules:[rule]};
  const config={...await subscription(source),after:rule.after};
  await assert.rejects(subscription({...source,rules:[rule,rule]}));
  await assert.rejects(subscription({...source,rules:[{...rule,ticker:'UNKNOWN'}]}));
  const wrap=random(),id=await digest(random()),packet=await seal(wrap,id,config);
  assert.deepEqual(await unseal(wrap,id,packet),config);
  await assert.rejects(unseal(wrap,id+'x',packet));
  const close=(date,prediction)=>({...doc,asOf:date,horizons:{short:{rows:{NOK:[{prediction}]}}}});
  const report={asOf:day,revision:1,weights:version.weightsSha256,input:version.inputSha256,windows:{week:{final:true},month:{final:false}}};
  const a=evaluate(config,close('2026-12-16',1),report);
  assert.equal(a.message.kind,'alerts');
  assert.equal(evaluate(a.next,close('2026-12-17',1),report).message,null);
  const reset=evaluate(a.next,close('2026-12-17',-2),report);
  assert.equal(evaluate(reset.next,close(day,1),report).message.report,true);
  const body={packet,owner_id:id,version:1},finish=async args=>args.owner_id===id&&args.expected===1;
  const sent=await deliver(body,{wrap},close(day,1),report,async(s,p)=>{
    assert.deepEqual(Object.keys(p).sort(),['day','kind','report']);return 201;
  },finish);
  assert.equal(sent,'sent');
  assert.equal(await deliver(body,{wrap},close(day,1),report,async()=>410,finish),'expired');
  await assert.rejects(deliver(body,{wrap},close(day,1),report,async()=>503,()=>assert.fail('acknowledged outage')));
});

test('The worker only shows fixed, same-site notifications and never intercepts browsing',async()=>{
  const handlers={},events=[],scope='https://example.org/WzyTrade/';
  const self={registration:{scope,showNotification:async(title,options)=>events.push({title,options})},
    addEventListener:(name,f)=>handlers[name]=f,clients:{matchAll:async()=>[],openWindow:async uri=>events.push(uri)}};
  runInNewContext(readFileSync('public/sw.js','utf8'),{self,URL});
  assert.equal(handlers.fetch,undefined);
  let result;
  handlers.push({data:{json:()=>({day,kind:'alerts',symbol:'not displayed',url:'https://example.com/'})},waitUntil:p=>result=p});
  await result;
  assert.equal(events.length,1);assert.doesNotMatch(events[0].options.body,/not displayed/);
  handlers.notificationclick({notification:{close(){},data:{view:'https://example.com/'}},waitUntil:p=>result=p});
  await result;
  assert.equal(events[1],scope+'#performance');
});

test('No cached, mismatched or unqualified report can replace a validated publication',()=>{
  assert.deepEqual(periods.map(p=>api.earliestExit('2027-01-04',p,1)),['2027-01-26','2027-04-06','2028-01-04']);
  assert.deepEqual(periods.map(p=>api.earliestExit('2027-01-04',p,8)),['2027-06-28','2029-01-04',null]);
  assert.equal(api.earliestExit('2027-01-01','short',1),null);
  assert.deepEqual(api.gateReasons(['standard:RETURN','slippage:RETURN','NEW_REVISION']),
    ['淨報酬未同時高於零和原版（標準成本、加計滑價）','資料已補發']);
  const before={periods:Object.fromEntries(periods.map(p=>[p,{}])),asOf:day};
  const {windows}=digestWindows([],doc,before,{},'2026-12-21');
  const verdict=()=>({active:false,action:'KEEP_BASELINE',vetoes:['HISTORY'],rounds:0,band:null,outcome:null,
    drift:'pending',metrics:{n:0,sessions:0,missing:0,treeHit:null,hit:null,treeIC:null,baseIC:null,candidateIC:null,treeMAE:null,candidateMAE:null}});
  const d={schema:1,asOf:day,revision:1,input:version.inputSha256,weights:registry.weightsSha256,protocol:study.contract.protocol,
    version:study.contract.version,first:'2027-01-04',checkedAt:iso,monitor:{pass:false,best:0,samples:0},active:{},
    decisions:Object.fromEntries(periods.map(p=>[p,{count:610,closed:0,waiting:0,training:null,equity:verdict(),swing:verdict()}])),windows};
  assert.equal(api.parsePerformance(d,now).asOf,day);
  assert.equal(api.sameRelease(doc,d),true);
  const past={...windows.week,name:'2026-12-07',from:'2026-12-10',to:'2026-12-10',final:true};
  const archived={...d,archive:{week:[past],month:[]}};
  assert.equal(api.parsePerformance(archived,now).archive.week.length,1);
  for(const w of [[windows.week],[past,past],[{...past,final:false}],[{...past,name:'2026-12-08'}]]){
    assert.throws(()=>api.parsePerformance({...d,archive:{week:w,month:[]}},now));
  }
  const tree=structuredClone(d);
  const path={net:0,drawdown:0,sharpe:null,trades:0,rounds:1};
  tree.decisions.short.equity.control={missing:0,paths:{standard:path,double:path,slippage:path}};
  assert.equal(api.parsePerformance(tree,now).decisions.short.equity.control.paths.double.rounds,1);
  tree.decisions.short.equity.control.paths.slippage={...path,rounds:0};
  assert.throws(()=>api.parsePerformance(tree,now));
  for(const invalid of [{protocol:'b'.repeat(64)},{first:'2026-12-19'},{active:{short:{equity:{}}}},{weights:'x'}])
    assert.throws(()=>api.parsePerformance({...d,...invalid},now));
  assert.equal(api.sameRelease(doc,{...d,input:'b'.repeat(64)}),false);
  const tampered=structuredClone(d);
  tampered.windows.week.periods.short.hit=0;
  assert.throws(()=>api.parsePerformance(tampered,now));
  const health={close:{status:'ok',asOf:day,checkedAt:iso}};
  assert.equal(api.applyDeployment(doc,d,health,false,now),doc);
  d.first=day;
  d.active.short={equity:{model:'H4'}};
  Object.assign(d.decisions.short.equity,{active:true,action:'PROMOTE',vetoes:[],rounds:42});
  assert.equal(api.applyDeployment(doc,d,health,true,now),doc);
});

test('Web Push edge handler denies cross-origin, malformed and unauthenticated requests before any storage operation',async()=>{
  const {outputFiles}=await build({entryPoints:['backend/private-desk/worker.mjs'],platform:'neutral',
    format:'cjs',target:'es2022',write:false,minify:true,bundle:true,external:['npm:*']});
  let action,called=0;
  const db={storage:{from:()=>({})},rpc:async(name,args)=>{
    called++;assert.equal(name,'wzy_exchange_box');assert.equal(args.box,'ledger');
    assert.equal(args.action,'read');assert.match(args.owner_id,/^[a-f0-9]{64}$/);
    return {data:{state:'absent',revision:0}};
  }};
  runInNewContext(outputFiles[0].text,{
    Deno:{serve:cb=>{action=cb},env:{get:()=>undefined}},TextEncoder,TextDecoder,crypto,atob,btoa,URL,Response,
    require:name=>name==='npm:web-push@3.6.7'?{}:{createClient:()=>db},
  });
  const origin='https://cy3006121.github.io';
  const request=(data,from=origin,token='')=>action(new Request('https://worker.invalid',{
    method:'POST',headers:{'content-type':'application/json',origin:from,'x-wzy-access':token},body:JSON.stringify(data)
  }));
  const read={mode:'ledger',action:'read',expected:0};
  assert.equal((await request({mode:'dispatch'})).status,403);
  assert.equal((await request(read)).status,403);
  assert.equal((await request(read,'https://elsewhere.invalid',random())).status,403);
  assert.equal((await request({...read,action:'put',packet:{ticker:'NOK'}},origin,random())).status,400);
  assert.equal((await request({...read,action:'put',mode:'push'},'null',random())).status,403);
  assert.equal(called,0);
  const response=await request(read,'null',random());
  assert.equal(response.status,200);
  assert.equal(response.headers.get('access-control-allow-origin'),'null');
  assert.equal(response.headers.get('cache-control'),'no-store');
  assert.equal(called,1);
});
