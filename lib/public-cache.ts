// Only anonymous publications. Keep user ledgers and reminder preferences
// out of this bounded, disposable cache. File origins may disable IDB.
type Value={raw:string;modified:string|null};
let opened:Promise<IDBDatabase>|undefined;
function open(){
  return opened??=new Promise<IDBDatabase>((resolve,reject)=>{
    const request=indexedDB.open('wzy-publications',1);
    request.onupgradeneeded=()=>request.result.createObjectStore('feeds');
    request.onsuccess=()=>resolve(request.result);
    request.onerror=request.onblocked=()=>reject(Error('no cache'));
  });
}
export async function cached(key:string):Promise<Value|undefined>{
  try{
    const db=await open();
    return await new Promise<Value>((resolve,reject)=>{
      const req=db.transaction('feeds').objectStore('feeds').get(key);
      req.onsuccess=()=>resolve(req.result);
      req.onerror=()=>reject(Error('read'));
    });
  }catch{return undefined}
}
export async function remember(key:string,value:Value){
  try{
    const db=await open();
    const tx=db.transaction('feeds','readwrite');
    const bucket=tx.objectStore('feeds');
    bucket.put(value,key);
    if(key.startsWith('history/')){
      const keys=bucket.getAllKeys(IDBKeyRange.bound('history/','history/\uffff'));
      keys.onsuccess=()=>{for(const k of keys.result.slice(0,-12))bucket.delete(k)};
    }
    return await new Promise<boolean>(resolve=>{
      tx.oncomplete=()=>resolve(true);
      tx.onabort=tx.onerror=()=>resolve(false);
    });
  }catch{return false}
}
