import {createClient} from 'npm:@supabase/supabase-js@2.121.0';
import webpush from 'npm:web-push@3.6.7';
import {random,digest,capability,validPacket,destination,subscription,seal,deliver} from './notify.mjs';

const db=createClient(Deno.env.get('SUPABASE_URL'),Deno.env.get('SUPABASE_SERVICE_ROLE_KEY'),
  {auth:{persistSession:false,autoRefreshToken:false}});
const origin='https://cy3006121.github.io';
const bucket=db.storage.from('wzytrade-research-private');
const live=db.storage.from('wzytrade-live-public');
const path='notifications/credentials-v1.json';

async function rpc(name,args){
  const {data,error}=await db.rpc(name,args);
  if(error)throw Error('Service unavailable');
  return data;
}
async function download(store,name){
  const {data,error}=await store.download(name);
  if(error||!data)throw Error('Missing document');
  return JSON.parse(await data.text());
}
async function material(create=false){
  const {data,error}=await db.storage.getBucket('wzytrade-research-private');
  if(error||data?.public!==false)throw Error('Storage policy');
  if(create){
    const check=await bucket.list('notifications',{limit:10,search:'credentials-v1.json'});
    if(check.error)throw Error('Key provisioning');
    if(!check.data.some(row=>row.name==='credentials-v1.json')){
      const key={...webpush.generateVAPIDKeys(),wrap:random()};
      const save=await bucket.upload(path,JSON.stringify(key),{contentType:'application/json',upsert:false,cacheControl:'0'});
      if(save.error)throw Error('Provisioning failure');
    }
  }
  const value=await download(bucket,path);
  if(!capability(value.wrap)||!capability(value.privateKey)||!/^[\w-]{87}$/.test(value.publicKey))throw Error('Key material');
  return value;
}
async function cron(request){
  const token=request.headers.get('x-alphaswing-token');
  if(!token||!/^[0-9a-f]{64}$/.test(token))return false;
  const {data,error}=await db.from('alphaswing_callers').select('purpose').eq('purpose','cron').eq('token_hash',await digest(token)).limit(1);
  return !error&&data?.length===1;
}
function details(keys,sub,message){
  if(!destination(sub.endpoint))throw Error('Invalid subscription host');
  const req=webpush.generateRequestDetails(sub,JSON.stringify(message),{
    TTL:43200,contentEncoding:'aes128gcm',urgency:'normal',topic:'wzy-'+message.day,
    vapidDetails:{subject:'https://github.com/cy3006121/WzyTrade',publicKey:keys.publicKey,privateKey:keys.privateKey}
  });
  if(req.endpoint!==sub.endpoint||req.method!=='POST'||!req.body||req.body.length>4096)throw Error('Invalid push');
  return req;
}
async function dispatch(){
  const [keys,close,report]=await Promise.all([material(),download(live,'close.json'),download(live,'performance.json')]);
  const day=close.asOf;
  if(!/^20\d\d-\d\d-\d\d$/.test(day)||day!==report.asOf||report.revision!==close.revision||
     report.input!==close.version?.inputSha256||report.weights!==close.version?.weightsSha256||
     !close.publishedAt||Date.parse(close.publishedAt)>Date.now())throw Error('Report mismatch');
  const pending=await rpc('wzy_reserve_push',{target:day});
  const totals={sent:0,quiet:0,expired:0,failed:0};
  const post=async(sub,message)=>{
    const req=details(keys,sub,message);
    const r=await fetch(req.endpoint,{method:'POST',headers:req.headers,body:new Uint8Array(req.body),
      redirect:'error',signal:AbortSignal.timeout(8000)});
    if(r.body)await r.body.cancel();
    return r.status;
  };
  for(let i=0;i<pending.length;i+=4){
    await Promise.all(pending.slice(i,i+4).map(async item=>{
      try{totals[await deliver(item,keys,close,report,post,args=>rpc('wzy_finish_push',args))]++}
      catch{totals.failed++}
    }));
  }
  return {state:'processed',asOf:day,...totals};
}
async function parse(req){
  if(!req.body||req.headers.get('content-type')?.split(';')[0]!=='application/json'||
    Number(req.headers.get('content-length'))>200000)return null;
  const reader=req.body.getReader(),decoder=new TextDecoder();
  let total=0,text='';
  for(;;){
    const {done,value}=await reader.read();
    if(done)break;
    total+=value.length;
    if(total>200000){await reader.cancel();return null}
    text+=decoder.decode(value,{stream:true});
  }
  return JSON.parse(text+decoder.decode());
}

Deno.serve(async req=>{
  const from=req.headers.get('origin');
  const headers={'Cache-Control':'no-store','Vary':'Origin','X-Content-Type-Options':'nosniff'};
  if(from===origin||from==='null'){
    headers['Access-Control-Allow-Origin']=from;
    headers['Access-Control-Allow-Headers']='content-type,x-wzy-access';
    headers['Access-Control-Allow-Methods']='POST, OPTIONS';
  }else if(from)return new Response(null,{status:403,headers});
  const respond=(data,status=200)=>Response.json(data,{status,headers});
  if(req.method==='OPTIONS')return new Response(null,{status:204,headers});
  if(req.method!=='POST')return respond({state:'method'},405);
  try{
    const body=await parse(req).catch(()=>null);
    if(!body||typeof body!=='object')return respond({state:'invalid'},400);
    const {mode,action,expected,packet}=body;
    if(['health','dispatch'].includes(mode)){
      if(!await cron(req))return respond({state:'denied'},403);
      if(mode==='dispatch'){
        const totals=await dispatch();
        return respond(totals,totals.failed?503:200);
      }
      const keys=await material(true);
      // Exercise the installed VAPID library with an ephemeral local key
      // pair without contacting a push service or a user's device.
      const pair=await crypto.subtle.generateKey({name:'ECDH',namedCurve:'P-256'},true,['deriveBits']);
      const bytes=new Uint8Array(await crypto.subtle.exportKey('raw',pair.publicKey));
      const encode=a=>btoa(String.fromCharCode(...a)).replaceAll('+','-').replaceAll('/','_').replace(/=+$/,'');
      const s={endpoint:'https://fcm.googleapis.com/fcm/send/internal-validation-only',
        keys:{p256dh:encode(bytes),auth:encode(crypto.getRandomValues(new Uint8Array(16)))}};
      details(keys,s,{kind:'performance',day:'check'});
      return respond({state:'ready'});
    }
    if(mode==='public-key'){
      const keys=await material();
      return respond({state:'ok',publicKey:keys.publicKey});
    }
    const token=req.headers.get('x-wzy-access');
    if(!capability(token))return respond({state:'denied'},403);
    if(!['push','ledger'].includes(mode)||!['read','put','remove'].includes(action)||
       !Number.isSafeInteger(expected)||expected<0||expected>1e12)return respond({state:'invalid'},400);
    const id=await digest('WzyTrade/v1/'+mode+'/'+token);
    let value=null;
    if(action==='put'&&mode==='ledger'){
      if(!validPacket(packet))return respond({state:'invalid'},400);
      value={iv:packet.iv,data:packet.data};
    }
    if(action==='put'&&mode==='push'){
      if(from!==origin)return respond({state:'denied'},403);
      const clean=await subscription(packet).catch(()=>null);
      if(!clean)return respond({state:'invalid'},400);
      const keys=await material();
      const latest=await download(live,'close.json');
      if(!/^20\d\d-\d\d-\d\d$/.test(latest.asOf))throw Error('Missing close');
      value=await seal(keys.wrap,id,{...clean,after:latest.asOf});
    }
    const result=await rpc('wzy_exchange_box',{action,box:mode,owner_id:id,expected,packet:value});
    const status={invalid:400,conflict:409,busy:429,capacity:429}[result.state]??200;
    return respond(result,status);
  }catch{return respond({state:'unavailable'},503)}
});
