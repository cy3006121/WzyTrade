// Display projections. No settlement calls or mutation of server snapshots.
import type { Pick as Signal, Desk, Quote } from '@/components/live-desk';
import type { ResearchSession } from '@/components/research';

export const horizons = [
  { key: 'short', title: '短期', span: '15 個交易日', sessions: 15 },
  { key: 'medium', title: '中期', span: '3–6 個月', sessions: 126 },
  { key: 'long', title: '長期', span: '1–3 年', sessions: 504 },
] as const;
export type PlanPeriod = typeof horizons[number]['key'];

// The original unsuffixed links always refer to the 15-session plans.
export function planHref(section:'signals'|'tracking', period:PlanPeriod) {
  return '#' + section + (period === 'short' ? '' : '/' + period);
}

export function analyzeStock(ticker:string, period?:PlanPeriod) {
  if (!ticker.trim()) return;
  window.location.hash='analysis/sim';
  window.dispatchEvent(new CustomEvent('analyze-stock',{detail:period ? {ticker,period} : ticker}));
}
export const BASE=100000;
export const tagOptions=['嚴格執行','提早停利','追價進場','按計畫止損','延遲出場'] as const;
export type Preferences={capital:string;risk:string;even:boolean;custom:boolean};
export const initial:Preferences={capital:String(BASE),risk:'',even:true,custom:false};
export const storageKey=(scope:string)=>'as15:position:v1:'+scope;
export const validCapital=(s:string)=>/^\d{1,12}(?:\.\d{1,2})?$/.test(s)&&Number(s)>0;
export const validRisk=(s:string)=>/^\d{1,3}(?:\.\d{1,4})?$/.test(s)&&Number(s)<=100;
export const priceOK=(s:string)=>/^\d{1,12}(?:\.\d{1,8})?$/.test(s)&&Number(s)>0;
export function parsePref(raw:string|null):Preferences {
  try{
    const p=JSON.parse(raw||'null');
    if(p&&typeof p.capital==='string'&&validCapital(p.capital)&&typeof p.risk==='string'&&
      (p.risk===''||validRisk(p.risk))&&typeof p.even==='boolean'&&typeof p.custom==='boolean')
      return {capital:p.capital,risk:p.risk,even:p.even,custom:p.custom};
  }catch{}
  return {...initial};
}
export function riskDefault(session?:ResearchSession){
  const risk=session?.summary.regime.risk;
  return risk!=null&&Number.isFinite(risk)?String(Number((risk*100).toFixed(4))):'';
}
// Use scaled integers for both floors so rounding cannot buy an extra share.
function units(s:string,digits:number){
  const [a,b='']=s.split('.');
  return BigInt(a+b.padEnd(digits,'0'));
}
export function position(capital:string,risk:string,buy:string,stop:string,even:boolean) {
  if(!validCapital(capital)||!validRisk(risk)||!priceOK(buy)||!priceOK(stop))return null;
  const amount=units(capital,8),price=units(buy,8),distance=price-units(stop,8);
  if(distance<=0n)return null;
  const byLoss=amount*units(risk,4)/(1000000n*distance);
  const byWeight=amount*15n/(100n*price);
  let qty=byLoss<byWeight?byLoss:byWeight;
  if(even)qty-=qty%2n;
  if(qty>999999999999n)return null;
  return {qty:Number(qty),investment:Number(qty*price)/1e8,loss:Number(qty*distance)/1e8,
    limit:byLoss<byWeight?'risk':'weight',budget:Number(capital)*Number(risk)/100};
}
export function project(session:ResearchSession,capital:number){
  const a=session.summary.account,ratio=capital/BASE;
  const orders=session.summary.orders.map(p=>{
    const entry=p.entry??p.high;
    const allocation=entry*p.qty*ratio;
    const risk=p.qty*(entry*1.001-p.stop*.999)*ratio;
    return {item:p,allocation,risk,shares:p.qty*ratio};
  });
  return {equity:a.equity*ratio,free:a.free*ratio,reserved:a.reserved*ratio,pnl:(a.equity-BASE)*ratio,
    risk:orders.reduce((n,p)=>n+p.risk,0),orders,ratio};
}
export function zone(p:Signal){
  const factor=p.split_factor>0?p.split_factor:1;
  return {lower:p.buy_low/factor,upper:p.buy_high/factor,tp1:p.tp1/factor,tp2:p.tp2/factor,stop:p.stop_loss/factor};
}
export function reference(q:Quote|undefined,last:{close:number;date:string}){
  if(q?.price&&q.price>0&&['LIVE','LAST','CLOSE'].includes(q.status)&&q.asOf&&Number.isFinite(Date.parse(q.asOf))){
    const d=new Intl.DateTimeFormat('en-CA',{timeZone:'America/New_York'}).format(new Date(q.asOf));
    if(d>=last.date)return {price:q.price,label:q.status==='LIVE'?'現價':q.status==='LAST'?'末價':'收盤',day:d};
  }
  return {price:last.close,label:'收盤',day:last.date};
}
export type Marker={label:string;price:number;color:string};
export function spread(lines:Marker[],y:(price:number)=>number,min:number,max:number,space:number){
  const sorted=lines.map(l=>({...l,origin:y(l.price),at:0})).sort((a,b)=>a.origin-b.origin);
  const step=Math.min(space,(max-min)/Math.max(1,sorted.length-1));
  let above=min-step;
  for(const l of sorted){l.at=Math.max(above+step,l.origin);above=l.at}
  let below=max+step;
  for(let i=sorted.length-1;i>=0;i--){sorted[i].at=Math.min(below-step,sorted[i].at);below=sorted[i].at}
  return sorted;
}
export function deviation(buy:string,p:Signal) {
  const band=zone(p);
  return priceOK(buy)?100*(Number(buy)/((band.lower+band.upper)/2)-1):null;
}
const verdicts:Record<string,string>={
  slots:'投組名額已滿',score:'評分未達標',existing:'已有計畫',sector:'產業名額已滿',
  distance:'止損距離超過 10%',correlation:'相關性 ≥ 0.80',budget:'可用預算不足',
  unresolved:'原因未分列',limit:'當日新增名額已滿',quartile:'未進入前 25%',
};
export function verdict(p:Signal,desk:Desk){
  const snap=desk.research?.find(r=>r.session_date===p.recommendation_date);
  if(!snap)return {label:'模擬投組尚未同步',tone:''};
  const s=snap.summary,order=s.orders.find(v=>v.ticker===p.ticker);
  if(order)return {label:order.signal===p.recommendation_date?'模擬投組也在等進場':
    order.phase==='ACTIVE'?'模擬投組已持有':'模擬投組已有待進場計畫',tone:'ok'};
  if(s.regime.mode==='PAUSE')return {label:'模擬投組因市況暫停新增',tone:'warn'};
  if(s.missing?.includes(p.ticker))return {label:'模擬投組缺少行情',tone:''};
  const k=desk.v2Review?.day===p.recommendation_date?desk.v2Review.byTicker[p.ticker]:null;
  return k&&verdicts[k]?{label:'模擬投組略過 · '+verdicts[k],tone:'warn'}:{label:'模擬投組未選入此股',tone:''};
}
export function earningsBadge(date:string|null,today:string,estimated:boolean) {
  if(!date)return null;
  const days=Math.round((Date.parse(date)-Date.parse(today))/86400000);
  if(!Number.isFinite(days)||days<0)return null;
  return {days,tone:days<=5?'danger':days<=15?'warn':'',text:(estimated?'估計':'')+(days?'距財報 '+days+' 天':'今日財報')};
}
export type PickEvent={pick_id:string;session_date:string;sequence:number;from_status:string;to_status:string;fill_price:number|null};
export type Review={day:string;byTicker:Record<string,string>};
export const statuses:Record<string,string>={PENDING:'等待進場',ACTIVE:'持有中',HIT_TP1:'達到第一目標',HIT_TP2:'達到第二目標',HIT_SL:'觸及止損',CANCELLED:'未進場作廢',EXPIRED_15D:'15 日到期結算'};
const paperLabels:Record<string,string>={ENTRY:'進場',TP1_HALF:'第一目標賣出一半',TP2:'第二目標賣出剩餘股數',STOP:'觸及止損',EXPIRED_15D:'15 日到期結算',CANCELLED:'未進場作廢'};
export type Step={day:string;text:string;price?:number|null;qty?:number;kind:string};
export function timeline(p:Signal,events?:PickEvent[]|null):Step[]{
  const rows=(events||[]).filter(e=>e.pick_id===p.id)
    .sort((a,b)=>a.session_date.localeCompare(b.session_date)||a.sequence-b.sequence);
  return [{day:p.recommendation_date,text:'發布計畫 · 等待進場',kind:'NEW'},
    ...rows.map(e=>({day:e.session_date,text:statuses[e.from_status]+' → '+statuses[e.to_status],
      price:e.fill_price,kind:e.to_status}))];
}
export function paperTimeline(ticker:string,signal:string,through:string,sessions:ResearchSession[],dates:string[]):Step[]{
  const rows=sessions.filter(s=>s.session_date<=through&&s.session_date>=signal)
    .sort((a,b)=>a.session_date.localeCompare(b.session_date));
  const steps:Step[]=[{day:signal,text:'建立模擬計畫 · 等待進場',kind:'NEW'}];
  for(const s of rows){
    for(const e of s.summary.events)if(e.ticker===ticker&&e.signal===signal&&e.day<=through)
      steps.push({day:e.day,text:paperLabels[e.type]||'模擬異動',price:e.price,qty:e.qty,kind:e.type});
  }
  const half=steps.find(s=>s.kind==='TP1_HALF');
  if(half&&!steps.some(e=>e.day===half.day&&['TP2','STOP','EXPIRED_15D'].includes(e.kind))){
    const next=dates.find(d=>d>half.day);
    const entry=steps.find(s=>s.kind==='ENTRY')?.price;
    if(next)steps.push({day:next,text:(next>through?'預定':'依規則')+'上移止損至進場價',price:entry,kind:'MOVE'});
  }
  // Stable sort preserves the exchange's event sequence within one session.
  return steps.sort((a,b)=>a.day.localeCompare(b.day)||Number(b.kind==='MOVE')-Number(a.kind==='MOVE'));
}
export type Activity={ticker:string;signal:string;kind:string;label:string;price?:number|null;id?:string};
export const metrics=['新增計畫','觸發進場','第一目標達成','止損或作廢'];
export function latestDay(d:Desk){
  return [d.selection?.session_date,d.featured[0]?.recommendation_date,d.recap?.recap_date,d.research?.[0]?.session_date,
    d.run?.outcome==='OK'?d.run.through_date:null,...(d.pickEvents||[]).map(e=>e.session_date)]
    .filter((s):s is string=>Boolean(s)).sort().at(-1);
}
export function changes(d:Desk,day:string,v2:boolean){
  const buckets:Activity[][]=[[],[],[],[]];
  const snap=d.research?.find(r=>r.session_date===day);
  if(v2){
    if(!snap)return null;
    for(const o of snap.summary.orders)if(o.signal===day)
      buckets[0].push({ticker:o.ticker,signal:o.signal,kind:'NEW',label:'模擬待進場'});
    for(const e of snap.summary.events){
      const i=({ENTRY:1,TP1_HALF:2,STOP:3,CANCELLED:3} as Record<string,number>)[e.type];
      if(e.day===day&&i!=null)buckets[i].push({ticker:e.ticker,signal:e.signal,kind:e.type,label:paperLabels[e.type],price:e.price});
    }
    const prev=d.tradingDates?.findIndex(v=>v===day)??-1;
    if(prev>0){
      const last=d.tradingDates![prev-1];
      const previous=d.research?.find(s=>s.session_date===last);
      for(const o of previous?.summary.orders||[])if(o.firstDay===last)
        buckets[2].push({ticker:o.ticker,signal:o.signal,kind:'MOVE',price:o.entry,label:'依規則上移止損至進場價'});
    }
  }else{
    const picks=new Map([...d.open,...d.closed,...d.featured].map(p=>[p.id,p]));
    for(const p of picks.values())if(p.recommendation_date===day)
      buckets[0].push({ticker:p.ticker,signal:day,id:p.id,label:'短線計畫',kind:'NEW'});
    for(const e of d.pickEvents||[]){
      const p=picks.get(e.pick_id);
      const i=({ACTIVE:1,HIT_TP1:2,HIT_SL:3,CANCELLED:3} as Record<string,number>)[e.to_status];
      if(!p||e.session_date!==day||i==null)continue;
      buckets[i].push({ticker:p.ticker,signal:p.recommendation_date,id:p.id,price:e.fill_price,kind:e.to_status,label:statuses[e.to_status]});
    }
  }
  return buckets;
}
