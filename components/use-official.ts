'use client';

import {useEffect,useMemo,useRef,useState} from 'react';
import {archived,parseDailyDocument,snapshotUrl} from '@/lib/public-feed';
import {closeUrl,marketUrl,parseClose,parseMarket,publicResource,type Publication} from '@/lib/live-feed';
import {parseHealth,parseForward,parseLean,historyPaths} from '@/lib/live-support';
import {cached,remember} from '@/lib/public-cache';
import {parseMatrix,parseCandles} from '@/lib/portfolio-insights';
import {parsePerformance,applyDeployment} from '@/lib/performance-gate';
import archive from '@/lib/market-trends.json';

type Phase='loading'|'verified'|'unavailable';
type Feed<T>={
  url:string; key:string; interval:number; limit:number;
  parse:(value:unknown)=>T; revision:(value:T)=>number; minimum:number;
  updated?:(value:T)=>number;
  large?:boolean;
  encode?:(value:T)=>unknown;
};

const daily:Feed<ReturnType<typeof parseDailyDocument>>={
  url:snapshotUrl,key:'wzy:official:daily:1',interval:300_000,limit:4096,
  parse:parseDailyDocument,revision:rows=>Date.parse(rows[0].day),minimum:Date.parse(archived[0].day),
  encode:sessions=>({schema:1,universe:617,sessions}),
};
const market:Feed<ReturnType<typeof parseMarket>>={
  url:marketUrl,key:'wzy:official:market:1',interval:60_000,limit:32_768,
  parse:parseMarket,revision:doc=>Date.parse(doc.asOf),minimum:Date.parse(archived[0].day),
  updated:doc=>Date.parse(doc.updatedAt),
};
const close:Feed<ReturnType<typeof parseClose>>={
  url:closeUrl,large:true,key:'wzy:official:close:1',interval:300_000,limit:2_000_000,
  parse:parseClose,revision:doc=>Date.parse(doc.asOf),minimum:Date.parse(archive.dates.at(-1)!),
  updated:doc=>doc.publishedAt?Date.parse(doc.publishedAt):Date.parse(doc.asOf),
};
const health:Feed<ReturnType<typeof parseHealth>>={
  url:publicResource('health.json'),key:'wzy:health:1',interval:60_000,limit:48_000,
  parse:parseHealth,revision:d=>Date.parse(d.updatedAt),minimum:0,
};
const forward:Feed<ReturnType<typeof parseForward>>={
  url:publicResource('forward.json'),key:'wzy:forward:1',interval:300_000,limit:48_000,
  parse:parseForward,revision:d=>Date.parse(d.asOf),minimum:0,
};
const lean:Feed<ReturnType<typeof parseLean>>={
  url:publicResource('trends.json'),key:'wzy:trends:1',interval:300_000,limit:64000,
  parse:parseLean,revision:d=>Date.parse(d.asOf),updated:d=>Date.parse(d.publishedAt!),minimum:Date.parse(archive.dates.at(-1)!),
};

const performanceFeed:Feed<ReturnType<typeof parsePerformance>>={
  url:publicResource('performance.json'),key:'wzy:metrics:1',interval:300_000,limit:1_500_000,large:true,
  parse:parsePerformance,revision:d=>Date.parse(d.asOf),updated:d=>Date.parse(d.checkedAt)+d.revision,minimum:0,
};
const candles:Feed<ReturnType<typeof parseCandles>>={
  url:publicResource('charts.json'),key:'wzy:candles:1',interval:300_000,large:true,limit:2_000_000,
  parse:parseCandles,revision:d=>Date.parse(d.asOf),updated:d=>Date.parse(d.asOf)+d.revision,minimum:0,
};
const risk:Feed<ReturnType<typeof parseMatrix>>={
  url:publicResource('risk.json'),key:'wzy:risk:1',interval:300_000,large:true,limit:1_500_000,
  parse:parseMatrix,revision:d=>Date.parse(d.asOf),updated:d=>Date.parse(d.asOf)+d.revision,minimum:0,
};
export const useCandles=(enabled:boolean)=>usePublication(candles,enabled);
export const useRisk=(enabled:boolean)=>usePublication(risk,enabled);

// Fixed, anonymous public URLs only. file:// and https:// share this path.
// Failures never replace a dated publication or prevent the other feeds loading.
function usePublication<T>(spec:Feed<T>,active:boolean) {
  const [data,setData]=useState<T|null>(null);
  const [phase,setPhase]=useState<Phase>('loading');
  const [nonce,reload]=useState(0);
  const best=useRef(spec.minimum);
  const latestUpdate=useRef(0);
  const modified=useRef<string|null>(null);
  const last=useRef<T|null>(null);
  useEffect(()=>{
    if(!active) return;
    let alive=true, busy=false, req:AbortController|undefined;
    function accept(raw:string) {
      if(!raw||raw.length>spec.limit) throw Error('size');
      const next=spec.parse(JSON.parse(raw));
      const revision=spec.revision(next);
      const update=spec.updated?.(next)??revision;
      if(revision<best.current||update<latestUpdate.current) throw Error('outdated');
      if(last.current&&update===latestUpdate.current&&spec.url===closeUrl&&modified.current)return last.current;
      best.current=revision;
      latestUpdate.current=update;
      last.current=next;
      setData(next);
      return next;
    }
    if(!last.current)try { accept(localStorage.getItem(spec.key)||''); } catch {}
    async function refresh() {
      if(!alive||busy||document.hidden) return;
      busy=true;
      req=new AbortController();
      const timer=setTimeout(()=>req?.abort(),15_000);
      const options:RequestInit={signal:req.signal,credentials:'omit',referrerPolicy:'no-referrer',redirect:'error',cache:'no-cache'};
      try {
        // For large model files, recheck the object timestamp before fetching
        // the entire publication. A missing/excluded Last-Modified falls back to GET.
        if(spec.large&&modified.current&&last.current) {
          const head=await fetch(spec.url,{...options,method:'HEAD'}).catch(()=>null);
          if(head?.ok&&modified.current===head.headers.get('last-modified')) {
            if(alive) setPhase('verified');
            return;
          }
        }
        const res=await fetch(spec.url,options);
        if(!res.ok||Number(res.headers.get('content-length'))>spec.limit) throw Error('unavailable');
        const raw=await res.text();
        if(!alive) return;
        const next=accept(raw);
        modified.current=res.headers.get('last-modified');
        setPhase('verified');
        const text=JSON.stringify(spec.encode?.(next)??next);
        if(spec.large){
          const saved=await remember(spec.key,{raw:text,modified:modified.current});
          try {
            if(saved)localStorage.removeItem(spec.key);
            else if(spec.url===closeUrl)localStorage.setItem(spec.key,text);
          }catch{}
        }else try { localStorage.setItem(spec.key,text); } catch {}
      } catch {
        if(alive) setPhase('unavailable');
      } finally { clearTimeout(timer); busy=false; }
    }
    if(spec.large&&!last.current){
      void Promise.race([cached(spec.key),new Promise<undefined>(resolve=>setTimeout(resolve,350))]).then(saved=>{
        if(!alive)return;
        if(saved&&!last.current)try{accept(saved.raw);modified.current=saved.modified}catch{}
        void refresh();
      });
    }else void refresh();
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

type Archive=ReturnType<typeof historyPaths>;
async function read(url:string,limit:number,signal:AbortSignal){
  const timeout=AbortSignal.timeout(20000);
  const response=await fetch(url,{signal:AbortSignal.any([signal,timeout]),credentials:'omit',
    referrerPolicy:'no-referrer',cache:'no-cache',redirect:'error'});
  if(!response.ok||Number(response.headers.get('content-length'))>limit)throw Error('archive');
  const text=await response.text();
  if(text.length>limit)throw Error('size');
  return text;
}
async function getDay(day:Archive[number],signal:AbortSignal){
  const hit=await cached(day.path);
  const validate=(raw:string)=>{
    const entry=parseClose(JSON.parse(raw));
    if(entry.revision!==1||entry.asOf!==day.asOf||entry.publishedAt!==day.publishedAt)throw Error('revision');
    return entry;
  };
  if(hit)try{return validate(hit.raw)}catch{}
  const entry=validate(await read(day.url,close.limit,signal));
  void remember(day.path,{raw:JSON.stringify(entry),modified:null});
  return entry;
}
// Do not download an entire year to view one day. The manifest may only
// point into the immutable, same-origin history prefix on public storage.
export function useArchiveDay(data:Publication|null,index:Archive,date:string){
  const [saved,save]=useState<Publication|null>(null);
  const [failed,fail]=useState('');
  const [attempt,retry]=useState(0);
  const day=index.find(d=>d.asOf===date);
  const needed=day&&!data?.history?.some(h=>h.asOf===date)?day:undefined;
  const current=needed&&saved?.asOf===date&&saved.publishedAt===needed.publishedAt?saved:null;
  useEffect(()=>{
    if(!needed||current)return;
    const controller=new AbortController();
    fail('');
    void getDay(needed,controller.signal).then(entry=>{
      if(!controller.signal.aborted)save(entry);
    }).catch(()=>{if(!controller.signal.aborted)fail(needed.asOf)});
    return ()=>controller.abort();
  },[needed,current,attempt]);
  const publication=useMemo(()=>data&&current?{...data,history:[...(data.history??[]),current]}:data,[data,current]);
  return {publication,waiting:!!needed&&!current,error:!!date&&date===failed,retry:()=>retry(n=>n+1)};
}

// Only alert evaluation requires recent intermediary observations.
function useHistory(doc:Publication|null,enabled:boolean,watch:boolean){
  const [loaded,set]=useState<{doc:Publication;history:Publication[];incomplete:boolean;index:Archive;watch:boolean}|null>(null);
  const [attempt,retry]=useState(0);
  const complete=loaded&&!loaded.incomplete&&(loaded.watch||!watch)?loaded.doc.asOf:undefined;
  useEffect(()=>{
    if(!enabled||!doc?.revision||doc.asOf===complete)return;
    const abort=new AbortController();
    let timer:ReturnType<typeof setTimeout>|undefined;
    void (async()=>{
      const history:Publication[]=[];
      let incomplete=false;
      let index:Archive=[];
      try{
        const manifest=JSON.parse(await read(publicResource('manifest.json'),1_000_000,abort.signal));
        index=historyPaths(manifest,doc.asOf);
        const days=watch?index.slice(0,10):[];
        if(!manifest.entries.some((e:Publication)=>e.asOf===doc.asOf&&e.revision===doc.revision))incomplete=true;
        for(const day of days){
          if(abort.signal.aborted)return;
          try{
            history.push(await getDay(day,abort.signal));
          }catch{incomplete=true}
        }
        if(days.length>0&&doc.sessions.slice(-days.length-1,-1).some(d=>!history.find(item=>item.asOf===d)))incomplete=true;
      }catch{incomplete=true}
      if(!abort.signal.aborted){
        set({doc,history,incomplete,index,watch});
        if(incomplete)timer=setTimeout(()=>retry(n=>n+1),300_000);
      }
    })();
    return ()=>{abort.abort();clearTimeout(timer)};
  },[doc,enabled,attempt,complete,watch]);
  return useMemo(()=>doc&&loaded?.doc.asOf===doc.asOf?{
    data:{...doc,history:loaded.history,historyIncomplete:loaded.incomplete},index:loaded.index
  }:{data:doc,index:[]},[doc,loaded]);
}

export function useHeatmapModel(active:boolean,status:Official['health']){
  const model=usePublication(close,active);
  const performance=usePublication(performanceFeed,active);
  const verified=active&&model.phase==='verified'&&performance.phase==='verified'&&status.phase==='verified';
  const data=useMemo(()=>applyDeployment(model.data,performance.data,status.data,verified),
    [model.data,performance.data,status.data,verified]);
  return {...model,data};
}
export function useOfficial(active:boolean,interactive=true,needDetails=true,watch=false) {
  const summary=usePublication(daily,active);
  const tape=usePublication(market,active&&interactive);
  const status=usePublication(health,active&&interactive);
  const outlook=usePublication(forward,active&&interactive&&needDetails);
  const trend=usePublication(lean,active&&interactive&&!needDetails);
  const live=usePublication(close,active&&interactive&&(needDetails||trend.phase==='unavailable'));
  const performance=usePublication(performanceFeed,active&&interactive&&(needDetails||trend.phase==='unavailable'));
  const verified=live.phase==='verified'&&performance.phase==='verified'&&status.phase==='verified';
  const candidate=useMemo(()=>applyDeployment(live.data,performance.data,status.data,verified),
    [live.data,performance.data,status.data,verified]);
  const history=useHistory(candidate,active&&interactive&&needDetails,watch);
  const model={...live,...history};
  return {rows:summary.data??archived,phase:summary.phase,retry:summary.retry,tape,model,trend,health:status,forward:outlook,performance};
}
export type Official=ReturnType<typeof useOfficial>;
