'use client';
import {lazy,Suspense,useEffect,useState} from 'react';
import {ArrowUpRight,CalendarCheck2,ChevronDown,ChevronRight,FlaskConical,Radio,RefreshCw} from 'lucide-react';
import {SectionHeading} from './interface';
import {MarketTrends} from './market-trends';
import {listings,type Listing} from './listings';
import {archived,parseDailyDocument,snapshotUrl,tvChart,tvFrame,type Daily} from '@/lib/public-feed';
import history from '@/lib/expanded-results.json';
import './public-market.css';
// Keep styles in the initial export for the single-file GitHub Pages build.
import '@/app/analysis-tools.css';
import '@/app/horizon-view.css';

const ForecastDesk=lazy(()=>import('./horizon-view'));

type Phase='loading'|'cached'|'verified'|'unavailable';
const key='wzy:official:daily:1';
let memory:{rows:Daily[];at:number}|null=null;
function previous(){
 try{
   const saved=JSON.parse(localStorage.getItem(key)||'null');
   const rows=parseDailyDocument(saved);
   return rows[0].day>=archived[0].day?rows:archived;
 }catch{return archived}
}
export function useOfficial(active:boolean){
 const [rows,store]=useState<Daily[]>(archived);
 const [phase,status]=useState<Phase>('loading');
 const [nonce,reload]=useState(0);
 useEffect(()=>{
   if(!active)return;
   let alive=true,busy=false;
   const controller=new AbortController();
   let best=previous();
   if(memory&&memory.rows[0].day>=best[0].day)best=memory.rows;
   store(best);
   async function refresh(){
     if(!alive||busy||document.hidden)return;
     if(location.protocol==='file:'){status('cached');return}
     if(memory&&Date.now()-memory.at<300000&&memory.rows[0].day>=best[0].day){store(memory.rows);status('verified');return}
     busy=true;status('loading');
     const req=new AbortController();
     const stop=()=>req.abort();
     controller.signal.addEventListener('abort',stop);
     const timer=setTimeout(stop,9000);
     try{
       const res=await fetch(snapshotUrl,{signal:req.signal,credentials:'omit',referrerPolicy:'no-referrer',redirect:'error',cache:'no-cache'});
       if(!res.ok)throw Error('unavailable');
       const raw=await res.text();
       if(raw.length>4096)throw Error('size');
       const next=parseDailyDocument(JSON.parse(raw));
       if(next[0].day<best[0].day)throw Error('older');
       if(!alive)return;
       best=next;memory={rows:next,at:Date.now()};store(next);status('verified');
       try{localStorage.setItem(key,JSON.stringify({schema:1,universe:617,sessions:next}))}catch{}
     }catch{if(alive)status('unavailable')}
     finally{clearTimeout(timer);controller.signal.removeEventListener('abort',stop);busy=false}
   }
   refresh();
   const timer=setInterval(refresh,30*60*1000);
   document.addEventListener('visibilitychange',refresh);
   return ()=>{alive=false;clearInterval(timer);controller.abort();document.removeEventListener('visibilitychange',refresh)}
 },[active,nonce]);
 return {rows,phase,retry:()=>{memory=null;reload(n=>n+1)}};
}
type Feed=ReturnType<typeof useOfficial>;
function Status({feed}:{feed:Feed}){
 const {rows,phase,retry}=feed;
 const date=rows[0].day;
 const old=Date.now()-Date.parse(date+'T21:00:00Z')>4*86400000;
 return <div className="wm-status" aria-live="polite">
   <CalendarCheck2 size={16}/><b>{date} 美東收盤</b>
   <span>{phase==='loading'?'核對中':phase==='unavailable'?'連線失敗，顯示已保存的統計':phase==='cached'?'離線快照':old?'資料已超過四天，請確認日期':'已核對正式版'}</span>
   {(phase==='unavailable'||(old&&phase==='verified'))&&<button className="wz-why" onClick={retry}><RefreshCw size={14}/>重試</button>}
 </div>
}
export function ProductionSummary({feed,compact=false}:{feed:Feed;compact?:boolean}){
 const [selected,select]=useState('');
 const d=feed.rows.find(d=>d.day===selected)||feed.rows[0];
 const nav=<div className="wm-days" role="group" aria-label="正式版盤後統計日期">{feed.rows.map((r,i)=>
   <button key={r.day} aria-pressed={r.day===d.day} onClick={()=>select(i===0?'':r.day)}>{r.day.slice(5).replace('-','/')}{!i?' 最新':''}</button>)}</div>;
 return <article className="panel wm-summary">
   <div className="as-top"><h3 className="as-title"><Radio size={19}/>正式版每日統計</h3><Status feed={feed}/></div>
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
 // Mounted only after the visitor explicitly opens a chart. Never put a
 // local file path, query string or hash in the third-party frame URL.
 const host=location.protocol==='file:'?'':location.origin+location.pathname;
 return <div className="wm-widget">
   <iframe key={widget+String(settings.symbol||'market')} loading="lazy" title={title} referrerPolicy={host?'origin':'no-referrer'} allowFullScreen
      src={tvFrame(widget,settings,host)} sandbox="allow-scripts allow-same-origin allow-popups allow-popups-to-escape-sandbox allow-forms"/>
   <div className="wm-credit"><a href={link} target="_blank" rel="noreferrer">{title} · TradingView <ArrowUpRight size={14}/></a><span>資料可能延遲</span></div>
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
   <SectionHeading main english="美股盤後" title="市場概況" action={<a className="secondary-button" href="#validation/expanded"><FlaskConical size={16}/>歷史回測</a>}/>
   <ProductionSummary feed={feed}/>
   <article className="panel wm-box">
     <div className="as-top"><h3 className="as-title">美股與產業走勢</h3><a className="wz-why" href="#overview/sim">查看模擬覆盤</a></div>
     <MarketTrends/>
     <ETFCharts/>
   </article>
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
   {open && location.protocol!=='file:' &&
     <Widget widget="advanced-chart" settings={{symbol,autosize:true,interval:'D',timezone:'America/New_York',theme:'dark',style:'1',allow_symbol_change:false,hide_side_toolbar:true,withdateranges:true,save_image:false,support_host:tv}} title={ticker+' 日 K 線'} link={link}/>}
 </details>;
}
export function PublicAnalysis({feed}:{feed:Feed}){
 const [stock,set]=useState<Listing|null>(null);
 useEffect(()=>{
   let last:string|null=null;
   try{last=localStorage.getItem('wzy:last-quote')}catch{}
   set(listings.find(s=>s.ticker===last)||initial);
 },[]);
 function choose(s:Listing){
   set(s);
   try{localStorage.setItem('wzy:last-quote',s.ticker)}catch{}
 }
 if(!stock)return <p role="status">正在讀取個股分析…</p>;
 const {ticker}=stock;
 const h=coverage[ticker];
 return <section className="wm-live">
   <SectionHeading main english="WzyTrade 自主模型" title="個股分析" action={<a href="#analysis/sim" className="secondary-button"><FlaskConical size={15}/>模擬試算</a>}/>
   <Suspense fallback={<p role="status">正在讀取歷史模型結果…</p>}>
     <ForecastDesk stock={stock} onChoose={choose}/>
   </Suspense>
   <DailyChart key={ticker} stock={stock}/>
   <article className="panel wm-summary">
     <div className="as-top"><h3 className="as-title">盤後統計與原短線投組研究</h3><Status feed={feed}/></div>
     <div className="wm-foot"><p>正式版最近一期取得 {feed.rows[0].covered} 檔行情，{feed.rows[0].passed} 檔通過初篩。<br/>
       {ticker} 在截至 {history.end} 的短線投組研究中有 {h[1]} 筆日線，{h[3]} 個評分日。此研究與三期個股預測分開驗證。</p>
       <a href="#validation/expanded">查看投組回測 <ChevronRight size={15}/></a></div>
   </article>
 </section>
}
