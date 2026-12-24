'use client';
import {useState} from 'react';
import {ChevronDown,ChevronRight,History,Sunrise,ArrowDownRight,ArrowUpRight,Plus,LogIn,ShieldCheck} from 'lucide-react';
import {Modal} from './interface';
import {currency} from '@/lib/market';
import {changes,latestDay,metrics,paperTimeline,timeline,verdict,type Activity,type Step} from '@/lib/desk-ux';
import type {Desk,Pick as Signal} from './live-desk';
import type {ResearchSession} from './research';

export function ReviewBadge({desk,p}:{desk:Desk;p:Signal}){
  const result=verdict(p,desk);
  return <span className={'ux-verdict '+result.tone} title={'以 '+p.recommendation_date+' 的模擬投組紀錄比對'}>
    <ShieldCheck size={15}/>{result.label}</span>;
}
function Trail({steps}:{steps:Step[]}){
  return <ol className="ux-trail">
    {steps.map((s,i)=><li key={s.day+i} className={['STOP','HIT_SL'].includes(s.kind)?'danger':s.kind.startsWith('TP')||s.kind.startsWith('HIT_TP')?'ok':''}>
      <time>{s.day}</time><b>{s.text}</b>
      <span>{s.qty?Number(s.qty.toFixed(6))+' 股 · ':''}{s.price==null?'':currency(s.price)}</span>
    </li>)}
  </ol>;
}
export function SignalEvents({p,events}:{p:Signal;events:Desk['pickEvents']}){
  const rows=timeline(p,events);
  return <div className="ux-history">
    <h3><History size={17}/> 短線計畫的進出場紀錄</h3>
    <Trail steps={rows}/>
    {!events||p.status!=='PENDING'&&rows.at(-1)?.kind!==p.status?
      <p>完整事件暫未同步，請稍後重新讀取。</p>:p.status==='PENDING'&&<p>等待符合進場條件，尚無成交。</p>}
  </div>;
}
export type PaperKey={ticker:string;signal:string;through:string};
export function PaperHistory({item,sessions,dates,close}:{item:PaperKey;sessions:ResearchSession[];dates:string[];close:()=>void}){
  const steps=paperTimeline(item.ticker,item.signal,item.through,sessions,dates);
  return <Modal title={item.ticker+' 模擬倉位詳情'} label="模擬投組" onClose={close}>
    <div className="ux-history"><h3><History size={17}/> 模擬進度 · 截至 {item.through}</h3>
      <Trail steps={steps}/>
      <p>依基準股數及美東交易日顯示。上移止損是次日風控規則，沒有額外成交，尚未抵銷費用。</p>
      {item.signal<sessions.at(-1)!.session_date&&<p>僅列出最近 30 份快照內可核對的事件。</p>}
    </div>
  </Modal>;
}
const icons=[Plus,LogIn,ArrowUpRight,ArrowDownRight];
export function Morning({desk:d,inspect}:{desk:Desk;inspect:(p:Signal)=>void}){
  const [show,expand]=useState(true),[paperMode,choose]=useState(false),[focus,select]=useState(-1);
  const [paper,open]=useState<PaperKey|null>(null);
  const day=latestDay(d);
  if(!day)return null;
  const lists=changes(d,day,paperMode);
  function view(a:Activity){
    if(paperMode){open({ticker:a.ticker,signal:a.signal,through:day!});return}
    const p=[...d.featured,...d.open,...d.closed].find(p=>p.id===a.id);
    if(p)inspect(p);
  }
  const labels=metrics.map((m,i)=>i===2&&paperMode?'減半或上移止損':m);
  return <aside className="ux-morning" aria-label="最新異動">
    <div className="ux-morning-top">
      <button className="ux-expand" aria-expanded={show} onClick={()=>expand(!show)}>
        <Sunrise size={18}/>最新異動 <ChevronDown size={15}/></button>
      <time>{day} ET</time>
      {show&&<div className="ux-switch" role="group" aria-label="選擇計畫類型">
        {[false,true].map(flag=><button key={String(flag)} aria-pressed={flag===paperMode} onClick={()=>{choose(flag);select(-1)}}>
          {flag?'模擬投組':'短線計畫'}</button>)}
      </div>}
    </div>
    {show&&(!lists?<p className="ux-note">這天的模擬結果尚未更新。可切換到「短線計畫」查看當日異動。</p>:<>
      <div className="ux-metrics">
        {labels.map((m,i)=>{
          const Icon=icons[i],unavailable=i>0&&!paperMode&&d.pickEvents==null;
          return <button key={m} aria-pressed={focus===i} disabled={unavailable} onClick={()=>select(focus===i?-1:i)}>
            <Icon size={17}/><span>{m}</span><b>{unavailable?'—':lists[i].length}</b>
          </button>;
        })}
      </div>
      {!paperMode&&d.pickEvents==null&&<p className="ux-note">短線計畫的成交紀錄尚未更新。</p>}
      {focus>=0&&<div className="ux-activity" aria-live="polite">
        <div><b>{paperMode?'模擬投組':'短線計畫'} · {labels[focus]}</b><button onClick={()=>select(-1)}>收合清單</button></div>
        {!lists[focus].length&&<p>當日沒有此類異動。</p>}
        {lists[focus].map((a,i)=><button key={i} onClick={()=>view(a)}>
          <strong>{a.ticker}</strong><span>{a.signal} 計畫</span><span>{a.label}</span>
          <b>{a.price!=null?currency(a.price):''}</b><ChevronRight size={16}/></button>)}
        {focus===2&&<p>{paperMode?'分列當日減半與次交易日上移止損事件。上移時未計費用。':'只計入達到第一目標後整筆結案的短線計畫。'}</p>}
      </div>}
    </>)}
    {paper&&d.research?.length?<PaperHistory item={paper} sessions={d.research} dates={d.tradingDates||[]} close={()=>open(null)}/>:null}
  </aside>;
}
