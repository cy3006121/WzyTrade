'use client';

import {useEffect,useMemo,useState} from 'react';
import {Star} from 'lucide-react';
import {
  due,latestFor,markRead,planId,price,rankedPlans,sameSelection,setReminder,togglePin,togglePlan,
  type Reminder,type SavedPlan,
} from '@/lib/analysis-tools';
import {publishedHorizons,type horizons,type Period} from '@/lib/horizon-data';
import type {Official} from './use-official';
import {Levels,ReadStatus,TrackedLevels,migrateTools,rules,terms,toolsTemporary,update,useTools} from './analysis-tools';
import {SectionHeading} from './interface';
import {Directory,listings,searchListings} from './listings';
import {PlanMonitor} from './plan-monitor';
import {BackgroundAlerts} from './background-alerts';
import {PersonalPortfolio} from './personal-portfolio';

type Models=typeof horizons;
const title={signals:'波段計畫',tracking:'計畫追蹤',portfolio:'我的持股',favorites:'我的收藏',alerts:'通知中心',demo:'模擬研究'};
const periods=Object.keys(terms) as Period[];
const symbols=new Map(listings.map(item=>[item.ticker,item]));
const detail=(ticker:string,term:Period='short')=>'#analysis/'+ticker+'/'+term;

function Prediction({value}:{value:number|null}) {
  return <b className={value===null||!value?'':value>0?'wp-positive':'wp-negative'}>
    {value===null?'無預測':(value>0?'+':'')+value.toFixed(2)}
  </b>;
}
function Pin({ticker}:{ticker:string}){
  const saved=useTools().pinned.includes(ticker);
  return <button type="button" className="wp-button" aria-pressed={saved} aria-label={(saved?'取消收藏 ':'收藏 ')+ticker}
    onClick={()=>update(s=>togglePin(s,ticker))}><Star size={16} fill={saved?'currentColor':'none'}/>{saved?'已收藏':'收藏'}</button>;
}

function Periods({models,period,track}:{models:Models;period:Period;track:boolean}){
  const {plans}=useTools();
  return <nav className="wp-periods" aria-label="計畫期間">
    {periods.map(key=><a key={key} aria-current={period===key?'page':undefined}
      href={(track?'#tracking/':'#signals/')+key}>
      <strong>{terms[key]}</strong>
      <span>{models[key].days} 日{track?' · '+plans.filter(p=>p.period===key).length+' 筆':''}</span>
    </a>)}
  </nav>;
}

function PlanActions({plan,tracking=false}:{plan:SavedPlan;tracking?:boolean}){
  const saved=useTools().plans.some(p=>planId(p)===planId(plan));
  return <div className="wp-actions">
    <a className="wp-button" href={detail(plan.ticker,plan.period)}>個股分析</a>
    <Pin ticker={plan.ticker}/>
    <button type="button" className={'wp-button'+(saved?'':' primary')} aria-pressed={saved}
      onClick={()=>update(s=>togglePlan(s,plan))}>{tracking?'移除追蹤':saved?'已追蹤':'加入追蹤'}</button>
  </div>;
}

function Signals({models,period}:{models:Models;period:Period}){
  const {pinned}=useTools();
  const [filter,setFilter]=useState('top');
  const [query,setQuery]=useState('');
  const [take,show]=useState(10);
  const ranked=useMemo(()=>rankedPlans(models,period),[models,period]);
  const matches=new Set(searchListings(query).map(s=>s.ticker));
  const rows=ranked.filter(({rank,row,ticker})=>matches.has(ticker)&&
    (filter==='all'||(filter==='top'?(row.swing?row.swing.selected:rank<=10&&row.prediction>0):pinned.includes(ticker))));
  const series=models[period];
  const swing=ranked.some(x=>x.row.swing);
  return <>
    <Periods models={models} period={period} track={false}/>
    <p>{swing?'S4 · 依預測波段淨報酬排序。通過流動性、風險、校準與產業限制才納入候選。':'P1 · 依預測超額報酬排序，負值代表預期落後 SPY。'}價位依歷史波幅推算，僅供觀察。</p>
    <div className="wp-controls">
      <select aria-label="候選範圍" value={filter} onChange={e=>{setFilter(e.target.value);show(10)}}>
        <option value="top">{swing?'本期入選':'正值前十名'}</option><option value="all">所有可用計畫</option><option value="pins">只看收藏</option>
      </select>
      <input aria-label="篩選計畫" type="search" value={query} maxLength={72} placeholder="代號或公司名稱"
        onChange={e=>{setQuery(e.target.value);show(10);if(filter==='top')setFilter('all')}}/>
      <span role="status">{listings.length} 檔中有 {ranked.length} 檔可建立計畫 · 符合 {rows.length} 檔</span>
    </div>
    <div className="wp-grid">{rows.slice(0,take).map(({ticker,plan,row,rank})=>
      <article className="wp-card" key={planId(plan)}>
        <div className="wp-row">
          <div><small>第 {rank} 名　{symbols.get(ticker)?.sector}</small>
            <h2><a className="wp-symbol" href={detail(ticker,period)}>{ticker} ↗</a></h2></div>
          <div className="wp-score"><Prediction value={row.prediction}/><small>{row.swing?'波段淨報酬 %':'百分點'}</small></div>
        </div>
        <p>{symbols.get(ticker)?.name} · 參考價 {price(plan.close)}</p>
        <Levels plan={plan}/>
        {row.swing&&<small>{row.swing.selected?'本期入選':'未納入本期組合'} · 歷史誤差參考 {row.swing.band.toFixed(2)}%</small>}
        <p>年化波動 {row.volatility.toFixed(2)}%　最大回撤幅度 {row.drawdown.toFixed(2)}%</p>
        {row.volatility*Math.sqrt(series.days/252)>=25&&<small className="wp-warning">本期估計波幅達 25% 上限，實際風險可能更高。</small>}
        <PlanActions plan={plan}/>
      </article>
    )}</div>
    {!rows.length&&<p className="wp-empty">沒有符合條件的計畫。可切換篩選範圍，或到<a href="#analysis">個股分析</a>檢查資料狀態。</p>}
    {rows.length>take&&<button type="button" className="wp-button" onClick={()=>show(n=>n+10)}>顯示更多 · 尚有 {rows.length-take} 檔</button>}
    <p><a href="#performance">查看波段規則與歷史回測 →</a></p>
  </>;
}

function Tracking({models,period}:{models:Models;period:Period}){
  const saved=useTools().plans.filter(p=>p.period===period);
  return <>
    <Periods models={models} period={period} track/>
    <p>從建立日收盤起觀察 {models[period].days} 個交易日。逐筆比對最新模型參考價，未推定盤中觸價或成交。實際成交另記於<a href="#portfolio">我的持股</a>。</p>
    <PlanMonitor models={models} plans={saved}/>
    <div className="wp-grid">{saved.map(plan=>
      <article className="wp-card" key={planId(plan)}>
        <div className="wp-row"><a className="wp-symbol" href={detail(plan.ticker,period)}>{plan.ticker} ↗</a>
          <small>{plan.asOf} · 原參考價 {price(plan.close)}</small></div>
        <TrackedLevels plan={plan} models={models}/>
        <PlanActions plan={plan} tracking/>
      </article>)}</div>
    {!saved.length&&<p className="wp-empty">還沒有{terms[period]}計畫。可從<a href={'#signals/'+period}>波段計畫</a>或個股分析加入追蹤。</p>}
  </>;
}

function Favorites({models}:{models:Models}){
  const {pinned,reminders,plans}=useTools();
  const [stock,choose]=useState(symbols.get(pinned[0])??listings[0]);
  return <>
    <p>搜尋後選擇股票，再按收藏。點選期間可直接查看該期模型與風險。以下為相對 SPY 的預測超額報酬，單位為百分點。</p>
    <Directory selected={stock} onChoose={choose}/>
    <div className="wp-row wp-line"><strong>{stock.ticker} · {stock.name}</strong><Pin ticker={stock.ticker}/></div>
    <h2>收藏清單 · {pinned.length} 檔</h2>
    {!pinned.length&&<p className="wp-empty">尚未收藏股票。你也可以在個股分析或波段計畫中收藏。</p>}
    <div className="wp-grid">{pinned.map(ticker=>
      <article className="wp-card" key={ticker}>
        <div className="wp-row"><a className="wp-symbol" href={detail(ticker)}>{ticker} ↗</a><Pin ticker={ticker}/></div>
        <p>{symbols.get(ticker)?.name}</p>
        <div className="wp-periods">{periods.map(period=>
          <a key={period} href={detail(ticker,period)}><span>{terms[period]} · {models[period].days} 日</span>
            <Prediction value={latestFor(models,{ticker,period})?.prediction??null}/></a>)}</div>
        <div className="wp-actions">
          <a href="#alerts">提醒 {reminders.filter(r=>r.ticker===ticker).length} 則</a>
          <a href={'#tracking/'+(plans.find(p=>p.ticker===ticker)?.period??'short')}>追蹤 {plans.filter(p=>p.ticker===ticker).length} 筆</a>
        </div>
      </article>)}</div>
  </>;
}

function Alerts({models,feed}:{models:Models;feed:Official}){
  const {reminders,pinned}=useTools();
  const [stock,choose]=useState(symbols.get(pinned[0])??listings[0]);
  const [period,select]=useState<Period>('short');
  const choice={ticker:stock.ticker,period};
  const current=latestFor(models,choice);
  const exists=reminders.find(r=>sameSelection(r,choice));
  const pending=reminders.filter(r=>due(models,r));
  function set(condition:Reminder['condition']){
    update(s=>setReminder(s,choice,{...choice,condition,after:models[period].asOf}));
  }
  const days=models.short.historyDays;
  return <>
    <p>網頁開啟時核對盤後推論。提醒預設在本機顯示，可另選背景通知。切換同一檔、同一期的條件會重設提醒。</p>
    <BackgroundAlerts models={models} reminders={reminders}/>
    {days?.length?<p>可補查最近 {days.length} 份發布，最早至 {days.at(-1)}。缺漏或更早的日期可能漏報。</p>:
      <p>目前僅能檢查已載入的預測，無法保證補齊離線期間的全部變化。</p>}
    {models.short.historyIncomplete&&<p className="wp-warning">部分歷史發布缺漏，僅依可用資料比對。</p>}
    {(['market','close'] as const).map(key=>{
      const check=feed.health.data?.[key];
      return check&&check.status!=='ok'?<p className="wp-warning" key={key}>
        {check.asOf} {key==='market'?'市場行情':'盤後模型'}更新{check.status==='failed'?'失敗':'不完整'}。<a href="#overview">查看市場概況</a></p>:null;
    })}
    <div className="wp-row">
      <h2>未讀 {pending.length} 則 · 全部 {reminders.length} 則</h2>
      {!!pending.length&&<button className="wp-button" onClick={()=>update(s=>pending.reduce((n,r)=>markRead(n,models,r),s))}>全部標為已讀</button>}
    </div>
    {[...pending,...reminders.filter(r=>!due(models,r))].map(item=>
      <article key={item.ticker+item.period} className="wp-line wp-row">
        <div><a href={detail(item.ticker,item.period)}>{item.ticker} · {terms[item.period]} ↗</a>
          <p>{rules[item.condition]} · {item.after?item.after+' 後':'等待新預測'}</p></div>
        <div className="wp-actions"><ReadStatus item={item} horizons={models}/>
          <button type="button" onClick={()=>update(s=>setReminder(s,item,null))}>取消提醒</button></div>
      </article>)}
    <div className="wp-card">
      <h2>設定提醒 · {stock.ticker}</h2>
      <Directory selected={stock} onChoose={choose}/>
      <div className="wp-actions">
        <select aria-label="提醒期間" value={period} onChange={e=>select(e.target.value as Period)}>
          {periods.map(t=><option key={t} value={t}>{terms[t]} · {models[t].days} 日</option>)}
        </select>
        {(['update','positive','negative'] as const).filter(c=>c==='update'||
          (current&&(c==='positive'?current.prediction<=0:current.prediction>=0))).map(c=>
          <button key={c} type="button" aria-pressed={exists?.condition===c} disabled={exists?.condition===c}
            onClick={()=>set(c)}>{rules[c]}</button>)}
      </div>
      <p role="status">{stock.ticker} · {terms[period]} · {exists?'已設定「'+rules[exists.condition]+'」':'尚未設定'}</p>
    </div>
  </>;
}

function Demo(){
  return <>
    <p>以下工具使用獨立的模擬情境或歷史研究，資料日期依各頁標示。模擬持股、追蹤紀錄與通知和正式版分開儲存。</p>
    <div className="wp-grid">{[
      ['overview/sim','模擬市場覆盤'],['analysis/sim','模擬個股分析'],['signals/sim','模擬波段計畫'],
      ['tracking/sim','模擬計畫追蹤'],['portfolio/sim','模擬持股帳本'],['alerts/sim','模擬消息提醒'],
      ['lab','64 檔選股工具'],['lab/screen','617 檔匯入初篩'],['research','模擬投組研究'],
      ['validation','64 檔基準驗證'],['validation/expanded','617 檔歷史驗證'],
    ].map(([path,label])=><a className="wp-line wp-row" key={path} href={'#'+path}>{label}<span>→</span></a>)}</div>
  </>;
}

export default function PersonalDesk({active,period,feed}:{active:keyof typeof title;period:Period;feed:Official}){
  const models=useMemo(()=>publishedHorizons(feed.model.data),[feed.model.data]);
  useEffect(()=>{if(active!=='demo')migrateTools()},[active]);
  const go=active==='signals'?['tracking/'+period,'計畫追蹤']:active==='tracking'?['signals/'+period,'波段計畫']:
    active==='demo'?['overview','返回正式版']:['analysis','個股分析'];
  return <section className="page-section wp-desk" id={active}>
    <SectionHeading main title={title[active]} english={active==='demo'?'範例與歷史研究':'WzyTrade 自主模型'}
      action={<a className="secondary-button" href={'#'+go[0]}>{go[1]} →</a>}/>
    {active!=='demo'&&<div className="wp-status">
      <span>{models.short.asOf} 美東收盤 · {models.short.sessions?'盤後發布':'封存快照'}</span>
      {feed.model.phase==='loading'?'核對中':feed.model.phase==='unavailable'?
        <button onClick={feed.model.retry}>連線失敗 · 重新整理</button>:'模型每日收盤後更新'}
    </div>}
    {active==='demo'&&<Demo/>}
    {active==='signals'&&<Signals key={period} models={models} period={period}/>}
    {active==='tracking'&&<Tracking models={models} period={period}/>}
    {active==='favorites'&&<Favorites models={models}/>}
    {active==='alerts'&&<Alerts models={models} feed={feed}/>}
    {active==='portfolio'&&<PersonalPortfolio models={models}/>}
    {active!=='demo'&&active!=='portfolio'&&<p className={toolsTemporary()?'wp-warning':''}>
      {toolsTemporary()?'無法存取本機儲存空間，重新載入將清除本次變更。':'收藏、提醒與追蹤預設保存在此瀏覽器。已設定的雲端訂閱請另外取消。'}
    </p>}
  </section>;
}
