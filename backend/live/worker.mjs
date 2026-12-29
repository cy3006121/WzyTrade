import {createClient} from 'npm:@supabase/supabase-js@2';
import {buildClose,buildMarket} from './publish.mjs';

const bucket='wzytrade-live-public';
const db=createClient(Deno.env.get('SUPABASE_URL'),Deno.env.get('SUPABASE_SERVICE_ROLE_KEY'),
  {auth:{persistSession:false,autoRefreshToken:false}});
const storage=db.storage.from(bucket);
async function authorized(req){
  const token=req.headers.get('x-alphaswing-token');
  if(!token||!/^[0-9a-f]{64}$/.test(token))return false;
  const digest=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(token));
  const hex=Array.from(new Uint8Array(digest),b=>b.toString(16).padStart(2,'0')).join('');
  const {data,error}=await db.from('alphaswing_callers').select('purpose')
    .eq('purpose','cron').eq('token_hash',hex).limit(1);
  return !error&&data?.length===1;
}
async function prepare(){
  const {data,error}=await db.storage.getBucket(bucket);
  if(data?.public===true)return;
  if(!error||!/not found|does not exist/i.test(error.message)) throw Error('Bucket not available');
  const created=await db.storage.createBucket(bucket,{public:true,fileSizeLimit:2_000_000,allowedMimeTypes:['application/json']});
  if(created.error)throw Error('Bucket not created');
}
async function read(target,offset_rows){
  const {data,error}=await db.rpc('wzy_close_inputs',{target,offset_rows});
  if(error)throw Error('Input unavailable');
  return data;
}
async function publish(mode){
  const daily=mode==='close';
  const file=mode+'.json';
  const now=Date.now();
  const {data,error}=await db.from('market_sessions').select('session_date,opens_at,closes_at')
    .lte(daily?'closes_at':'opens_at',new Date(now-(daily?45*60_000:0)).toISOString())
    .order('session_date',{ascending:false}).limit(daily?253:1);
  if(error||!data?.length) throw Error('Calendar unavailable');
  const latest=data[0];
  if(now>Date.parse(latest.closes_at)+36*3600_000)throw Error('Outside calendar');
  await prepare();
  const {data:list,error:lsError}=await storage.list('',{limit:5});
  if(lsError||!list||list.some(x=>!['market.json','close.json'].includes(x.name)))throw Error('Storage unavailable');
  if(list.some(x=>x.name===file)){
    const prev=await storage.download(file);
    if(prev.error)throw Error('Read failed');
    const prior=JSON.parse(await prev.data.text());
    if(!prior?.asOf||prior.asOf>latest.session_date)throw Error('Stale session');
    if(daily&&prior.asOf===latest.session_date)return {state:'already published',asOf:prior.asOf};
  }
  const doc=daily?await buildClose(data.reverse(),read,now):
    buildMarket(latest,(await db.rpc('wzy_quote_inputs')).data??[]);
  const upload=await storage.upload(file,JSON.stringify(doc),{
    upsert:true,contentType:'application/json',cacheControl:daily?'120':'30'
  });
  if(upload.error)throw Error('Upload failed');
  const counts=daily?Object.values(doc.horizons).map(s=>s.count):[doc.groups.all.count];
  return {state:'published',asOf:doc.asOf,counts};
}
Deno.serve(async req=>{
  if(req.method!=='POST')return new Response(null,{status:405});
  if(!await authorized(req).catch(()=>false))return new Response(null,{status:403});
  const {mode}=await req.json().catch(()=>({}))??{};
  if(!['close','market'].includes(mode))return new Response(null,{status:400});
  try{return Response.json(await publish(mode))}
  catch(e){
    const msg=String(e?.message);
    const reason=/^(?:Insufficient (?:quotes|history|predictions)|Incomplete SPY benchmark|Input unavailable|Calendar unavailable|Bucket not (?:available|created)|Storage unavailable|Read failed|Upload failed|Stale session|Outside calendar|Invalid XNYS calendar)$/.test(msg)?msg:'Unavailable';
    return Response.json({mode,reason},{status:503});
  }
});
