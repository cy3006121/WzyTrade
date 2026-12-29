'use client'

import { useEffect, useMemo, useState } from 'react'
import {
  Bell, BellRing, CheckCheck, ChevronDown, Globe2, Mail, MailOpen, Plus,
  SlidersHorizontal, TrendingDown, TrendingUp, X,
} from 'lucide-react'
import { analyzeStock } from '@/lib/desk-ux'
import { latestDate, tickers } from '@/lib/market'
import { bookKey, isTicker, newsKey, readBook } from '@/lib/public-book'
import { filterStories, loadSettings, type Settings } from '@/lib/public-book-news'
import { saveSnapshot, snapshot, useSnapshot } from '@/lib/public-book-store'
import { SectionHeading } from './interface'
import '@/app/public-book.css'

export function useNewsAlerts(active:boolean,watchedSymbols?:readonly string[]){
  const raw=useSnapshot(newsKey),journal=useSnapshot(bookKey)
  const prefs=useMemo(()=>loadSettings(raw),[raw])
  const holdings=useMemo(()=>readBook(journal).data.holdings.map(h=>h.t),[journal])
  const watches=watchedSymbols?[...new Set(watchedSymbols.filter(isTicker))]:undefined
  const data=filterStories(prefs,holdings,watches??[])
  const [flash,setFlash]=useState('')
  useEffect(()=>{
    if(!flash)return
    const timer=setTimeout(()=>setFlash(''),3800)
    return ()=>clearTimeout(timer)
  },[flash])
  useEffect(()=>{setFlash('')},[active])

  function commit(next:typeof prefs,msg=''){
    const stored=saveSnapshot(newsKey,next)
    setFlash(stored?msg:'此瀏覽器無法儲存，設定僅保留至重新整理前。')
  }
  function settings(patch:Partial<Settings>,message=''){
    const state=loadSettings(snapshot(newsKey))
    commit({...state,settings:{...state.settings,...patch}},message)
  }
  function add(symbol:string){
    const s=symbol.trim().toUpperCase()
    const symbols=loadSettings(snapshot(newsKey)).settings.symbols
    if(!isTicker(s)){setFlash('請選擇範例股票，例如 NOK 或 NVDA。');return false}
    if(symbols.includes(s)){setFlash('已在自訂提醒中');return false}
    if(symbols.length>=30){setFlash('自訂提醒最多 30 檔');return false}
    settings({symbols:[...symbols,s]},s+' 已加入模擬提醒。')
    return true
  }
  function mark(ids:string[],read:boolean){
    const state=loadSettings(snapshot(newsKey)), values=new Set(state.read)
    ids.forEach(id=>read?values.add(id):values.delete(id))
    commit({...state,read:[...values]},ids.length>1?'已將這份清單標為已讀。':'')
  }
  return {
    ...data,unread:data.mine.filter(e=>e.unread).length,add,settings,mark,flash,
    preferences:prefs.settings,holdings,watches,
  }
}
export type NewsModel=ReturnType<typeof useNewsAlerts>

export function AlertBell({model:m,active}:{model:NewsModel;active:boolean}){
  const n=m.unread
  return <>
    <a href="#alerts/sim" aria-current={active?'page':undefined} aria-label={'模擬重大消息提醒'+(n?'，'+n+' 則未讀':'')}
      title="模擬重大消息提醒" className="alerts-bell">
      {n?<BellRing size={16}/>:<Bell size={16}/>}
      <span>模擬</span>
      {n>0&&<b>{n>99?'99+':n}</b>}
    </a>
    {m.flash&&<div className="alert-toast" role="status">{m.flash}</div>}
  </>
}

export function StockAlert({model:m,symbol}:{model:NewsModel;symbol:string}){
  const picked=m.preferences.allStocks||(isTicker(symbol)&&m.selected.has(symbol))
  return <button type="button" className="alert-stock-button" aria-pressed={picked}
    aria-label={picked?'管理 '+symbol+' 消息提醒':'將 '+symbol+' 加入重大消息提醒'}
    title={picked?'管理消息提醒':'加入重大消息提醒'}
    onClick={()=>{if(picked)location.hash='alerts/sim';else m.add(symbol)}}>
    {picked?<BellRing size={17}/>:<Bell size={17}/>}{picked?'提醒中':'提醒'}
  </button>
}

function Filters({m}:{m:NewsModel}){
  const [input,setInput]=useState('')
  const settings=m.preferences
  const options=[
    ['holdings','我的持股',m.holdings.join('、')||'目前沒有持股紀錄'],
    ['watches','追蹤中的短期計畫',m.watches?.join('、')||'加入短期計畫後自動同步'],
    ['market','大盤消息','利率與市場情境'],
    ['allStocks','所有個股','涵蓋 '+tickers.length+' 檔範例股票'],
  ] as const
  return <section className="an-block">
    <div className="an-label"><SlidersHorizontal size={18}/>提醒設定</div>
    <div className="an-choice" role="group" aria-label="提醒方向">
      {([['both','利多和利空'],['positive','僅利多'],['negative','僅利空']] as const).map(([v,label])=>
        <button type="button" key={v} aria-pressed={settings.direction===v} onClick={()=>m.settings({direction:v})}>{label}</button>)}
    </div>
    {options.map(([k,title,info])=>k==='watches'&&!m.watches?null:
      <button key={k} type="button" className="an-scope" role="switch" aria-checked={settings[k]}
        aria-label={title} disabled={(k==='holdings'||k==='watches')&&settings.allStocks}
        onClick={()=>m.settings({[k]:!settings[k]})}>
        <span>{title}<small>{info}</small></span><i aria-hidden="true"/>
      </button>)}
    <form className="an-add" onSubmit={e=>{e.preventDefault();if(m.add(input))setInput('')}}>
      <label htmlFor="new-alert-symbol">自訂股票 <small>{settings.symbols.length} / 30</small></label>
      <div><input id="new-alert-symbol" autoComplete="off" autoCapitalize="characters" spellCheck="false" maxLength={12}
        list="alert-choices" placeholder="輸入代號，例如 NOK" value={input} onChange={e=>setInput(e.target.value.toUpperCase())}/>
        <datalist id="alert-choices">{tickers.slice().sort().map(t=><option key={t} value={t}/>)}</datalist>
        <button type="submit" disabled={!input.trim()}><Plus size={17}/>加入</button></div>
    </form>
    {!!settings.symbols.length&&<div className="an-chips">{settings.symbols.map(t=>
      <button key={t} aria-label={'移除自訂提醒 '+t}
        onClick={()=>m.settings({symbols:settings.symbols.filter(s=>s!==t)},t+' 已從自訂清單移除。')}>{t}<X size={14}/></button>)}</div>}
    <p>設定會保存在這個瀏覽器。若同一檔股票同時出現在持股與自訂清單，只提醒一次。</p>
  </section>
}

function StoryRow({story:e,m}:{story:NewsModel['events'][number];m:NewsModel}){
  const symbol=e.ticker
  const watched=symbol==='MARKET'||m.preferences.allStocks||m.selected.has(symbol)
  const Accent=e.side==='positive'?TrendingUp:TrendingDown
  return <article className={'an-story '+e.side}>
    <div className="an-tagline">
      <span className="an-direction"><Accent size={16}/>{e.side==='positive'?'利多情境':'利空情境'}</span>
      <strong>{symbol==='MARKET'?'美股大盤':symbol}</strong>
      {e.unread&&<span className="an-unread">未讀</span>}
      <time dateTime={e.day}>{e.day.replaceAll('-','/')}</time>
    </div>
    <h3>{e.title}</h3>
    <p>{e.prompt}</p>
    <div className="an-meta"><span>{symbol==='MARKET'?'SPY ':''}模擬漲跌 {e.move}</span>
      <div>{!watched&&<button onClick={()=>m.add(symbol)}><Bell size={15}/>加入提醒</button>}
        {symbol!=='MARKET'&&<button onClick={()=>analyzeStock(symbol)}>個股分析</button>}
        <button aria-label={(e.unread?'標為已讀':'標為未讀')+' '+symbol+' '+e.day}
          onClick={()=>m.mark([e.id],e.unread)}>{e.unread?<MailOpen size={15}/>:<Mail size={15}/>}
          {e.unread?'標為已讀':'標為未讀'}</button>
      </div>
    </div>
  </article>
}

export function NewsCenter({model:m}:{model:NewsModel}){
  const [list,setList]=useState<'mine'|'all'>('mine')
  const [settings,setSettings]=useState(false)
  const [limit,setLimit]=useState(12)
  const [onlyUnread,toggleUnread]=useState(false)
  const rows=list==='mine'?m.mine:m.events
  const unread=rows.filter(e=>e.unread)
  const visible=onlyUnread?unread:rows
  function switchFeed(section:'mine'|'all'){setList(section);setLimit(12)}
  return <section id="alerts" className="page-section an-page">
    <SectionHeading english="通知中心" title="重大消息" action={<div className="an-tools">
      <button className="secondary-button an-mobile-settings" onClick={()=>setSettings(!settings)} aria-expanded={settings} aria-controls="an-controls">
        <SlidersHorizontal size={16}/>{settings?'返回消息':'提醒設定'}</button>
    </div>}/>
    <p className="flow-intro">以下為虛構的利多與利空情境，供練習篩選提醒。所有消息只在站內顯示，不會傳送裝置通知。</p>
    <details className="an-status">
      <summary>
        <span><Bell size={17}/>模擬提醒</span>
        <span>範例截至 {latestDate} 美東</span>
        <span className="an-sources">情境如何產生 <ChevronDown size={16}/></span>
      </summary>
      <p>每檔股票與大盤代理指標 SPY 都從最近 20 個交易日的模擬行情中選出最大漲幅日與最大跌幅日，再配對一個假設情境。日期與報酬來自合成走勢，標題是虛構的練習題，沒有實際發布或因果關係。</p>
    </details>
    <div className="an-grid">
      <aside id="an-controls" className={'an-controls'+(settings?' viewing':'')}>
        <Filters m={m}/>
        <button className="an-return an-secondary" onClick={()=>{
          setSettings(false);switchFeed('mine');window.scrollTo({top:0,behavior:'instant'})
        }}>查看我的提醒</button>
      </aside>
      <div className="an-list">
        <div className="an-filter">
          <div role="group" aria-label="篩選消息">
            <button aria-pressed={list==='mine'} onClick={()=>switchFeed('mine')}><Bell size={16}/>我的提醒 <b>{m.mine.length}</b></button>
            <button aria-pressed={list==='all'} onClick={()=>switchFeed('all')}><Globe2 size={16}/>市場消息 <b>{m.events.length}</b></button>
          </div>
          <button className="an-read" aria-pressed={onlyUnread} onClick={()=>{toggleUnread(!onlyUnread);setLimit(12)}}><Mail size={15}/>只看未讀</button>
        </div>
        <div className="an-action">
          <p className="an-caption">{list==='all'?'全部情境':'符合設定'} · {unread.length} 則未讀</p>
          <button className="an-read" disabled={!unread.length} onClick={()=>m.mark(unread.map(e=>e.id),true)}><CheckCheck size={16}/>全部已讀</button>
        </div>
        {visible.slice(0,limit).map(e=><StoryRow key={e.id} m={m} story={e}/>)}
        {!visible.length&&<div className="an-empty">
          <Bell size={27}/><b>{rows.length?'這份清單已全部讀完':'暫無符合設定的消息'}</b>
          {rows.length?<button className="an-secondary" onClick={()=>toggleUnread(false)}>查看已讀消息</button>:<>
            <span>在提醒設定加入股票代號，或查看市場消息。</span>
            <button className="an-secondary" onClick={()=>switchFeed('all')}>查看市場消息</button>
          </>}
        </div>}
        {visible.length>limit&&<button className="an-secondary" onClick={()=>setLimit(n=>n+12)}>顯示更多消息</button>}
        <details className="an-how"><summary>哪些消息會出現在鈴鐺？</summary>
          <p>鈴鐺只計算「我的提醒」裡尚未讀取的消息。加入持股、追蹤短期計畫或新增自訂代號都會更新這份清單。切換到「市場消息」可看全部範例，改變提醒設定不會影響交易紀錄。</p>
        </details>
      </div>
    </div>
  </section>
}
