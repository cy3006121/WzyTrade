// Separate from the quote and model worker. Only a user-created subscription
// can be reserved. No portfolio, journal, name, or symbol is sent to the
// device's lock screen. Failed pushes never affect a market release.
import listings from '../../lib/listings.json' with {type:'json'};
const tickers=new Set(listings.map(x=>x.ticker));
const enc=new TextEncoder(),dec=new TextDecoder();
const b64=bytes=>btoa(String.fromCharCode(...new Uint8Array(bytes))).replaceAll('+','-').replaceAll('/','_').replace(/=+$/,'');
const raw=text=>Uint8Array.from(atob(text.replaceAll('-','+').replaceAll('_','/')),x=>x.charCodeAt(0));
export const random=()=>b64(crypto.getRandomValues(new Uint8Array(32)));
export async function digest(value){
  const bytes=new Uint8Array(await crypto.subtle.digest('SHA-256',enc.encode(value)));
  return Array.from(bytes,x=>x.toString(16).padStart(2,'0')).join('');
}
export const capability=s=>typeof s==='string'&&/^[\w-]{43}$/.test(s)&&b64(raw(s))===s;
export const validPacket=e=>e!==null&&typeof e==='object'&&!Array.isArray(e)&&Object.keys(e).length===2&&
  typeof e.iv==='string'&&/^[\w-]{16}$/.test(e.iv)&&typeof e.data==='string'&&e.data.length>=24&&e.data.length<=195000&&/^[\w-]+$/.test(e.data);
export function destination(uri){
  if(typeof uri!=='string'||uri.length>2300||!/^https:\/\/[a-z0-9.-]+\/[\w.\-/:=%~]+$/.test(uri))return false;
  try{
    const u=new URL(uri);
    if(u.href!==uri||u.protocol!=='https:'||u.port||u.username||u.password||u.hash||u.search||u.pathname.length<16)return false;
    if(u.hostname==='fcm.googleapis.com')return /^\/(?:fcm\/send|wp)\//.test(u.pathname);
    if(u.hostname==='updates.push.services.mozilla.com')return u.pathname.startsWith('/wpush/');
    return u.hostname==='web.push.apple.com'||/^[a-z0-9-]+\.notify\.windows\.com$/.test(u.hostname);
  }catch{return false}
}

export async function subscription(input){
  const {subscription:s,rules,week,month}=input??{};
  const {auth,p256dh}=s?.keys??{};
  if(!destination(s?.endpoint)||typeof auth!=='string'||typeof p256dh!=='string'||
    !/^[\w-]{22}$/.test(auth)||!/^[\w-]{87}$/.test(p256dh)||b64(raw(auth))!==auth||b64(raw(p256dh))!==p256dh||
    typeof week!=='boolean'||typeof month!=='boolean'||!Array.isArray(rules)||rules.length>40||
    (!rules.length&&!week&&!month))throw Error('Invalid subscription');
  await crypto.subtle.importKey('raw',raw(p256dh),{name:'ECDH',namedCurve:'P-256'},false,[]);
  const seen=new Set();
  const clean=rules.map(({ticker,period,condition,after,armed})=>{
    const key=ticker+'/'+period;
    if(!tickers.has(ticker)||!['short','medium','long'].includes(period)||
       !['update','positive','negative'].includes(condition)||typeof after!=='string'||!/^20\d\d-\d\d-\d\d$/.test(after)||
       typeof armed!=='boolean'||seen.has(key))throw Error('Invalid rule');
    seen.add(key);
    return {ticker,period,condition,after,armed};
  });
  return {subscription:{endpoint:s.endpoint,keys:{auth,p256dh}},rules:clean,week,month};
}

async function cipher(secret,id,bytes,iv,mode){
  const key=await crypto.subtle.importKey('raw',raw(secret),'AES-GCM',false,[mode]);
  return crypto.subtle[mode]({name:'AES-GCM',iv,additionalData:enc.encode('wzy:push:1/'+id)},key,bytes);
}
export async function seal(secret,id,config){
  const iv=crypto.getRandomValues(new Uint8Array(12));
  const data=await cipher(secret,id,enc.encode(JSON.stringify(config)),iv,'encrypt');
  return {iv:b64(iv),data:b64(data)};
}
export async function unseal(secret,id,packet){
  if(!validPacket(packet))throw Error('Missing subscription');
  const bytes=await cipher(secret,id,raw(packet.data),raw(packet.iv),'decrypt');
  return JSON.parse(dec.decode(bytes));
}

// Do not re-arm a sign alert until a verified observation crosses back.
export function evaluate(config,close,report){
  const day=close.asOf;
  const linked=report?.asOf===day&&report.revision===close.revision&&
    report.input===close.version?.inputSha256&&report.weights===close.version?.weightsSha256;
  const due=linked&&day>config.after&&((config.week&&report.windows.week.final)||(config.month&&report.windows.month.final));
  let hit=false;
  const rules=config.rules.map(rule=>{
    if(day<=rule.after||day<=config.after)return rule;
    const {ticker,period,condition}=rule;
    const value=linked&&report.active?.[period]?.equity?.values?.[ticker]?.[0];
    const prediction=Number.isFinite(value)?value:close.horizons[period].rows[ticker]?.[0]?.prediction;
    if(!Number.isFinite(prediction))return rule;
    const matches=condition==='update'||(condition==='positive'?prediction>0:prediction<0);
    if(matches&&(rule.armed||condition==='update'))hit=true;
    return {...rule,armed:!matches,after:day};
  });
  return {next:{...config,rules},message:hit||due?{kind:hit?'alerts':'performance',report:!!due,day}:null};
}

export async function deliver({packet,owner_id:id,version},secrets,close,report,post,finish){
  const saved=await unseal(secrets.wrap,id,packet);
  const config={...await subscription(saved),after:saved.after};
  const {next,message}=evaluate(config,close,report);
  const status=message?await post(config.subscription,message):204;
  const args={owner_id:id,expected:version,target:close.asOf};
  if([404,410].includes(status)){
    if(!await finish({...args,outcome:'expired',packet:null}))throw Error('Subscription changed');
    return 'expired';
  }
  if(!(status>=200&&status<300))throw Error('Delivery unavailable');
  if(!await finish({...args,outcome:'processed',packet:await seal(secrets.wrap,id,next)}))throw Error('Subscription changed');
  return message?'sent':'quiet';
}
