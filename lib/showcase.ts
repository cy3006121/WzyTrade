import type {Desk, Journal, Pick, Quote} from '@/components/live-desk';
import snapshot from './snapshot.json';
import {barsAt,latestDate,sessions,tickers} from './market';

export const key='as15:showcase:workspace';
const all = [...snapshot.open,...snapshot.closed] as unknown as Pick[];
const ids=new Set(all.map(p=>p.id));
export function deskFrom(input?: string|null):Desk{
 let watchlist:string[]=[],journals:Journal[]=[];
 try{
  const stored=JSON.parse(input||'{}');
  if(Array.isArray(stored.watchlist))watchlist=[...new Set<string>(stored.watchlist.filter((id:string)=>ids.has(id)))];
  if(Array.isArray(stored.journals))journals=stored.journals.filter((j:Journal)=>j && ids.has(j.pick_id)&&
   [j.actual_buy_price,j.shares,...(j.actual_exit_price!=null?[j.actual_exit_price]:[])].every(v=>Number.isFinite(v)&&v>0)&&typeof j.review_notes==='string'&&Array.isArray(j.discipline_tags)&&j.discipline_tags.every(t=>typeof t==='string'));
 }catch{}
 return {...snapshot,preferenceScope:'showcase',watchlist,journals,run:null,recap:null,shareBasis:{through:latestDate,events:{}},
 tradingDates:sessions,featured:all.filter(p=>p.recommendation_date===latestDate)} as unknown as Desk
}
export function loadDesk(){
 try{return deskFrom(localStorage.getItem(key))}catch{return deskFrom()}
}
export function persist(desk:Desk) {
 try{localStorage.setItem(key,JSON.stringify({watchlist:desk.watchlist,journals:desk.journals}));return true}catch{return false}
}
export function parseJournal(j:Journal){
 if(!ids.has(j.pick_id) || j.review_notes.length>10000 ||
    ![j.actual_buy_price,j.shares,...(j.actual_exit_price!=null?[j.actual_exit_price]:[])].every(v=>Number.isFinite(v)&&v>0&&v<1e12))throw Error('INVALID_JOURNAL');
 return j
}
export const displayed:Record<string,Quote>=Object.fromEntries(tickers.map(symbol=>{
 const b=barsAt(symbol,latestDate), price=b.at(-1)!.close,changePct=(price/b.at(-2)!.close-1)*100;
 return [symbol,{symbol,price,changePct,asOf:latestDate+'T21:00:00Z',status:'CLOSE',session:latestDate}];
}));
export function resetLocal(){
 for(const k of Object.keys(localStorage)){
  if(k.startsWith('as15:showcase:')||k.startsWith('as15.portfolio.')||k==='as15:position:v1:showcase')localStorage.removeItem(k)
 }
 window.location.reload()
}
