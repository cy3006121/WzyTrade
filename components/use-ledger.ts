'use client';

import {useMemo,useSyncExternalStore} from 'react';
import {ledgerKey,readLedger,type Trade} from '@/lib/personal-ledger';

const change=ledgerKey+':change';
function subscribe(notify:()=>void){
  function changed(e:StorageEvent){if(e.key===null||e.key===ledgerKey)notify()}
  window.addEventListener('storage',changed);
  window.addEventListener(change,notify);
  return ()=>{window.removeEventListener('storage',changed);window.removeEventListener(change,notify)};
}
export function snapshot(){
  try{return localStorage.getItem(ledgerKey)}catch{return undefined}
}
export function useLedger(){
  const raw=useSyncExternalStore(subscribe,snapshot,()=>null);
  const rows=useMemo(()=>raw===undefined?null:readLedger(raw),[raw]);
  return {raw,rows};
}
export function replaceLedger(expected:string|null,rows:Trade[]){
  if(expected!==snapshot())throw Error('帳本已在其他分頁更動，請重新核對。');
  const raw=JSON.stringify(rows);
  if(!readLedger(raw))throw Error('帳本格式錯誤，保留原始紀錄。');
  try{localStorage.setItem(ledgerKey,raw)}
  catch{throw Error('本機儲存空間不足或無權寫入。此次變更未儲存。')}
  window.dispatchEvent(new Event(change));
}
