import {readLedger,type Trade} from './personal-ledger';

export const deviceUrl='https://yrxbzteencnzfxtiwvwf.supabase.co/functions/v1/wzy-notify-v31';
export const encode=(bytes:Uint8Array)=>{
  let binary='';
  for(let i=0;i<bytes.length;i+=8192)binary+=String.fromCharCode(...bytes.subarray(i,i+8192));
  return btoa(binary).replaceAll('+','-').replaceAll('/','_').replace(/=+$/,'');
};
export const decode=(s:string)=>Uint8Array.from(atob(s.replaceAll('-','+').replaceAll('_','/')),x=>x.charCodeAt(0));
export const randomCode=()=>encode(crypto.getRandomValues(new Uint8Array(32)));
export const pairingCode=()=> 'WZY1-'+randomCode();
const enc=new TextEncoder();
const secure=(input:string)=>enc.encode('WzyTrade/private-ledger/v1/'+input);
export type Cipher={iv:string;data:string};
export type Connection={auth:string;key:CryptoKey;id:string};
export type Head={state:'ok'|'removed'|'absent';revision:number;updated?:string;packet?:Cipher;publicKey?:string;delivered?:string};
type Request={mode:'ledger'|'push'|'public-key';action?:'read'|'put'|'remove';expected?:number;packet?:unknown};
const needs=(value:boolean)=>{if(!value)throw Error('雲端回應格式不符，保留原紀錄。')};

export async function requestBox(body:Request,access?:string,signal?:AbortSignal):Promise<Head>{
  const controller=new AbortController(),timer=setTimeout(()=>controller.abort(),15000);
  const abort=()=>controller.abort();
  if(signal?.aborted)abort();
  signal?.addEventListener('abort',abort,{once:true});
  const headers:Record<string,string>={'Content-Type':'application/json'};
  if(access)headers['X-Wzy-Access']=access;
  try{
    const r=await fetch(deviceUrl,{method:'POST',headers,body:JSON.stringify(body),cache:'no-store',
      credentials:'omit',referrerPolicy:'no-referrer',redirect:'error',signal:controller.signal});
    if(r.status===409)throw Error('另一台裝置已更新，請重新比對，兩邊的紀錄都已保留。');
    if(r.status===429)throw Error('請稍候再試。雲端正在限制寫入頻率或容量。');
    if(!r.ok)throw Error('暫時無法使用雲端服務，請核對網路或稍後再試。');
    const raw=await r.text();
    needs(raw.length<200000);
    const v=JSON.parse(raw) as Head;
    if(body.mode==='public-key'){
      needs(v.state==='ok'&&typeof v.publicKey==='string'&&/^[\w-]{87}$/.test(v.publicKey));
    }else{
      needs(Number.isSafeInteger(v.revision)&&v.revision>=0);
      if(body.action==='read')needs(v.state==='ok'?v.revision>0:v.state==='absent'&&v.revision===0);
      if(body.action==='put')needs(v.state==='ok'&&v.revision===body.expected!+1);
      if(body.action==='remove')needs(v.state==='removed'&&v.revision===0);
    }
    return v;
  }catch(e){
    if(e instanceof Error&&/^[\u4e00-\u9fff]/.test(e.message))throw e;
    throw Error('無法連線或驗證回應，未自動覆寫本機資料。');
  }finally{clearTimeout(timer);signal?.removeEventListener('abort',abort)}
}

export async function connect(code:string):Promise<Connection>{
  const seed=code.trim().slice(5);
  if(!/^WZY1-[\w-]{43}$/.test(code.trim())||encode(decode(seed))!==seed)throw Error('配對碼格式有誤，請完整貼上。');
  const secret=await crypto.subtle.importKey('raw',decode(seed),'HKDF',false,['deriveKey','deriveBits']);
  const params=(name:string)=>({name:'HKDF',hash:'SHA-256',salt:secure('salt'),info:secure(name)});
  const auth=encode(new Uint8Array(await crypto.subtle.deriveBits(params('capability'),secret,256)));
  const id=encode(new Uint8Array(await crypto.subtle.deriveBits(params('namespace'),secret,256)));
  const key=await crypto.subtle.deriveKey(params('encryption'),secret,{name:'AES-GCM',length:256},false,['encrypt','decrypt']);
  return {auth,key,id};
}

// Explicit allowlist. Even unexpected local storage fields do not enter a backup.
export function canonical(rows:Trade[]){
  const s=JSON.stringify(rows.map(({id,ticker,date,side,quantity,price,fee,plan})=>
    ({id,ticker,date,side,quantity,price,fee,...(plan===undefined?{}:{plan})})));
  if(!readLedger(s))throw Error('帳本無法驗證。');
  if(enc.encode(s).length>145000)throw Error('帳本超過目前同步容量，未上傳或截斷紀錄。');
  return s;
}
const aad=(c:Connection,v:number)=>secure(c.id+'/'+v);
export async function lock(c:Connection,revision:number,rows:Trade[]):Promise<Cipher>{
  if(!Number.isSafeInteger(revision)||revision<1)throw Error('版本不正確。');
  const iv=crypto.getRandomValues(new Uint8Array(12));
  const bytes=await crypto.subtle.encrypt({name:'AES-GCM',iv,additionalData:aad(c,revision)},c.key,enc.encode(canonical(rows)));
  return {iv:encode(iv),data:encode(new Uint8Array(bytes))};
}
export async function unlock(c:Connection,revision:number,packet:Cipher){
  try{
    if(!Number.isSafeInteger(revision)||revision<1||!/^[\w-]{16}$/.test(packet.iv)||
       !/^[\w-]+$/.test(packet.data)||packet.data.length>195000)throw Error();
    const value=await crypto.subtle.decrypt({name:'AES-GCM',iv:decode(packet.iv),additionalData:aad(c,revision)},c.key,decode(packet.data));
    const raw=new TextDecoder('utf-8',{fatal:true}).decode(value);
    const rows=readLedger(raw);
    if(!rows||canonical(rows)!==raw)throw Error();
    return rows;
  }catch{throw Error('解密或完整性檢查失敗，原帳本不變。')}
}

export async function remote(c:Connection,signal?:AbortSignal){
  const r=await requestBox({mode:'ledger',action:'read',expected:0},c.auth,signal);
  const rows=r.state==='absent'?null:await unlock(c,r.revision,r.packet!);
  return {revision:r.revision,rows};
}
export async function publish(c:Connection,revision:number,rows:Trade[],signal?:AbortSignal){
  const packet=await lock(c,revision+1,rows);
  await requestBox({mode:'ledger',action:'put',expected:revision,packet},c.auth,signal);
  const copy=await remote(c,signal);
  if(copy.revision!==revision+1||!copy.rows||canonical(copy.rows)!==canonical(rows))throw Error('雲端版本已異動或回讀失敗，請重新比對。');
  return copy;
}
export async function remove(c:Connection,revision:number,signal?:AbortSignal){
  if(revision<1)throw Error('沒有可刪除的副本。');
  return requestBox({mode:'ledger',action:'remove',expected:revision},c.auth,signal);
}

export type Shadow={revision:number;content:string};
export function syncDirection(shadow:Shadow,local:string,revision:number,cloud:string|null){
  if(!shadow.revision||!cloud||revision<shadow.revision||revision===shadow.revision&&cloud!==shadow.content)return 'conflict';
  if(local===cloud)return 'equal';
  if(local===shadow.content&&revision>shadow.revision)return 'download';
  if(cloud===shadow.content&&revision===shadow.revision)return 'upload';
  return 'conflict';
}
