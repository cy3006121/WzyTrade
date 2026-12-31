'use client';
import {PriceInsights} from './price-insights';
import {lazy,Suspense,useEffect,useState} from 'react';
import {ArrowUpRight,CalendarCheck2,ChevronDown,ChevronRight,FlaskConical,Radio,RefreshCw} from 'lucide-react';
import {SectionHeading} from './interface';
import {MarketTrends} from './market-trends';
import {listings,type Listing} from './listings';
import {tvChart,tvFrame} from '@/lib/public-feed';
import {marketDay,marketTime,marketStatus} from '@/lib/live-feed';
import {clock,displayTaipei} from '@/lib/session-clock';
import {currentTicker,tickerChange} from '@/lib/issuer';
import {MarketQuality,MarketMap} from './market-quality';
import type {Official as Feed} from './use-official';
export {useOfficial} from './use-official';
import history from '@/lib/expanded-results.json';
import './public-market.css';
import './performance.css';
// Keep styles in the initial export for the single-file GitHub Pages build.
import '@/app/analysis-tools.css';
import '@/app/horizon-view.css';

const ForecastDesk=lazy(()=>import('./horizon-view'));

function Status({feed,selected}:{feed:Feed;selected?:string}){
 const {rows,phase,retry}=feed;
 const date=rows[0].day;
 const now=clock();
 const old=date<now.expected;
 return <div className="wm-status" aria-live="polite">
   <CalendarCheck2 size={16}/><b>{selected??date} 美東收盤</b>
   {selected&&date!==selected&&<span>最新發布 {date}</span>}
   <span>{phase==='loading'?'核對中':phase==='unavailable'?'連線失敗，顯示已保存的統計':old?'盤後統計尚待更新':'已核對正式版'}</span>
   {(phase==='unavailable'||(old&&phase==='verified'))&&<button className="wz-why" onClick={retry}><RefreshCw size={14}/>重試</button>}
 </div>
}
export function ProductionSummary({feed,compact=false}:{feed:Feed;compact?:boolean}){
 const [selected,select]=useState('');
 const d=feed.rows.find(d=>d.day===selected)||feed.rows[0];
 const nav=<div className="wm-days" role="group" aria-label="正式版盤後統計日期">{feed.rows.map((r,i)=>
   <button key={r.day} aria-pressed={r.day===d.day} onClick={()=>select(i===0?'':r.day)}>{r.day.slice(5).replace('-','/')}</button>)}</div>;
 return <article className="panel wm-summary">
   <div className="as-top"><h3 className="as-title"><Radio size={19}/>正式版每日統計</h3><Status feed={feed} selected={d.day}/></div>
   {!compact&&nav}
   <div className="wm-grid" aria-live="polite">{[
     ['取得行情',d.covered+' / 617'],['通過初篩',d.passed+' 檔'],['新增計畫',d.plans+' 筆'],['模型進場',d.entries+' 筆'],['模型結案',d.closed+' 筆']
   ].map(([label,value])=><div key={label}><span>{label}</span><strong>{value}</strong></div>)}</div>
   <div className="wm-foot"><p>{d.day} · 617 檔初篩與短線模型分開統計。結案不含未進場作廢。{compact?'下方為獨立的模擬情境。':''}</p>
     {!compact&&<a href="#analysis">查詢 617 檔個股 <ChevronRight size={15}/></a>}</div>
 </article>
}
const tv='https://tw.tradingview.com';
const common={colorTheme:'dark',isTransparent:false};
const market={...common,dateRange:'1M',showChart:true,showSymbolLogo:true,showFloatingTooltip:true,showChartTooltip:true,
 tabs:[{title:'美股大盤 ETF',symbols:[['AMEX:SPY','標普 500'],['NASDAQ:QQQ','那斯達克 100'],['AMEX:DIA','道瓊工業'],['AMEX:IWM','羅素 2000'],['NASDAQ:SOXX','半導體']].map(([s,d])=>({s,d}))},
 {title:'11 大產業 ETF',symbols:[['XLK','資訊科技'],['XLC','通訊服務'],['XLY','非必需消費'],['XLP','必需消費'],['XLE','能源'],['XLF','金融'],['XLV','醫療保健'],['XLI','工業'],['XLB','原物料'],['XLRE','房地產'],['XLU','公用事業']].map(([s,d])=>({s:'AMEX:'+s,d}))}]};
function Widget({widget,settings,title,link}:{widget:Parameters<typeof tvFrame>[0];settings:Record<string,unknown>;title:string;link:string}){
 // Never include the local file path, query, fragment or any personal data.
 const [host,setHost]=useState<string|null>(null);
 useEffect(()=>{
   const connect=()=>setHost(navigator.onLine?(location.protocol==='file:'?'':location.origin+location.pathname):null);
   connect();
   window.addEventListener('online',connect);
   window.addEventListener('offline',connect);
   return ()=>{window.removeEventListener('online',connect);window.removeEventListener('offline',connect)};
 },[]);
 return <div className={'wm-widget wm-'+widget}>
   {host!==null&&<iframe key={widget+String(settings.symbol||'market')} loading="lazy" title={title} referrerPolicy={host?'origin':'no-referrer'} allowFullScreen
      src={tvFrame(widget,settings,host)} sandbox="allow-scripts allow-same-origin allow-popups allow-popups-to-escape-sandbox allow-forms"/>
   }
   <div className="wm-credit"><a href={link} target="_blank" rel="noreferrer">{title} · TradingView <ArrowUpRight size={14}/></a><span>{host===null?'外部報價需連線':'外部報價可能延遲'}</span></div>
 </div>
}
const tapeSettings={...common,showSymbolLogo:true,displayMode:'compact',
 symbols:market.tabs.flatMap(tab=>tab.symbols.map(({s,d})=>({proName:s,title:d})))};

function Breadth({tape}:{tape:Feed['tape']}){
 const {data,phase,retry}=tape;
 if(!data) return <div className="wm-status" role="status">{phase==='loading'?'正在核對 617 檔漲跌…':'暫無盤中統計，請參考下方盤後資料。'}
   {phase==='unavailable'&&<button className="wz-why" onClick={retry}><RefreshCw size={14}/>重試</button>}</div>;
 const {count,up,down,flat,changePct,at}=data.groups.all;
 const {state,outdated,unchanged,oldTrades,awaiting}=marketStatus(data);
 const warning=phase==='unavailable'?'連線失敗，保留已載入統計':
   outdated?'行情發布延遲':unchanged?'連續多輪行情未變':'';
 const oldest=at&&marketTime(at);
 return <div className="wm-breadth">
   <div className="wm-status">
     <Radio size={16}/><b>美東{state} · 行情日 {data.asOf}</b>{awaiting&&<span>等候開盤首批報價</span>}
     <span>{count} / 617 檔 · 等權漲跌 {changePct!==null?(changePct>0?'+':'')+changePct.toFixed(2)+'%':'—'}</span>
     {warning&&<><span>{warning}</span>
       <button className="wz-why" onClick={retry}><RefreshCw size={14}/>重試</button></>}
   </div>
   {oldTrades&&!awaiting&&<small role="status">部分個股最近成交已超過 15 分鐘，請留意成交時間。</small>}
   <div className="wm-balance">
     <span>上漲 {up}</span><span>持平 {flat}</span><span>下跌 {down}</span>
     <div aria-hidden><i style={{flex:up}}/><i style={{flex:flat}}/><i style={{flex:down}}/></div>
   </div>
   <small>{data.source} · 相對前收 · 最早一筆 {oldest} ET · 彙整於 {marketDay(Date.parse(data.updatedAt))} {marketTime(data.updatedAt)} ET（台灣 {displayTaipei(Date.parse(data.updatedAt))}），報價可能延遲</small>
 </div>
}
function ETFCharts(){
 const [open,setOpen]=useState(false);
 return <details className="wm-etfs" onToggle={e=>setOpen(e.currentTarget.open)}>
   <summary>TradingView 大盤與產業 ETF 行情圖 <ChevronDown size={16}/></summary>
   <p>外部圖表需要網路，報價可能延遲。若圖表沒有載入，可選擇代號另開圖表。</p>
   {market.tabs.map(tab=><div key={tab.title} className="wm-etf-links" role="group" aria-label={tab.title}>
     {tab.symbols.map(({s,d})=><a key={s} href={tvChart(s)} target="_blank" rel="noreferrer">
       <b>{s.split(':')[1]}</b> {d}<ArrowUpRight size={13}/>
     </a>)}
   </div>)}
   {open&&<Widget widget="market-overview" settings={market} title="美股市場" link={tvChart('AMEX:SPY')}/>}
 </details>
}
export function OfficialOverview({feed}:{feed:Feed}){
 return <section className="wm-live">
   <SectionHeading main english="美股市場" title="市場概況" action={<a className="secondary-button" href="#validation/expanded"><FlaskConical size={16}/>歷史回測</a>}/>
   <article className="panel wm-summary" aria-label="大盤 ETF 與股票池行情">
     <Widget widget="ticker-tape" settings={tapeSettings} title="大盤與產業 ETF" link={tvChart('AMEX:SPY')}/>
     <Breadth tape={feed.tape}/>
     <MarketQuality feed={feed}/>
   </article>
   <MarketMap feed={feed}/>
   <article className="panel wm-box">
     <div className="as-top"><h3 className="as-title">美股與產業走勢</h3><a className="wz-why" href="#overview/sim">查看模擬覆盤</a></div>
     <MarketTrends model={feed.model} lean={feed.trend} market={feed.tape.data}/>
     <ETFCharts/>
   </article>
   <ProductionSummary feed={feed}/>
 </section>
}
const initial=listings.find(s=>s.ticker==='NOK')||listings[0];
const coverage:Record<string,(string|number|null)[]>=history.coverage;
function DailyChart({stock}:{stock:Listing}) {
 const [open,setOpen]=useState(false);
 const {ticker,exchange}=stock, symbol=exchange+':'+ticker;
 const link=tvChart(symbol);
 return <details className="panel wm-box wm-chart" onToggle={e=>setOpen(e.currentTarget.open)}>
   <summary>
     <span><strong>{ticker}</strong> 日 K 線</span>
     <span>{exchange} · TradingView <ChevronDown size={17}/></span>
   </summary>
   <p>行情時間依圖表來源而定。外部報價不參與推論、提醒或結算。
     <a href={link} target="_blank" rel="noreferrer">開啟外部圖表 <ArrowUpRight size={14}/></a>
   </p>
   {open &&
     <Widget widget="advanced-chart" settings={{symbol,autosize:true,interval:'D',timezone:'America/New_York',theme:'dark',style:'1',allow_symbol_change:false,hide_side_toolbar:true,withdateranges:true,save_image:false,support_host:tv}} title={ticker+' 日 K 線'} link={link}/>}
 </details>;
}
export function PublicAnalysis({feed}:{feed:Feed}){
 const [stock,set]=useState<Listing|null>(null);
 useEffect(()=>{
   function sync(){
   let last:string|null=null;
   try{last=localStorage.getItem('wzy:last-quote')}catch{}
   const requested=currentTicker(location.hash.split('/')[1]??'');
   set(listings.find(s=>s.ticker===requested)||listings.find(s=>s.ticker===currentTicker(last??''))||initial);
   }
   sync();
   window.addEventListener('hashchange',sync);
   return ()=>window.removeEventListener('hashchange',sync);
 },[]);
 function choose(s:Listing){
   set(s);
   try{localStorage.setItem('wzy:last-quote',s.ticker)}catch{}
 }
 if(!stock)return <p role="status">正在讀取個股分析…</p>;
 const {ticker}=stock;
 const changed=tickerChange(ticker);
 const h=coverage[ticker];
 return <section className="wm-live">
   <SectionHeading main english="WzyTrade 自主模型" title="個股分析" action={<a href="#analysis/sim" className="secondary-button"><FlaskConical size={15}/>模擬試算</a>}/>
   {changed&&<p className="hv-note">{ticker} 原代號 {changed.former}，自 {changed.effective} 起使用新代號。H1 觀察窗從該日起算，舊代號行情不併入。 <a className="wz-why" href={changed.source} target="_blank" rel="noreferrer">公司公告 ↗</a></p>}
   <Suspense fallback={<p role="status">正在讀取歷史模型結果…</p>}>
     <ForecastDesk stock={stock} onChoose={choose} publication={feed.model}
       quote={<Widget key={ticker} widget="single-quote" settings={{...common,symbol:stock.exchange+':'+ticker}}
         title={ticker+' 行情'} link={tvChart(stock.exchange+':'+ticker)}/>}/>
   </Suspense>
   <PriceInsights ticker={ticker} model={feed.model.data?{asOf:feed.model.data.asOf,revision:feed.model.data.revision,input:feed.model.data.version?.inputSha256}:undefined}/>
   <DailyChart key={ticker} stock={stock}/>
   <article className="panel wm-summary">
     <div className="as-top"><h3 className="as-title">盤後統計與原短線投組研究</h3><Status feed={feed}/></div>
     <div className="wm-foot"><p>正式版最近一期取得 {feed.rows[0].covered} 檔行情，{feed.rows[0].passed} 檔通過初篩。<br/>
       {ticker} 在截至 {history.end} 的短線投組研究中有 {h[1]} 筆日線，{h[3]} 個評分日。此研究與三期個股預測分開驗證。</p>
       <a href="#validation/expanded">查看投組回測 <ChevronRight size={15}/></a></div>
   </article>
 </section>
}
