'use client'

import { useEffect, useMemo, useState, type FormEvent } from 'react'
import { ArrowDownToLine, ChevronDown, Plus, RotateCcw, Search } from 'lucide-react'
import { downloadCsv } from '@/lib/export-csv'
import { analyzeStock } from '@/lib/desk-ux'
import { currency, equities, latestDate, tickers } from '@/lib/market'
import { availableDates, bookKey, editBook, isTicker, maxTrades, readBook, type BookEdit, type Side, type Trade } from '@/lib/public-book'
import { saveSnapshot, snapshot, useSnapshot } from '@/lib/public-book-store'
import { Modal, SectionHeading } from './interface'
import '@/app/public-book.css'

const label={BUY:'買入',SELL:'賣出',SPLIT:'拆併股'}
const explain:Record<string,string>={
  BAD_SESSION:'請選擇範例期間的美股交易日，週末和休市日無法成交。',
  BAD_TICKER:'請從清單選擇有範例行情的股票。',
  INVALID_TRADE:'請核對單價、股數與費用，最多支援八位小數。',
  INSUFFICIENT_SHARES:'這筆變更會使當時或後續交易的持股不足。請核對日期、股數和交易順序。',
  TOO_SMALL:'換算後股數小於最小單位。請調整倍率。',
  LIMIT_QTY:'每檔持股最多為 100 萬股。',
  LIMIT:'此瀏覽器的範例記錄已達 '+maxTrades+' 筆。請先匯出，再撤銷舊交易或還原範例。',
  DUPLICATE_EVENT:'這筆交易已記錄。',
  MISSING_EVENT:'這筆紀錄已撤銷。',
}
function csv(data:Trade[]){
  const cells:unknown[][]=[['美東日期','股票','類型','股數或倍率','單價 USD','費用 USD','單筆已實現損益','累計已實現損益','備註'],
    ...data.slice().reverse().map(r=>[r.traded_on,r.ticker,label[r.side],r.qty,r.side==='SPLIT'?null:r.price,r.fee,r.net,r.balance,r.note])]
  downloadCsv('WzyTrade-Sample-Trades.csv',cells)
}
function Cash({v}:{v:number|null}){
  return <b className={!v?'':v>0?'v2-pos':'v2-neg'}>{v===null?'—':(v<0?'−':v>0?'+':'')+currency(Math.abs(v))}</b>
}
function entryId(){
  return globalThis.crypto?.randomUUID?.() || Date.now().toString(36)+'-'+Math.random().toString(36).slice(2)
}
export function Portfolio({initialTicker,consumeTicker}:{initialTicker?:string;consumeTicker?:()=>void}={}){
  const raw=useSnapshot(bookKey)
  const {data,invalid}=useMemo(()=>readBook(raw),[raw])
  const [msg,notice]=useState(''),[error,fail]=useState('')
  const [edit,open]=useState<Trade|'add'|'reset'|null>(null)
  const [ticker,prefill]=useState(''),[side,choose]=useState<Side>('BUY')
  const [nonce,id]=useState('')
  const [day,changeDay]=useState<string>(latestDate)
  function add(symbol='',type:Side='BUY'){
    id(entryId())
    fail('');prefill(symbol);choose(type);changeDay(latestDate);open('add')
  }
  useEffect(()=>{
    if(initialTicker&&!edit){
      add(initialTicker)
      consumeTicker?.()
    }
  },[initialTicker,consumeTicker,edit])
  const close=()=>open(null)
  function send(event:FormEvent<HTMLFormElement>){
    event.preventDefault()
    if(!edit)return
    const fields=Object.fromEntries(new FormData(event.currentTarget))
    let action:BookEdit
    if(edit==='reset')action={action:'reset'}
    else if(edit==='add'){
      if(!isTicker(ticker)){fail(explain.BAD_TICKER);return}
      action={action:'add',row:{
        ticker,side,traded_on:day,event_id:nonce,qty:Number(fields.qty),
        price:side==='SPLIT'?0:Number(fields.price),
        fee:side==='SPLIT'?0:Number(fields.fee),
        note:String(fields.note||'').trim(),
      }}
    } else action={action:'void',id:edit.event_id}
    try {
      const current=readBook(snapshot(bookKey))
      if(current.invalid&&action.action!=='reset') {fail('範例資料異常，請先還原範例。');return}
      const saved=saveSnapshot(bookKey,editBook(current.rows,action))
      const result=edit==='add'?'已記錄交易':edit==='reset'?'已還原範例交易':'已撤銷這筆紀錄'
      notice(result+(saved?'。':'。此瀏覽器無法儲存，變更僅保留至重新整理前。'))
      close()
    } catch(e){ fail(explain[(e as Error).message]||'請核對交易內容，再試一次。') }
  }
  const curve=data.history.slice().reverse().filter(t=>t.net!=null).map(t=>t.balance)
  const min=Math.min(0,...curve),max=Math.max(0,...curve)
  const held=data.holdings.find(p=>p.t===ticker)?.shares||0
  const quote=isTicker(ticker)?equities[ticker].price:undefined
  return <section id="portfolio" className="page-section">
    <SectionHeading title="我的持股" english="模擬交易"
      action={<button className="lab-btn lab-primary" disabled={invalid} onClick={()=>add()}><Plus size={17}/>記錄交易</button>}/>
    <p className="flow-intro">以範例行情練習買賣，觀察平均成本和損益如何改變。交易只保存在這個瀏覽器，請勿填寫真實帳戶資料。</p>
    <div className="lab-body lab-shell">
      {invalid&&<p className="lab-warn" role="alert">無法讀取儲存的交易，暫時顯示範例。請先還原範例再操作。</p>}
      {msg&&<p role="status">{msg}</p>}
      {!data.history.length?
      <div className="portfolio-empty">
        <h3>還沒有持股紀錄</h3>
        <p>先記下第一筆買入的股票、日期、股數和成交價。</p>
        <button className="lab-btn lab-primary" onClick={()=>add()}><Plus size={17}/>記錄第一筆買入</button>
      </div>:<>
      <div className="lab-strip">
        <div><span>已實現損益</span><Cash v={data.realized}/></div><div><span>未實現損益</span><Cash v={data.unrealized}/></div>
        <div><span>持股成本</span><b>{currency(data.basis)}</b></div><div><span>累計費用</span><b>{currency(data.fees)}</b></div>
      </div>
        {!!data.holdings.length&&<>
          <h3>目前持股 · {data.asOf} 模擬收盤</h3>
          <ul className="holdings-list">
            {data.holdings.map(p=><li key={p.t}>
              <div><strong>{p.t}</strong><span>{p.shares} 股</span></div>
              <div><span>平均成本</span><b>{currency(p.avg)}</b></div>
              <div><span>收盤價</span><b>{currency(p.price)}</b></div>
              <div><span>未實現損益</span><Cash v={p.pnl}/></div>
              <div className="holding-actions">
                <button className="lab-btn" onClick={()=>analyzeStock(p.t)} aria-label={'分析 '+p.t}><Search size={15}/>個股分析</button>
                <button className="lab-btn" disabled={invalid} onClick={()=>add(p.t,'BUY')} aria-label={'記錄買入 '+p.t}>記錄買入</button>
                <button className="lab-btn" disabled={invalid} onClick={()=>add(p.t,'SELL')} aria-label={'記錄賣出 '+p.t}>記錄賣出</button>
              </div>
            </li>)}
          </ul>
        </>}
        {curve.length>=2&&<div className="lab-curve"><div>每次賣出後累計已實現損益 <Cash v={data.realized}/></div>
          <svg role="img" aria-label="歷次賣出後的已實現損益曲線" viewBox="0 0 800 128" preserveAspectRatio="none">
            <polyline points={[0,...curve].map((v,i)=>(800*i/curve.length)+','+(8+110*(max-v)/(max-min||1))).join(' ')} stroke="#efb457" strokeWidth="2" fill="none" vectorEffect="non-scaling-stroke"/>
          </svg></div>}
        <div className="lab-controls"><h3>交易紀錄</h3>
          <button className="lab-btn" onClick={()=>csv(data.history)}><ArrowDownToLine size={16}/>匯出 CSV</button>
        </div>
        <div className="lab-table trade-history" tabIndex={0}><table><thead><tr><th>股票</th><th>日期</th><th>動作</th><th>股數／倍率</th><th>單價</th><th>費用</th><th>損益</th><th>備註</th><th>管理</th></tr></thead><tbody>
          {data.history.map(r=><tr key={r.event_id}><th><button className="trade-analyze" onClick={()=>analyzeStock(r.ticker)} aria-label={'分析 '+r.ticker}>{r.ticker}<Search size={13}/></button></th>
            <td data-label="交易日">{r.traded_on}</td><td data-label="類型">{label[r.side]}</td><td data-label={r.side==='SPLIT'?'倍率':'股數'}>{r.qty}</td>
            <td data-label="單價">{r.side==='SPLIT'?'—':currency(r.price)}</td><td data-label="費用">{currency(r.fee)}</td><td data-label="已實現損益"><Cash v={r.net}/></td><td data-label="備註" className="lab-memo">{r.note||'—'}</td>
            <td><button className="lab-link" disabled={invalid} onClick={()=>{fail('');open(r)}}>撤銷</button></td></tr>)}
        </tbody></table></div>
      </>}
      <div className="lab-pair">
        <p className="lab-note">同日交易依輸入順序計算。成本採移動平均，含交易費用，未計稅與股息。</p>
        <button className="lab-link" onClick={()=>{fail('');open('reset')}}><RotateCcw size={15}/>還原範例交易</button>
      </div>
    </div>
    {edit&&<Modal label="模擬交易" title={edit==='add'?'新增交易紀錄':edit==='reset'?'還原範例交易':'撤銷交易紀錄'} onClose={close}>
      <form className="lab-form public-book" onSubmit={send}>
        {edit==='add'?<>
          <p className="wide">可用範例行情試算，所有價格使用美元。記錄交易不會向券商下單。</p>
          <label>股票代號
            <span className="lab-select">
              <select name="ticker" value={ticker} onChange={e=>prefill(e.target.value)} required>
                <option disabled value="">選擇股票</option>
                {tickers.slice().sort().map(t=><option key={t} value={t}>{t} · {equities[t].name}</option>)}
              </select>
              <ChevronDown size={15}/>
            </span>
          </label>
          <label>美東交易日<input name="day" type="date" value={day} onChange={e=>changeDay(e.target.value)} min={availableDates[0]} max={latestDate} required/></label>
          <label>交易類型<span className="lab-select">
            <select value={side} onChange={e=>choose(e.target.value as Side)}>{Object.entries(label).map(([v,name])=><option key={v} value={v}>{name}</option>)}</select><ChevronDown size={15}/>
          </span></label>
          <label>{side==='SPLIT'?'新股數 ÷ 原股數':'股數'}<input type="number" step="0.00000001" min={side==='SPLIT'?0.001:0.00000001} max={side==='SPLIT'?1000:1_000_000} name="qty" required inputMode="decimal"/></label>
          {side==='SPLIT'?<p>若 1 股拆成 2 股，倍率填 2，持股總成本保持不變。範例行情不會同步調整。</p>:<>
            <label>成交單價（美元）<input key={ticker+'-'+day} type="number" step="0.00000001" min="0.00000001" max="10000000" required name="price" defaultValue={day===latestDate?quote:undefined} inputMode="decimal"/></label>
            <label>此筆總費用（美元）<input type="number" step="0.00000001" min="0" max="1000000" name="fee" defaultValue="0" required inputMode="decimal"/></label>
          </>}
          {ticker&&<p className="wide">{ticker} 目前持有 {held} 股{quote!==undefined?'，'+latestDate+' 模擬收盤價 '+currency(quote):''}。</p>}
          <label className="wide">備註<textarea name="note" rows={2} maxLength={500}/></label>
        </>:edit==='reset'?<p>這個瀏覽器的交易將還原為原始範例，手動新增的交易將移除。如需備份，請先取消並匯出 CSV。</p>:
          <p>將撤銷 {edit.traded_on} 的 {edit.ticker} {label[edit.side]}紀錄（{edit.qty}），並重新計算後續損益。</p>}
        {error&&<p role="alert" className="lab-warn">{error}</p>}
        <div className="lab-controls"><button type="button" className="lab-btn" onClick={close}>取消</button>
          <button type="submit" className="lab-btn lab-primary">{edit==='add'?'儲存紀錄':edit==='reset'?'確認還原':'確認撤銷'}</button></div>
      </form>
    </Modal>}
  </section>
}
