'use client';
import {useState,useEffect} from 'react';
import {Calculator,ChevronDown,ClipboardPenLine,SlidersHorizontal} from 'lucide-react';
import {currency,points} from '@/lib/market';
import {initial,parsePref,position,riskDefault,storageKey,validCapital,validRisk,zone,type Preferences} from '@/lib/desk-ux';
import type {ResearchSession} from './research';
import type {Pick as Signal} from './live-desk';

export function usePreferences(scope?:string|null,session?:ResearchSession){
  const [saved,set]=useState<{scope?:string|null;p:Preferences}>({p:initial});
  const [local,available]=useState(true);
  useEffect(()=>{
    if(!scope)return;
    const key=storageKey(scope);
    try{set({scope,p:parsePref(localStorage.getItem(key))});available(true)}
    catch{set({scope,p:initial});available(false)}
    function sync(e:StorageEvent){
      if(e.key===key||e.key===null)set({scope,p:parsePref(e.newValue)});
    }
    window.addEventListener('storage',sync);
    return ()=>window.removeEventListener('storage',sync);
  },[scope]);
  const p=saved.scope===scope?saved.p:initial;
  const auto=riskDefault(session);
  function change(v:Partial<Preferences>){
    const next={...p,...v};
    set({scope,p:next});
    if(scope&&validCapital(next.capital)&&(next.risk===''||validRisk(next.risk))){
      try{localStorage.setItem(storageKey(scope),JSON.stringify(next));available(true)}
      catch{available(false)}
    }
  }
  return {p,auto,mode:session?.summary.regime.mode,day:session?.session_date,change,
    temporary:!scope||!local};
}
export type Settings=ReturnType<typeof usePreferences>;
export type Draft={buy:string;qty:string};
function Fields({settings:s}:{settings:Settings}){
  const {p,change}=s;
  return <>
    <div className="ux-fields">
      <label>試算本金（美元）
        <input type="text" inputMode="decimal" maxLength={15} value={p.capital}
          aria-invalid={!validCapital(p.capital)} onChange={e=>change({capital:e.target.value.trim().replaceAll(',','')})}/>
      </label>
      <label>單筆最大風險（%）
        <input type="text" inputMode="decimal" maxLength={8} value={p.risk}
          aria-invalid={!!p.risk&&!validRisk(p.risk)} placeholder={s.auto?'自動 '+s.auto+'%':'請輸入風險'}
          onChange={e=>change({risk:e.target.value.trim()})}/>
      </label>
    </div>
    <div className="ux-help">
      <span>{s.auto!==''?'市況預設 '+s.auto+'% · '+s.day:'當日沒有預設值，請填寫單筆風險'}</span>
      {p.risk!==''&&<button type="button" onClick={()=>change({risk:''})}>恢復自動</button>}
    </div>
    {!validCapital(p.capital)&&<p role="alert">請輸入正數資金，最多兩位小數。</p>}
    {p.risk!==''&&!validRisk(p.risk)&&<p role="alert">風險需介於 0 與 100%，最多四位小數。</p>}
    {s.temporary&&<p role="status">本機儲存無法使用，設定只在本頁有效。</p>}
  </>;
}
export function CapitalControls({settings:s}:{settings:Settings}){
  const {p,change}=s;
  return <div className="ux-cap">
    <div className="ux-cap-line">
      <strong><SlidersHorizontal size={16}/> 模擬資金</strong>
      <div className="ux-switch" role="group" aria-label="投組金額顯示方式">
        <button type="button" aria-pressed={!p.custom} onClick={()=>change({custom:false})}>預設 $100,000</button>
        <button type="button" aria-pressed={p.custom} onClick={()=>change({custom:true})}>自訂資金 {validCapital(p.capital)?'($'+Number(p.capital).toLocaleString('en-US',{maximumFractionDigits:2})+')':''}</button>
      </div>
    </div>
    {p.custom&&<div className="ux-edit">
      <Fields settings={s}/>
      <p className="ux-alert">依本金等比例換算。若按偶數股重算，實際股數可能不同。</p>
      <p>資金與風險設定僅保留在此瀏覽器。單筆風險只用於個人部位試算，不影響模擬投組原本的股數與績效。</p>
    </div>}
  </div>;
}

// TRK-06 & SIM-05. Copying creates a draft. It never submits a transaction.
export function Sizer({p,settings:s,onFill,initialPrice,disabled=false}:{
  p:Signal;settings:Settings;onFill:(d:Draft)=>void;initialPrice?:string;disabled?:boolean;
}){
  const band=zone(p),mid=(band.lower+band.upper)/2;
  const [buy,edit]=useState(initialPrice||String(Number(mid.toFixed(8))));
  const risk=s.p.risk||s.auto,stop=String(Number(band.stop.toFixed(8)));
  const res=position(s.p.capital,risk,buy,stop,s.p.even);
  return <details className="ux-sizer">
    <summary><Calculator size={17}/>試算可買股數<ChevronDown size={15}/></summary>
    <div className="ux-edit">
      <Fields settings={s}/>
      <label>試算買價（美元）
        <input aria-label={p.ticker+' 試算買價'} inputMode="decimal" maxLength={21} value={buy} onChange={e=>edit(e.target.value.trim())}/>
      </label>
      <div className="ux-help"><span>計畫止損價 {currency(band.stop)}</span>
        <button type="button" onClick={()=>edit(String(Number(mid.toFixed(8))))}>用區間中點</button></div>
      <label className="ux-check"><input type="checkbox" checked={s.p.even} onChange={e=>s.change({even:e.target.checked})}/>向下取偶數股</label>
      {res?<div className="ux-result" aria-live="polite">
        <div><span>試算股數</span><b>{res.qty.toLocaleString('en-US')} 股</b></div>
        <div><span>預估投入金額</span><b>{currency(res.investment)}</b></div>
        <div><span>按止損價成交的虧損</span><b className={res.loss?'v2-neg':''}>{res.loss?'−':''}{currency(res.loss)}</b></div>
        <p>{!Number(risk)?'風險為零，暫停新增。':!res.qty?'目前預算不足以配置最小股數。':
          '風險預算 $'+points(res.budget)+'，受'+(res.limit==='weight'?'單檔 15% 上限':'單筆風險上限')+'限制。'}</p>
      </div>:<p className="ux-alert" role="status">{Number(buy)<=band.stop?'試算買價必須高於止損價。':'請核對資金、風險及買價。'}</p>}
      <p>按試算本金計算，未計費用與滑價。若股價跳空，虧損可能更大。</p>
      <button type="button" disabled={!res?.qty||disabled} className="ux-fill"
        onClick={()=>res?.qty&&onFill({buy,qty:String(res.qty)})}><ClipboardPenLine size={16}/>填入交易日誌</button>
    </div>
  </details>;
}
