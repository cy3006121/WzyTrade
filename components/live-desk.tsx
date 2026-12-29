'use client';
import { lazy, Suspense, useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';
import {
  Activity,
  BookmarkPlus,
  ArrowDownToLine,
  ArrowRight,
  BookOpenText,
  CalendarDays,
  Check,
  CircleHelp,
  ClipboardPenLine,
  Clock3,
  Database,
  Search,
  ChartCandlestick,
  Layers3,
  Radio,
  RefreshCw,
  ShieldCheck,
  Target,
} from 'lucide-react';
import { Brand, Modal, SectionHeading } from './interface';
import {OfficialOverview,PublicAnalysis,useOfficial} from './public-market';
import {useTools} from './analysis-tools';
import {OfficialBell} from './official-bell';
import './personal.css';
import {WideReport} from './wide-report';
import { Lab, Methods, WorkspaceIndex, ProjectNotes } from './lab';
import { deskFrom,loadDesk,key,persist,displayed,parseJournal } from '@/lib/showcase';
import { barsAt, type Ticker, latestDate } from '@/lib/market';
import { usePreferences, Sizer, type Draft, type Settings } from './position-tools';
import { Morning, ReviewBadge, SignalEvents } from './desk-events';
import { analyzeStock, type PlanPeriod, statuses as statusNames, earningsBadge, deviation, tagOptions, zone, reference, latestDay, type PickEvent, type Review } from '@/lib/desk-ux';
import { Research, type ResearchSession } from './research';
import { CandleChart } from './charts';
import { DeskNav, useDeskSection } from './install-app';
import { StockAnalysis, PeriodTabs } from './stock-analysis';
import { AlertBell, NewsCenter, useNewsAlerts } from './news-alerts';
import { TermPlans } from './term-plans';
import { Portfolio } from './portfolio';
import { ModelResults, Indicators, type Selection, type Snapshot } from './model-results';
import { currency, percent, points, type Bar } from '@/lib/market';

const PersonalDesk = lazy(()=>import('./personal-desk'));
const Performance = lazy(()=>import('./performance').then(m=>({default:m.Performance})));
const planHref=(section:'tracking'|'signals',period:PlanPeriod)=>'#'+section+'/sim/'+period;

export type Quote = {
  symbol: string;
  price: number | null;
  changePct: number | null;
  asOf: string | null;
  status: string;
  session?: string;
  source?: string;
};
export type Pick = {
  model_details?: Snapshot | null;
  selection_rank?: number | null;
  id: string;
  ticker: string;
  company_name: string | null;
  sector: string | null;
  next_earnings_date: string | null;
  recommendation_date: string;
  buy_low: number;
  buy_high: number;
  tp1: number;
  tp2: number;
  stop_loss: number;
  reasons: string[];
  status: string;
  entry_date: string | null;
  entry_price: number | null;
  entry_factor: number | null;
  end_date: string | null;
  exit_price: number | null;
  final_return_pct: number | null;
  held_sessions: number;
  wait_sessions: number;
  split_factor: number;
  last_processed_date: string | null;
};
export type Journal = {
  pick_id: string;
  actual_buy_price: number;
  shares: number;
  review_notes: string;
  actual_exit_price?:number|null;
  discipline_tags?:string[]|null;
  updated_at: string;
};
type CloseRow = {
  symbol: string;
  name: string;
  close: number;
  previous_close: number;
  change_pct: number;
};
export type Desk = {
  preferenceScope?:string|null;
  pickEvents?:PickEvent[]|null;
  tradingDates?:string[];
  v2Review?:Review|null;
  research?: ResearchSession[] | null;
  selection: Selection | null;
  shareBasis: {
    through: string;
    events: Record<string, Record<string, number>>;
  };
  watchlist: string[];
  featured: Pick[];
  recap: {
    recap_date: string;
    market_as_of: string;
    source: string;
    market_summary: string;
    indices: CloseRow[];
    sector_performance: CloseRow[];
  } | null;
  open: Pick[];
  closed: Pick[];
  journals: Journal[];
  stats: {
    closed_count: number;
    win_rate: number | null;
    average_return_pct: number | null;
    average_held_sessions: number | null;
  } | null;
  run: { outcome: string; through_date: string | null } | null;
};
const feedState:Record<string,string>={CLOSE:'收盤'};
const clock = (date: string) =>
  new Date(date).toLocaleString('zh-TW', {
    timeZone: 'America/New_York',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  });
const newYorkDay = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'America/New_York',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});
function unrealized(
  p: Pick,
  q: Quote | undefined,
  basis: Desk['shareBasis'] | undefined,
) {
  if (
    p.status !== 'ACTIVE' ||
    !p.entry_price ||
    !p.entry_factor ||
    !p.last_processed_date ||
    q?.price == null ||
    !q.asOf
  )
    return null;
  const date = newYorkDay.format(new Date(q.asOf));
  if (date < p.last_processed_date) return null;
  let factor = Number(p.split_factor);
  if (date > p.last_processed_date) {
    if (
      !basis ||
      date > basis.through ||
      !Object.prototype.hasOwnProperty.call(basis.events, p.ticker)
    )
      return null;
    for (const [day, ratio] of Object.entries(basis.events[p.ticker])) {
      if (day > p.last_processed_date && day <= date) factor *= ratio;
    }
  }
  return ((q.price * factor) / (p.entry_price * p.entry_factor) - 1) * 100;
}
export function PlanSection({section, active, period, shortAction, children}:{
  section: 'signals'|'tracking';
  active: boolean;
  period: PlanPeriod;
  shortAction: ReactNode;
  children: ReactNode;
}) {
  const tracking = section === 'tracking';
  const title = tracking ? '計畫追蹤' : '波段計畫';
  const changePeriod = (key: PlanPeriod) => {
    if (key !== period) window.location.hash = planHref(section, key);
  };
  return (
    <section id={section} className="page-section plan-workspace" hidden={!active}>
      <SectionHeading
        english={period === 'short' ? '短線計畫' : '選股計畫'}
        title={title}
        action={period === 'short' ? shortAction : (
          <a className="secondary-button" href={planHref(tracking ? 'signals' : 'tracking', period)}>
            {tracking ? '查看計畫' : '查看追蹤'} <ArrowRight size={15}/>
          </a>
        )}
      />
      <PeriodTabs id={section} label={title+'期間'} value={period} onChange={h=>changePeriod(h.key)} />
      <div role="tabpanel" id={section+'-result'} aria-labelledby={section+'-tab-'+period}>
        {period === 'short' ? children : active && (
          <TermPlans
            key={period}
            period={period}
            tracking={tracking}
            onTrackView={()=>{window.location.hash = planHref('tracking',period)}}
            onPlansView={()=>{window.location.hash = planHref('signals',period)}}
          />
        )}
      </div>
    </section>
  );
}

export function LiveDesk() {
  const {active, period, expanded}=useDeskSection();
  const tools=useTools();
  const sim=!!expanded||active==='lab'||active==='research'||active==='validation';
  const interactive=!sim&&active!=='demo';
  const official=useOfficial(interactive,interactive,interactive&&(active!=='overview'||tools.reminders.length>0),tools.reminders.length>0||active==='alerts');
  const personal=active==='signals'||active==='tracking'||active==='favorites'||active==='alerts'||
    active==='portfolio'||active==='demo'?active:null;
  // The exported landing page only renders the market view. Activate the
  // browser-local listeners after hydration, before the first navigation.
  const [ready,setReady]=useState(false);
  useEffect(()=>{setReady(true)},[]);

  const [recordSymbol,setRecordSymbol]=useState('');
  function recordTrade(ticker:string){
    setRecordSymbol(ticker);
    window.location.hash='portfolio/sim';
  }
  useEffect(()=>{if(active!=='portfolio')setRecordSymbol('')},[active]);
  const [desk,setDesk]=useState<Desk>(()=>deskFrom());
  const [guide,setGuide]=useState(false);
  const [inspect,setInspect]=useState<Pick|null>(null),[history,setHistory]=useState(false);
  const watch=useMemo(()=>[...new Set([...desk.open,...desk.closed].filter(p=>desk.watchlist.includes(p.id)).map(p=>p.ticker))],[desk]);
  const alerts=useNewsAlerts(active==='alerts'&&sim,watch);
  useEffect(()=>{
    const read=()=>setDesk(loadDesk());
    read();
    const sync=(e:StorageEvent)=>{if(e.key===key||e.key===null)read()};
    window.addEventListener('storage',sync);return()=>window.removeEventListener('storage',sync)
  },[]);
  const [mine, setMine] = useState(false),
    [savingTrack, setSavingTrack] = useState(''),
    [trackMsg, setTrackMsg] = useState('');
  async function toggleTrack(id: string) {
    if (!desk || savingTrack) return;
    const tracked = !desk.watchlist.includes(id);
    setSavingTrack(id);
    setTrackMsg('');
    const next={...desk,watchlist:[...desk.watchlist.filter(v=>v!==id),...(tracked?[id]:[])]};
    const ok=persist(next);setDesk(next);
    setTrackMsg((tracked?'已加入我的追蹤。':'已移除追蹤。')+(ok?'':'僅本次瀏覽有效。'));
    setSavingTrack('');
  }
  const [chart, setChart] = useState<Pick | null>(null);
  const [rules,setRules]=useState(false);
  const day=desk&&latestDay(desk);
  const settings=usePreferences(desk?.preferenceScope,desk?.research?.find(r=>r.session_date===day));
  const [draft,prefill]=useState<Draft|null>(null);
  const [details,tab]=useState(false);
  useEffect(()=>{
    if (!trackMsg) return;
    const timer=window.setTimeout(()=>setTrackMsg(''),6000);
    return ()=>window.clearTimeout(timer);
  },[trackMsg]);
  useEffect(()=>{
    setInspect(null);setChart(null);prefill(null);
  },[desk?.preferenceScope]);
  function show(p:Pick,mode:'journal'|'timeline',next:Draft|null=null){
    prefill(next);tab(mode==='timeline');setInspect(p);
  }
  const visible = (p: Pick) => !mine || Boolean(desk?.watchlist.includes(p.id));
  const activeRows = desk?.open.filter(visible),
    closedRows = desk?.closed.filter(visible);
  const rows = history ? closedRows : activeRows;
  return (
    <>
      <a href="#desk-content" className="skip-link" onClick={e=>{
        e.preventDefault();
        document.getElementById('desk-content')?.focus();
      }}>跳至主要內容</a>
      <header className="global-nav">
        <div className="shell live-nav">
          <a href="#overview" aria-label="WzyTrade 市場概況"><Brand /></a>
          <DeskNav active={sim?'demo':active} period={period} />
          <div className="desk-actions">
            {sim?<AlertBell model={alerts} active={active==='alerts'} />:<OfficialBell feed={official} active={active==='alerts'}/>}
            <button className="install-launch" onClick={()=>setGuide(true)} aria-haspopup="dialog"><BookOpenText size={16}/>專案介紹</button>
          </div>
        </div>
      </header>
      <main id="desk-content" tabIndex={-1} className="shell main-shell live-main">
        {active==='analysis'&&!expanded&&<PublicAnalysis feed={official}/>}
        {active==='overview'&&!expanded&&<OfficialOverview feed={official}/>}
        <Suspense fallback={<p role="status">正在載入工具…</p>}>
          {active==='performance'&&<Performance feed={official}/>}
          {personal&&!sim&&<PersonalDesk active={personal} period={period} feed={official}/>}
        </Suspense>
        {sim&&<div className="wm-switch"><a href="#demo">← 模擬研究</a>
          <span>{active==='validation'?'獨立歷史研究':'模擬資料 · 2026-11-23 · 獨立試算'}</span>
          <a href={'#'+(active==='lab'||active==='research'||active==='validation'?'overview':active)}>返回正式版 →</a></div>}
        {active==='alerts'&&sim&&<NewsCenter model={alerts}/>}
        {ready&&sim&&<div hidden={active!=='analysis'||!expanded}>
          <StockAnalysis scope={desk?.preferenceScope} recordTrade={recordTrade} alerts={alerts}/>
        </div>}
        {sim&&active==='portfolio'&&<Portfolio initialTicker={recordSymbol} consumeTicker={()=>setRecordSymbol('')}/>}
        {active==='overview'&&expanded&&<WorkspaceIndex/>}
        {guide&&<ProjectNotes close={()=>setGuide(false)}/>}
        {ready&&active==='research'&&<div>
          <Research settings={settings} dates={desk?.tradingDates||[]} sessions={desk?.research} loaded
            latest={[desk?.recap?.recap_date,desk?.selection?.session_date].filter(Boolean).sort().at(-1)}/>
        </div>}
        {active==='lab'&&<Lab expanded={!!expanded}/>}
        {active==='validation'&&(expanded?<WideReport/>:<Methods/>)}
        {sim&&active==='signals'&&<PlanSection section="signals" active period={period} shortAction={
          <span className="tracking-period">
            <CalendarDays size={14} />
            {desk?.selection?.session_date || desk?.featured[0]?.recommendation_date || '等待發布'}
          </span>
        }>
          <p className="flow-intro">收盤後選出最多 3 檔，最多等 3 個交易日進場。成交後最多持有 15 個交易日，達到目標或止損就全數結算。<a href="#tracking/sim">查看計畫進度</a></p>
          {desk?.selection && <ModelResults run={desk.selection} latest={desk.recap?.recap_date}/>}
          {desk.featured.length===1&&<p className="flow-intro">這天有多檔候選已在追蹤中。排除重複與同產業後，新增 1 檔計畫。</p>}
          {desk?.featured.length ? (
            <div className={desk.featured.length===1?"signal-grid one-pick":"signal-grid"}>
              {desk.featured.map((p) => {
                const q = displayed[p.ticker], snap = p.model_details,
                  mid = (Number(p.buy_low) + Number(p.buy_high)) / 2;
                const earnings=earningsBadge(p.next_earnings_date,latestDate,false);
                return (
                  <article className={'trade-card panel' + (desk.watchlist.includes(p.id) ? ' is-tracked' : '')} key={p.id}>
                    <div className="trade-top">
                      <div className="ticker-heading">
                        <span className="stock-mark model-mark">
                          {p.selection_rank ? String(p.selection_rank).padStart(2,'0') : <Activity size={18} />}
                        </span>
                        <div>
                          <h3>{p.ticker}</h3>
                          <p>{p.company_name || '美股'}</p>
                        </div>
                      </div>
                      <div className="model-sector">
                        <span className="sector-badge">{p.sector || statusNames[p.status]}</span>
                        {snap && <small>排名 {snap.rank} / {snap.eligible}</small>}
                      </div>
                    </div>
                    <div className="trade-meta">
                      <span className={'ux-earn '+(earnings?.tone||'neutral-earnings')}>
                        <CalendarDays size={14} />
                        {earnings?.text||'財報日待確認'}
                      </span>
                      <span>
                        <Clock3 size={13} />
                        {statusNames[p.status] || '狀態待更新'}
                      </span>
                    </div>
                    <div className="live-stock-quote">
                      <strong>
                        {q?.price != null ? currency(q.price) : snap ? currency(snap.close) : '—'}
                      </strong>
                      <small>
                        {q?.price == null && snap ? '選股日收盤 · ' + snap.asOf.slice(5) :
                          (q ? feedState[q.status] : '等待行情') + (q?.asOf ? ' · ' + clock(q.asOf) + ' ET' : '')}
                      </small>
                      <button
                        className="secondary-button"
                        onClick={() => setChart(p)}
                      >
                        <ChartCandlestick size={14} />日 K 線
                      </button>
                    </div>
                    <div className="price-plan">
                      <div className="buy-zone">
                        <span>計畫買入區間</span>
                        <strong>
                          {currency(p.buy_low)} – {currency(p.buy_high)}
                        </strong>
                      </div>
                      <div className="levels">
                        {[
                          ['第一目標', p.tp1, 'gain'],
                          ['第二目標', p.tp2, 'gain'],
                          ['止損價', p.stop_loss, 'loss'],
                        ].map(([label, price, tone]) => (
                          <div key={String(label)}>
                            <span className="level-label">{label}</span>
                            <b>{currency(Number(price))}</b>
                            <span className={'level-return '+tone}>
                              {percent((Number(price) / mid - 1) * 100, 1)}
                            </span>
                          </div>
                        ))}
                      </div>
                    </div>
                    <p className="price-basis">漲跌幅以買入區間中點 {currency(mid)} 計算。{p.split_factor!==1?'此處為拆併股前的計畫價位。':''}</p>
                    <details className="plan-evidence">
                      <summary>為什麼入選？</summary>
                      <ReviewBadge desk={desk} p={p}/>
                      <div className="rr-row">
                        <span>
                          <Target size={13} />
                          風險報酬比（第一目標）
                        </span>
                        <strong>
                          1 : {((p.tp1 - mid) / (mid - p.stop_loss)).toFixed(1)}
                        </strong>
                      </div>
                      {snap && <p className={'model-risk' + (p.stop_loss/p.buy_high <= .9 ? ' elevated' : '')}>
                        買入上緣至止損 {percent((p.stop_loss/p.buy_high - 1) * 100, 1)}
                      </p>}
                      <div className="signal-reasons">
                        <h4>入選理由</h4>
                        <ul>
                          {p.reasons.map((t, i) => (
                            <li key={i}>{t}</li>
                          ))}
                        </ul>
                      </div>
                      {snap && snap.bars.length >= 34 && (
                        <div className="chart-box model-preview">
                          <div className="chart-toolbar">
                            <span>截至選股日 · 34 日 K</span>
                            <span className="ma-label"><i/>五日均線</span>
                          </div>
                          <CandleChart ticker={p.ticker} history={snap.bars}/>
                          <Indicators snap={snap} />
                        </div>
                      )}
                    </details>
                    <Sizer p={p} settings={settings} onFill={v=>show(p,'journal',v)}/>
                    <div className="plan-actions">
                      <button className="secondary-button" onClick={()=>analyzeStock(p.ticker,'short')}>
                        <Search size={15}/>分析 {p.ticker}
                      </button>
                      <button
                        className="track-button"
                        aria-pressed={desk.watchlist.includes(p.id)}
                        disabled={Boolean(savingTrack)}
                        onClick={() => toggleTrack(p.id)}
                      >
                        {desk.watchlist.includes(p.id) ? (
                          <Check size={15} />
                        ) : (
                          <BookmarkPlus size={15} />
                        )}{' '}
                        {desk.watchlist.includes(p.id)
                          ? '取消追蹤'
                          : '加入追蹤'}
                      </button>
                    </div>
                  </article>
                );
              })}
              {desk.featured.length===1&&<aside className="panel as-links">
              <h3>前幾日的計畫</h3>
              <p>查看目前仍在進行的計畫，點選股票可展開進出場紀錄與日 K 線。</p>
              {desk.open.filter(p=>p.recommendation_date<latestDate).slice(0,7).map(p=><button key={p.id} onClick={()=>show(p,'timeline')}><b>{p.ticker}</b><time>{p.recommendation_date}</time><small>{statusNames[p.status]}</small></button>)}
              <a className="secondary-button" href="#tracking/sim">查看全部進度</a>
              </aside>}
            </div>
          ) : (
            <div className="panel empty-state">
              <Activity size={22} />
              <p>
                本次沒有符合選股規則的新標的。原有計畫會繼續追蹤。
              </p>
              {desk&&<a href="#analysis/sim" className="secondary-button">查詢個股</a>}
            </div>
          )}
        </PlanSection>}
        {sim&&active==='tracking'&&<PlanSection section="tracking" active period={period} shortAction={
          <button className="secondary-button" onClick={() => setRules(true)}>
            <CircleHelp size={14} />結算規則
          </button>
        }>
          <p className="flow-intro">查看短線計畫的進度與近 30 日結案表現。另可使用<a href="#portfolio/sim">我的持股</a>，兩邊損益分開計算。</p>
          {desk&&<Morning key={day} desk={desk} inspect={p=>show(p,'timeline')}/>}
          <div className="kpi-grid">
            {[
              [
                Target,
                '近 30 日勝率',
                desk?.stats?.win_rate != null
                  ? points(desk.stats.win_rate) + '%'
                  : '—',
              ],
              [
                Activity,
                '平均單筆報酬率',
                desk?.stats?.average_return_pct != null
                  ? percent(desk.stats.average_return_pct)
                  : '—',
              ],
              [
                CalendarDays,
                '平均持有交易日',
                desk?.stats?.average_held_sessions != null
                  ? String(desk.stats.average_held_sessions) + ' 天'
                  : '—',
              ],
            ].map(([icon, label, value]) => {
              const I = icon as typeof Target;
              return (
                <div className="kpi" key={String(label)}>
                  <span className="kpi-icon">
                    <I size={18} />
                  </span>
                  <div>
                    <span className="kpi-label">{String(label)}</span>
                    <b>{String(value)}</b>
                  </div>
                </div>
              );
            })}
          </div>
          <div className="panel tracker-panel">
            <div className="table-head">
              <div className="table-tabs" role="group" aria-label="計畫狀態">
                <button
                  aria-pressed={!history}
                  onClick={() => setHistory(false)}
                >
                  進行中 {activeRows?.length ?? '—'}
                </button>
                <button
                  aria-pressed={history}
                  onClick={() => setHistory(true)}
                >
                  已結案 {closedRows?.length ?? '—'}
                </button>
              </div>
              <button
                className="secondary-button"
                aria-pressed={mine}
                onClick={() => setMine((v) => !v)}
              >
                <BookmarkPlus size={14} />
                {mine ? '顯示全部計畫' : '只看我的追蹤'}
              </button>
            </div>
            {rows?.length ? (
              <div className="live-trades">
                {rows.map((p) => {
                  const q = displayed[p.ticker];
                  const pnl = p.end_date
                    ? p.final_return_pct
                    : unrealized(p, q, desk?.shareBasis);
                  return (
                    <div className="live-trade" key={p.id}>
                      <div>
                        <button className="trade-analyze" onClick={()=>analyzeStock(p.ticker,'short')} aria-label={'分析 '+p.ticker}>
                          <strong>{p.ticker}</strong><Search size={14}/>
                        </button>
                        <small>{p.recommendation_date}</small>
                      </div>
                      <div>
                        <span>計畫買入區間</span>
                        <b>
                          {currency(p.buy_low)} – {currency(p.buy_high)}
                        </b>
                      </div>
                      <div>
                        <span>{p.end_date ? '結算價' : q?.status==='CLOSE' ? '收盤價' : '最近成交'}</span>
                        <b>
                          {p.end_date
                            ? p.exit_price != null
                              ? currency(p.exit_price)
                              : '—'
                            : q?.price != null
                              ? currency(q.price)
                              : '—'}
                        </b>
                        {!p.end_date && q?.asOf && (
                          <small>
                            {clock(q.asOf)} ET · {feedState[q.status]}
                          </small>
                        )}
                      </div>
                      <div>
                        <span>{p.end_date ? '結算損益' : '目前損益'}</span>
                        <b
                          className={
                            pnl == null ? 'muted' : pnl >= 0 ? 'gain' : 'loss'
                          }
                        >
                          {pnl == null ? '—' : percent(pnl)}
                        </b>
                      </div>
                      <div>
                        <span>{statusNames[p.status]}</span>
                        <b>
                          {p.end_date
                            ? p.end_date
                            : p.status === 'PENDING'
                              ? '進場剩 ' + (3 - p.wait_sessions) + '/3 天'
                              : '持倉剩 ' + (15 - p.held_sessions) + '/15 天'}
                        </b>
                      </div>
                      <div className="ux-row-actions">
                        <button type="button" className="secondary-button" onClick={()=>show(p,'timeline')}>查看進度</button>
                        <button
                          className="secondary-button"
                          onClick={() => show(p,'journal')}
                        >
                          <ClipboardPenLine size={14} />
                          交易日誌
                        </button>
                        <button type="button" className="secondary-button track-toggle" disabled={Boolean(savingTrack)}
                          aria-pressed={desk?.watchlist.includes(p.id)} onClick={()=>toggleTrack(p.id)}>
                          {desk?.watchlist.includes(p.id)?'取消追蹤':'加入追蹤'}
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            ) : (
              <div className="empty-state">
                <ClipboardPenLine size={24} />
                <p>
                  {desk
                      ? mine
                        ? '這裡還沒有你追蹤的計畫。'
                        : history
                          ? '尚無結案紀錄。'
                          : '目前沒有等待進場或持有中的計畫。'
                      : '正在讀取交易資料…'}
                </p>
                {desk&&<a href="#signals/sim" className="secondary-button">查看 15 日波段計畫</a>}
              </div>
            )}
          </div>
          {desk?.run && (
            <p className="tracker-note">
              <Clock3 size={13} />
              最近盤後更新 {desk.run.through_date} ·{' '}
              {
                (
                  {
                    OK: '已完成',
                    FAILED: '失敗，待重試',
                    PARTIAL: '部分待補算',
                    WAITING_FOR_KEY: '等待行情服務',
                    RUNNING: '處理中',
                  } as Record<string, string>
                )[desk.run.outcome]
              }
            </p>
          )}
        </PlanSection>}
      </main>
      <footer className="page-footer">
        <div className="shell footer-inner">
          <span><ShieldCheck size={15}/>以美元計價，日期採美東時間。僅供研究，不構成投資建議，網站不會下單。</span>
          <div className="desk-resources">
            <button onClick={()=>setGuide(true)}>專案介紹</button>
            <a href="#validation/expanded">模型驗證</a>
          </div>
        </div>
      </footer>
      <DeskNav active={sim?'demo':active} period={period} mobile/>
      {sim&&period==='short'&&trackMsg&&<div className="flow-notice" role="status">
        {trackMsg}
        {trackMsg.startsWith('已加入')&&active!=='tracking'&&<a href="#tracking/sim" onClick={()=>{
          setMine(true);setHistory(false);setTrackMsg('');
        }}>查看追蹤</a>}
      </div>}
      {rules && (
        <Modal
          title="短期波段結算規則"
          label="短線計畫"
          onClose={() => setRules(false)}
        >
          <div className="model-rules">
            <h3>進場前最多等 3 個交易日</h3>
            <p>
              發布後逐日檢查。僅在當日最低價落入買入區間時進場。第三天仍未觸發便作廢。
            </p>
            <h3>成交日算第 1 天</h3>
            <p>
              依日 K 先檢查止損，再依序檢查第二、第一目標，最後才檢查第 15
              天收盤。停利或止損皆按觸發門檻整筆結算。進場日亦採用這個順序，盤中真實成交先後可能不同。
            </p>
            <p>
              模型收益以模型成交價計算，不含交易費用。日誌保存你自己的實際買入價與股數。
            </p>
          </div>
        </Modal>
      )}
      {chart && desk && <Modal title={chart.ticker+' 日 K 線'} label="短線計畫" onClose={()=>setChart(null)} wide>
        <PlanGraph pick={chart} q={displayed[chart.ticker]} cost={desk.journals.find(j=>j.pick_id===chart.id)?.actual_buy_price}/>
      </Modal>}
      {inspect && desk && (
        <JournalEditor
          key={inspect.id}
          pick={[...desk.featured,...desk.open,...desk.closed].find(p=>p.id===inspect.id)||inspect}
          settings={settings}
          events={desk.pickEvents}
          draft={draft}
          initialTab={details}
          q={displayed[inspect.ticker]}
          value={desk?.journals.find((j) => j.pick_id === inspect.id)}
          close={() => setInspect(null)}
          onSave={j=>{const next={...desk,journals:[...desk.journals.filter(v=>v.pick_id!==j.pick_id),j]};setDesk(next);return persist(next)}}
        />
      )}
    </>
  );
}
function JournalEditor({pick:p,value,close,onSave,settings,draft,events,initialTab,q}:{
  pick:Pick;value?:Journal;close:()=>void;onSave:(j:Journal)=>boolean;settings:Settings;draft:Draft|null;
  events:Desk['pickEvents'];initialTab:boolean;q?:Quote;
}){
  const [buy,setBuy]=useState(draft?.buy??(value?String(value.actual_buy_price):''));
  const [shares,setShares]=useState(draft?.qty??(value?String(value.shares):''));
  const [note,setNote]=useState(value?.review_notes||'');
  const [exit,setExit]=useState(value?.actual_exit_price?String(value.actual_exit_price):'');
  const [tags,tag]=useState<string[]>(value?.discipline_tags||[]);
  const [saving,lock]=useState(false),[message,say]=useState(draft?'已帶入試算草稿，請核對試算數字後再儲存。':'');
  const [panel,select]=useState(initialTab?0:1);
  const delta=deviation(buy,p);
  const band=zone(p);
  return <Modal title={p.ticker+(panel===1?' 交易日誌':panel===2?' 日 K 線':' 計畫進度')} label="短線計畫" onClose={close} wide>
    <div className="ux-switch ux-pages" role="group" aria-label="計畫功能">
      {['計畫進度','交易日誌','日 K 線'].map((name,i)=><button key={i} type="button" onClick={()=>select(i)} aria-pressed={panel===i}>{name}</button>)}
    </div>
    <div className="ux-pick">
      <div>{p.recommendation_date} 發布 · {statusNames[p.status]}{p.split_factor!==1?' · 已按拆股換算':''}</div>
      <div>買入 {currency(band.lower)} – {currency(band.upper)}　止損 {currency(band.stop)}</div>
      <div>第一目標 {currency(band.tp1)}　第二目標 {currency(band.tp2)}</div>
    </div>
    {panel===0?<><SignalEvents p={p} events={events}/>
      <div className="model-rules"><ul>{p.reasons.map((r,i)=><li key={i}>{r}</li>)}</ul></div>
      <p className="ux-note">短線計畫按模型成交價整筆結算。模擬投組會分批賣出，兩者與個人交易分開計算。</p>
    </>:panel===2?<PlanGraph pick={p} q={q} cost={value?.actual_buy_price}/>:<>
      <Sizer p={p} settings={settings} initialPrice={buy||undefined} disabled={saving} onFill={({buy,qty})=>{
        setBuy(buy);setShares(qty);say('已帶入試算草稿，請核對試算數字後再儲存。');
      }}/>
      <form className="journal-form ux-journal" onSubmit={async e=>{
        e.preventDefault();if(saving)return;
        lock(true);say('');
        try{
          const j=parseJournal({pick_id:p.id,actual_buy_price:Number(buy),shares:Number(shares),review_notes:note,actual_exit_price:exit?Number(exit):null,discipline_tags:tags,updated_at:new Date().toISOString()});
          say(onSave(j)?'已儲存至這台裝置':'已保留至關閉網頁，瀏覽器不允許寫入。');
        }catch{say('儲存失敗，請核對輸入數值後重試。')}
        finally{lock(false)}
      }}>
        <fieldset disabled={saving} onChange={()=>say('')}>
          <div className="ux-fields">
            <label>實際買入價（美元）
              <input required type="number" min="0.00000001" step="0.00000001" value={buy} inputMode="decimal" onChange={e=>setBuy(e.target.value)}/></label>
            <label>股數
              <input required type="number" min="0.00000001" step="0.00000001" value={shares} inputMode="decimal" onChange={e=>setShares(e.target.value)}/></label>
          </div>
          <div className="ux-deviation">模型區間中點 {currency((band.lower+band.upper)/2)} · 買入偏差 <strong>
            {delta==null?'—':percent(delta)+(delta>0?'（高於中點）':delta<0?'（低於中點）':'（相同）')}</strong></div>
          <label>實際出場價（美元，選填）
            <input type="number" min="0.00000001" step="0.00000001" value={exit} inputMode="decimal" onChange={e=>setExit(e.target.value)}/></label>
          <div className="ux-tags" role="group" aria-label="紀律標籤">
            {tagOptions.map(name=><button key={name} type="button" aria-pressed={tags.includes(name)}
              onClick={()=>{say('');tag(tags.includes(name)?tags.filter(t=>t!==name):[...tags,name])}}>
              {tags.includes(name)&&<Check size={14}/>}{name}</button>)}
          </div>
          <label>覆盤筆記
            <textarea rows={3} maxLength={10000} value={note} onChange={e=>setNote(e.target.value)}/></label>
        </fieldset>
        <small>日誌只記錄這筆計畫，不會改變持股。請在「我的持股」記錄分批交易與個人損益。</small>
        <p role="status">{message}</p>
        <button className="track-button" disabled={saving}>{saving?'儲存中…':'儲存我的日誌'}</button>
      </form>
    </>}
  </Modal>;
}

function PlanGraph({pick,q,cost}:{pick:Pick;q?:Quote;cost?:number}){
  const end=pick.end_date||pick.last_processed_date||pick.recommendation_date;
  const bars=barsAt(pick.ticker as Ticker,end).slice(-53);
  const last=bars.at(-1)!;
  const band=zone(pick);
  const quote=reference(pick.end_date?undefined:q,last);
  return <>
    <p className="dialog-subtitle">模擬日 K · 五日均線 · 收盤至 {last.date}</p>
    <CandleChart large history={bars} ticker={pick.ticker} plan={band} cost={cost} quote={quote}/>
    {cost!=null&&<p className="ux-note">成本線使用已儲存的個人買入價。若期間有拆併股，請核對每股價格基準。</p>}
  </>;
}
