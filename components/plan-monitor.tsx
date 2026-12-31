'use client';

import {useMemo,useState} from 'react';
import type {horizons} from '@/lib/horizon-data';
import {planId,price,type SavedPlan} from '@/lib/analysis-tools';
import {planStatus,stages,type Stage} from '@/lib/plan-status';
import {useLedger} from './use-ledger';

const money=(v:number|null)=>v===null?'—':(v<0?'−':'')+price(Math.abs(v));
export function PlanMonitor({models,plans}:{models:typeof horizons;plans:SavedPlan[]}){
  const {rows}=useLedger();
  const [filter,select]=useState<Stage|'all'>('all');
  const records=useMemo(()=>plans.map(p=>({p,...planStatus(models,p,rows)})),[plans,models,rows]);
  if(!plans.length)return null;
  const list=records.filter(v=>filter==='all'||v.stage===filter);
  return <section className="wp-card wi-card wi-monitor">
    <div className="wi-row"><h2>進出場追蹤</h2><a href="#portfolio">登錄或關聯成交 →</a></div>
    <p>在「我的持股」新增或編輯成交時，選擇同一份追蹤計畫。買賣與損益只採用你明確關聯的紀錄。進場期自建立日後第一個交易日起算。</p>
    <div className="wi-toggle" role="group" aria-label="進出場狀態">
      <button onClick={()=>select('all')} aria-pressed={filter==='all'}>全部 {records.length}</button>
      {(Object.keys(stages) as Stage[]).map(k=><button key={k} onClick={()=>select(k)} aria-pressed={filter===k}>
        {stages[k]} {records.filter(v=>v.stage===k).length}
      </button>)}
    </div>
    {list.map(({p,stage,note,related,holding,late,age})=><div key={planId(p)} className="wi-monitor-row">
      <div className="wi-row"><strong>{p.ticker} · {p.asOf}</strong><b>{stages[stage]}</b></div>
      <p>{age===null?'日期待核對':'經過 '+age+' / '+models[p.period].days+' 交易日'} · {note}</p>
      {late&&<p className="wp-warning">含進場期限之後的買入，與原計畫執行假設不同。</p>}
      {holding&&<p>剩餘 {holding.quantity.toLocaleString('en-US',{maximumFractionDigits:8})} 股 · 已實現 {money(holding.realized)} · 未實現 {money(holding.unrealized)}</p>}
      {!!related.length&&<details><summary>已關聯 {related.length} 筆成交</summary>
        {related.map(t=><p key={t.id}>{t.date}　{t.side==='buy'?'買入':'賣出'} {t.quantity} 股 × {price(t.price)}</p>)}
      </details>}
    </div>)}
    {!list.length&&<p>此狀態尚無紀錄。</p>}
    <small>未關聯不代表未成交。移除追蹤後，帳本仍保留原交易與計畫編號。</small>
  </section>;
}
