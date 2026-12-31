import {createClient} from 'npm:@supabase/supabase-js@2.121.0';
import {prepareClose,buildMarket,calendarStatus} from './publish.mjs';
import {publishMetrics,recoverMetrics} from './analytics.mjs';
import {lifecycle} from './lifecycle.mjs';
import {first} from './paired.mjs';
import {recordPublication} from './monitor.mjs';
import {supplement,repairWindow,unresolved} from './repair.mjs';
import {release,settleRelease} from './archive.mjs';

const db=createClient(Deno.env.get('SUPABASE_URL'),Deno.env.get('SUPABASE_SERVICE_ROLE_KEY'),
  {auth:{persistSession:false,autoRefreshToken:false}});
async function authorized(req){
  const token=req.headers.get('x-alphaswing-token');
  if(!token||!/^[0-9a-f]{64}$/.test(token))return false;
  const digest=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(token));
  const hex=Array.from(new Uint8Array(digest),b=>b.toString(16).padStart(2,'0')).join('');
  const {data,error}=await db.from('alphaswing_callers').select('purpose')
    .eq('purpose','cron').eq('token_hash',hex).limit(1);
  return !error&&data?.length===1;
}

async function files(bucket,isPublic){
  const {data,error}=await db.storage.getBucket(bucket);
  if(!data){
    if(!error||!/not found|does not exist/i.test(error.message))throw Error('Bucket not available');
    const created=await db.storage.createBucket(bucket,{
      public:isPublic,fileSizeLimit:2_000_000,allowedMimeTypes:['application/json']
    });
    if(created.error)throw Error('Bucket not created');
  }else if(data.public!==isPublic)throw Error('Wrong bucket visibility');
  const storage=db.storage.from(bucket);
  return {
    async read(path){
      const res=await storage.download(path);
      if(!res.error)return JSON.parse(await res.data.text());
      const parts=path.split('/'),name=parts.pop();
      const items=await storage.list(parts.join('/'),{search:name,limit:10});
      if(!items.error&&items.data.length<10&&!items.data.some(v=>v.name===name))return null;
      throw Error('Read failed');
    },
    async write(path,doc,{once=false}={}){
      const ttl=once?'31536000':path==='market.json'||path==='health.json'?'30':'120';
      const {error}=await storage.upload(path,JSON.stringify(doc),{
        upsert:!once,contentType:'application/json',cacheControl:ttl
      });
      if(error)throw Error('Upload failed');
    }
  };
}

async function rpc(name,args){
  const {data,error}=await db.rpc(name,args);
  if(error)throw Error('Input unavailable');
  return data;
}
const read=(target,offset_rows)=>rpc('wzy_close_inputs',{target,offset_rows});
const review=(target,retry)=>rpc('wzy_close_review',{target,retry});
async function exchangeCalendar(now){
  const iso=new Date(now).toISOString();
  const query=()=>db.from('market_sessions').select('session_date,opens_at,closes_at');
  const [a,b]=await Promise.all([
    query().lte('opens_at',iso).order('session_date',{ascending:false}).limit(255),
    query().gt('opens_at',iso).order('session_date').limit(10)
  ]);
  if(a.error||b.error||!a.data.length||!b.data.length)throw Error('Calendar unavailable');
  const rows=[...a.data.reverse(),...b.data];
  return {calendar:calendarStatus(rows,now),rows};
}

// Never return upstream messages, database payloads, symbols from private
// error traces or access tokens. These codes are also the operator alert keys.
const reasonCodes=new Map([
  ['Insufficient quotes','MISSING_QUOTES'],['Empty sector','EMPTY_SECTOR'],['Stale quotes','STALE_QUOTES'],
  ['Insufficient history','MISSING_HISTORY'],['Insufficient predictions','LOW_COVERAGE'],
  ['Incomplete SPY benchmark','MISSING_SPY'],['Stale session','STALE_SESSION'],
  ['Missing archive','MISSING_ARCHIVE'],['Invalid manifest','INVALID_ARCHIVE'],
  ['Incompatible model','MODEL_MISMATCH'],['Invalid settlement','INVALID_SETTLEMENT'],
  ['Calendar unavailable','CALENDAR'],['Invalid XNYS calendar','CALENDAR'],
  ['Outside release window','OUTSIDE_WINDOW'],['Input unavailable','INPUT_ERROR'],
  ['Rate limit','RATE_LIMIT'],['Upload failed','UPLOAD_ERROR'],['Read failed','READ_ERROR']
]);
const reason=e=>reasonCodes.get(e?.message)??'UNAVAILABLE';

// A report replay can repair a failed upload, never manufacture a prediction
// for a missed first issue. Bootstrap is allowed only before the study opens.
async function reports(){
  const {rows}=await exchangeCalendar(Date.now());
  const store=await files('wzytrade-live-public',true);
  const vault=await files('wzytrade-research-private',false);
  const [doc,manifest,forward]=await Promise.all(['close.json','manifest.json','forward.json'].map(f=>store.read(f)));
  if(!doc||manifest?.entries?.at(-1)?.asOf!==doc.asOf||manifest.entries.at(-1).revision!==doc.revision)
    throw Error('Invalid manifest');
  if(doc.asOf>=first)throw Error('Outside release window');
  const out=await lifecycle({doc,entries:manifest.entries,forward,rows,store,vault});
  return {state:'published',asOf:out.asOf,revision:out.revision};
}

async function publish(requested){
  if(requested==='reports')return reports();
  if(requested==='analytics'){
    const now=Date.now();
    const {rows}=await exchangeCalendar(now);
    return recoverMetrics(await files('wzytrade-live-public',true),rows,
      (target,offset_rows)=>rpc('wzy_analytics_inputs',{target,offset_rows}),now);
  }
  const repair=requested==='repair';
  const mode=repair?'close':requested;
  const daily=mode==='close';
  const now=Date.now();
  const {calendar,rows}=await exchangeCalendar(now);
  const eligible=rows.filter(s=>daily?Date.parse(s.closes_at)+45*60000<=now:Date.parse(s.opens_at)<=now);
  const recovery=repair?repairWindow(rows,now):null;
  const session=eligible.at(-1);
  if(!session||repair&&session!==recovery.session||!repair&&now>Date.parse(session.closes_at)+(daily?300:21)*60000)throw Error('Outside release window');
  const asOf=session.session_date;
  const lease=await rpc('wzy_live_start',{kind:mode,trading_day:asOf});
  if(!lease)return {mode,state:'busy'};
  let store,status='failed',code='UNAVAILABLE',counts=[],absent=[];
  try{
    store=await files('wzytrade-live-public',true);
    const history=await store.read('health.json')??{schema:1};
    const health=async()=>{
      const checkedAt=new Date().toISOString();
      await store.write('health.json',{...history,updatedAt:checkedAt,calendar,
        [mode]:{asOf,checkedAt,status,reason:code,attempts:lease.attempts}});
    };
    let doc,pipeline=null;
    try{
      if(repair){
        const prior=await store.read('close.json');
        let recovered=null;
        const amended=await supplement(prior,eligible.slice(-253),read,now,data=>{recovered=data});
        const released=await release({store,doc:amended,repairDeadline:recovery.deadline});
        doc=released.doc;
        counts=Object.values(doc.horizons).map(s=>s.count);
        const left=unresolved(doc);
        absent=Object.keys(left);
        await review(asOf,left);
        pipeline={...released,recovered};
        code=absent.length?'REPAIR_NEEDED':'OK';
      } else if(daily){
        const window=eligible.slice(-253);
        const prepared=await prepareClose(window,read,now,async(target,retry)=>{
          absent=Object.keys(retry);
          await review(target,retry);
        });
        const released=await release({store,doc:{...prepared.doc,calendar}});
        doc=released.doc;
        counts=Object.values(doc.horizons).map(s=>s.count);
        const vault=await files('wzytrade-research-private',false);
        const opens=new Map(window.map(row=>[row.session_date,row.opens_at]));
        const forward=await settleRelease({...released,store,vault,histories:prepared.histories,openAt:d=>opens.get(d)??null});
        const comparable=doc.version.inputSha256===prepared.doc.version.inputSha256;
        pipeline={...released,forward,vault,histories:comparable?prepared.histories:null,comparable};
        code=absent.length?'REPAIR_NEEDED':'OK';
      } else {
        const previous=await store.read('market.json');
        if(previous&&(previous.asOf>asOf||Date.parse(previous.updatedAt)>=now))throw Error('Stale session');
        const quotes=await rpc('wzy_quote_inputs',{});
        if(!quotes?.length&&await rpc('wzy_rate_limited',{}))throw Error('Rate limit');
        doc={...buildMarket(session,quotes??[],now,previous),calendar};
        const q=doc.quality;
        counts=[doc.groups.all.count,q.fresh,q.delayed,q.stale];
        absent=q.missing;
        code=q.stale?'STALE_QUOTES':q.weakSectors.length?'LOW_SECTOR':absent.length?'MISSING_QUOTES':
          q.unchangedCycles>=2&&now<Date.parse(doc.closeAt)?'UNCHANGED':q.p50Sec>300?'DELAYED':'OK';
        await store.write('market.json',doc);
      }
      status=code==='OK'?'ok':'degraded';
    }catch(e){
      if(e?.quality){
        const {fresh,delayed,stale,missing}=e.quality;
        counts=[fresh+delayed+stale,fresh,delayed,stale];
        absent=missing;
      }
      if(daily&&['MISSING_HISTORY','MISSING_SPY','LOW_COVERAGE'].includes(reason(e))
        &&await rpc('wzy_rate_limited',{}).catch(()=>false))e=Error('Rate limit');
      code=reason(e);
      await health();
      throw e;
    }
    await health();
    if(pipeline?.histories||pipeline?.recovered){
      try{
        pipeline.vault??=await files('wzytrade-research-private',false);
        await publishMetrics(store,doc,pipeline.histories??pipeline.recovered,pipeline.vault,!!pipeline.recovered);
      }
      catch{
        if(status==='ok'){status='degraded';code='ANALYTICS_UNAVAILABLE';await health()}
      }
    }
    if(pipeline&&asOf>='2026-12-30'){
      try{
        const vault=pipeline.vault??await files('wzytrade-research-private',false);
        const forward=pipeline.forward??await store.read('forward.json');
        await lifecycle({...pipeline,store,vault,rows,forward,operational:status==='ok'});
      }catch{
        // A failed study cannot remove a valid H1 release. The UI rejects
        // stale performance pointers and the status remains visible.
        if(status==='ok'){status='degraded';code='STUDY_UNAVAILABLE';await health()}
      }
    }
    if(!daily){
      try{await recordPublication(store,doc,Date.now)}
      catch{
        if(status==='ok'){
          status='degraded';
          code='AUDIT_UNAVAILABLE';
          await health();
        }
      }
    }
    return {state:'published',asOf,counts,status,reason:code,revision:doc.revision};
  }catch(e){
    status='failed';
    code=reason(e);
    throw e;
  }finally{
    await rpc('wzy_live_finish',{token:lease.token,outcome:status,code,coverage:counts,absent});
  }
}

Deno.serve(async req=>{
  if(req.method!=='POST')return new Response(null,{status:405});
  if(!await authorized(req).catch(()=>false))return new Response(null,{status:403});
  const {mode}=await req.json().catch(()=>({}))??{};
  if(!['close','market','repair','reports','analytics'].includes(mode))return new Response(null,{status:400});
  try{return Response.json(await publish(mode))}
  catch(e){return Response.json({mode,reason:reason(e)},{status:503})}
});
