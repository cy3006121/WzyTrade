'use client';

import {useEffect,useRef,useState} from 'react';
import {archived,parseDailyDocument,snapshotUrl} from '@/lib/public-feed';
import {closeUrl,marketUrl,parseClose,parseMarket} from '@/lib/live-feed';
import archive from '@/lib/market-trends.json';

type Phase='loading'|'verified'|'unavailable';
type Feed<T>={
  url:string; key:string; interval:number; limit:number;
  parse:(value:unknown)=>T; revision:(value:T)=>number; minimum:number;
  updated?:(value:T)=>number;
  encode?:(value:T)=>unknown;
};

const daily:Feed<ReturnType<typeof parseDailyDocument>>={
  url:snapshotUrl,key:'wzy:official:daily:1',interval:300_000,limit:4096,
  parse:parseDailyDocument,revision:rows=>Date.parse(rows[0].day),minimum:Date.parse(archived[0].day),
  encode:sessions=>({schema:1,universe:617,sessions}),
};
const market:Feed<ReturnType<typeof parseMarket>>={
  url:marketUrl,key:'wzy:official:market:1',interval:60_000,limit:16_384,
  parse:parseMarket,revision:doc=>Date.parse(doc.asOf),minimum:Date.parse(archived[0].day),
  updated:doc=>Date.parse(doc.updatedAt),
};
const close:Feed<ReturnType<typeof parseClose>>={
  url:closeUrl,key:'wzy:official:close:1',interval:300_000,limit:2_000_000,
  parse:parseClose,revision:doc=>Date.parse(doc.asOf),minimum:Date.parse(archive.dates.at(-1)!),
};

// Fixed, anonymous public URLs only. file:// and https:// share this path.
// Failures never replace a dated publication or prevent the other feeds loading.
function usePublication<T>(spec:Feed<T>,active:boolean) {
  const [data,setData]=useState<T|null>(null);
  const [phase,setPhase]=useState<Phase>('loading');
  const [nonce,reload]=useState(0);
  const best=useRef(spec.minimum);
  const latestUpdate=useRef(0);
  useEffect(()=>{
    if(!active) return;
    let alive=true, busy=false, req:AbortController|undefined;
    function accept(raw:string) {
      if(!raw||raw.length>spec.limit) throw Error('size');
      const next=spec.parse(JSON.parse(raw));
      const revision=spec.revision(next);
      const update=spec.updated?.(next)??revision;
      if(revision<best.current||update<latestUpdate.current) throw Error('outdated');
      best.current=revision;
      latestUpdate.current=update;
      setData(next);
      return next;
    }
    try { accept(localStorage.getItem(spec.key)||''); } catch {}
    async function refresh() {
      if(!alive||busy||document.hidden) return;
      busy=true;
      req=new AbortController();
      const timer=setTimeout(()=>req?.abort(),15_000);
      const options:RequestInit={signal:req.signal,credentials:'omit',referrerPolicy:'no-referrer',redirect:'error',cache:'no-cache'};
      try {
        // For large model files, recheck the object timestamp before fetching
        // the entire publication. A missing/excluded Last-Modified falls back to GET.
        if(spec.url===closeUrl&&modified) {
          const head=await fetch(spec.url,{...options,method:'HEAD'}).catch(()=>null);
          if(head?.ok&&modified===head.headers.get('last-modified')) {
            if(alive) setPhase('verified');
            return;
          }
        }
        const res=await fetch(spec.url,options);
        if(!res.ok||Number(res.headers.get('content-length'))>spec.limit) throw Error('unavailable');
        const raw=await res.text();
        if(!alive) return;
        const next=accept(raw);
        modified=res.headers.get('last-modified');
        setPhase('verified');
        try { localStorage.setItem(spec.key,JSON.stringify(spec.encode?.(next)??next)); } catch {}
      } catch {
        if(alive) setPhase('unavailable');
      } finally { clearTimeout(timer); busy=false; }
    }
    let modified:string|null=null;
    refresh();
    const timer=setInterval(refresh,spec.interval);
    document.addEventListener('visibilitychange',refresh);
    window.addEventListener('online',refresh);
    return ()=>{
      alive=false;
      clearInterval(timer);
      req?.abort();
      document.removeEventListener('visibilitychange',refresh);
      window.removeEventListener('online',refresh);
    };
  },[spec,active,nonce]);
  return {data,phase,retry:()=>{setPhase('loading');reload(n=>n+1)}};
}

export function useOfficial(active:boolean,interactive=true) {
  const summary=usePublication(daily,active);
  const tape=usePublication(market,active&&interactive);
  const model=usePublication(close,active&&interactive);
  return {rows:summary.data??archived,phase:summary.phase,retry:summary.retry,tape,model};
}
export type Official=ReturnType<typeof useOfficial>;
