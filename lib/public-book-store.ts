'use client'

import { useCallback, useSyncExternalStore } from 'react'
import { bookKey, newsKey } from './public-book'

type StoreKey = typeof bookKey | typeof newsKey
const ephemeral = new Map<StoreKey,string>()
const keyEvent = (key:StoreKey) => 'as15:local:'+key

export function snapshot(key:StoreKey):string|null {
  if(ephemeral.has(key)) return ephemeral.get(key)!
  try { return window.localStorage.getItem(key) } catch { return null }
}

// A single tab can mount the ledger and the alert bell simultaneously.
// StorageEvent handles other tabs, whereas local writes need a direct signal.
export function saveSnapshot(key:StoreKey, value:unknown) {
  const raw=JSON.stringify(value)
  try {
    window.localStorage.setItem(key,raw)
    ephemeral.delete(key)
  } catch {
    ephemeral.set(key,raw)
  }
  window.dispatchEvent(new Event(keyEvent(key)))
  return !ephemeral.has(key)
}

export function useSnapshot(key:StoreKey) {
  const subscribe = useCallback((callback:()=>void)=>{
    function onStorage(e:StorageEvent) {if(e.key===key||!e.key) callback()}
    window.addEventListener('storage',onStorage)
    window.addEventListener(keyEvent(key),callback)
    return ()=>{
      window.removeEventListener('storage',onStorage)
      window.removeEventListener(keyEvent(key),callback)
    }
  },[key])
  return useSyncExternalStore(subscribe,()=>snapshot(key),()=>null)
}
