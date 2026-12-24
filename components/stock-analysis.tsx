'use client';

import { useCallback, useEffect, useId, useMemo, useRef, useState, type PointerEvent } from 'react';
import {
  AlertTriangle, ChartNoAxesColumn, ChevronDown, Eye, History,
  Search, Star, X,
} from 'lucide-react';
import { StockAlert, type NewsModel } from './news-alerts';
import { equities, percent, tickers, type Ticker } from '@/lib/market';
import { covers, evaluateTicker } from '@/lib/period-analysis';
import type { Period } from '@/lib/period-horizons.mjs';
import '@/app/period-analysis.css';
import { horizons, planHref, type PlanPeriod } from '@/lib/desk-ux';

type ClosingPrice = { date: string; close: number };
type Horizon = typeof horizons[number];

export function PeriodTabs({id, label, value, onChange}:{
  id: 'sa'|'signals'|'tracking';
  label: string;
  value: PlanPeriod;
  onChange: (h: Horizon) => void;
}) {
  return <div className="sa-tabs" role="tablist" aria-label={label}>
    {horizons.map((h, i) => <button type="button" role="tab" id={id+'-tab-'+h.key}
      key={h.key} tabIndex={h.key === value ? 0 : -1} aria-selected={h.key === value}
      aria-controls={id+'-result'} onClick={() => onChange(h)}
      onKeyDown={e => {
        const next = e.key === 'ArrowRight' ? (i + 1) % horizons.length :
          e.key === 'ArrowLeft' ? (i + horizons.length - 1) % horizons.length :
          e.key === 'Home' ? 0 : e.key === 'End' ? horizons.length - 1 : -1;
        if (next === -1) return;
        e.preventDefault();
        onChange(horizons[next]);
        document.getElementById(id+'-tab-'+horizons[next].key)?.focus();
      }}>
      <b>{h.title}</b><span>{h.span}</span>
    </button>)}
  </div>;
}

const aliases = new Map(Object.entries({
  NOKIA: 'NOK', 諾基亞: 'NOK', 诺基亚: 'NOK',
  BERKSHIRE: 'BRK.B', BERKSHIREHATHAWAY: 'BRK.B', 波克夏: 'BRK.B', 波克夏海瑟威: 'BRK.B',
  APPLE: 'AAPL', 蘋果: 'AAPL', 苹果: 'AAPL',
  NVIDIA: 'NVDA', 輝達: 'NVDA', 英偉達: 'NVDA', 英伟达: 'NVDA',
  GOOGLE: 'GOOGL', ALPHABET: 'GOOGL', 谷歌: 'GOOGL',
  AMAZON: 'AMZN', 亞馬遜: 'AMZN', 微軟: 'MSFT', MICROSOFT: 'MSFT',
  TESLA: 'TSLA', 特斯拉: 'TSLA', FACEBOOK: 'META', 臉書: 'META',
  TSMC: 'TSM', 台積電: 'TSM', 臺積電: 'TSM', 台积电: 'TSM',
  INTEL: 'INTC', 英特爾: 'INTC', 超微: 'AMD', 美光: 'MU', 博通: 'AVGO',
  NETFLIX: 'NFLX', 阿里巴巴: 'BABA', 美超微: 'SMCI', 好市多: 'COST',
}));
const ordered = [...tickers].sort();
const normal = (s: string) => s.normalize('NFKC').toUpperCase().replace(/^\s*\$/, '').replace(/\s/g, '');
function matches(input: string) {
  const key = normal(input);
  if (!key) return ordered;
  const alias = aliases.get(key);
  return ordered.filter(t => t === alias || t.startsWith(key.replace('-', '.')) || normal(equities[t].name).includes(key));
}
function resolveSymbol(input: string) {
  const key = normal(input);
  if (!key) return;
  const symbol = aliases.get(key) ?? key.replace('-', '.');
  if (covers(symbol)) return symbol;
  return ordered.find(t => normal(equities[t].name) === key);
}
type Saved = { pinned: string[]; recent: string[] };
const clean = (list: unknown) => Array.isArray(list)
  ? [...new Set(list.filter((t): t is Ticker => typeof t === 'string' && covers(t)))]
  : [];
function readSaved(key: string): Saved {
  try {
    const value = key && JSON.parse(localStorage.getItem(key) || '{}');
    return { pinned: clean(value.pinned), recent: clean(value.recent).slice(0, 8) };
  } catch {
    return { pinned: [], recent: [] };
  }
}

const price = (value: number, digits = value < 1 ? 4 : 2) =>
  '$' + value.toLocaleString('en-US', { minimumFractionDigits: digits, maximumFractionDigits: digits });
const tone = (value: number) => value === 0 ? 'sa-flat' : value < 0 ? 'sa-down' : 'sa-up';

function PriceChart({ history, horizon }: { history: ClosingPrice[]; horizon: Horizon }) {
  const gradient = useId();
  const [cursor, setCursor] = useState<number | null>(null);
  // One additional close is needed for the return over N trading sessions.
  const bars = history.slice(-horizon.sessions - 1);
  const end = bars.length - 1;
  if (end < 1) return <div className="sa-plot sa-empty">至少需要兩筆收盤價才能顯示走勢。</div>;

  const values = bars.map(b => b.close);
  const high = Math.max(...values), low = Math.min(...values);
  const delta = (values[end] / values[0] - 1) * 100;
  const digits = low < 1 || (high > low && high - low < 0.02) ? 4 : 2;
  const y = (v: number) => high === low ? 50 : 100 * (high - v) / (high - low);
  const ticks = high === low ? [high] : [high, (high + low) / 2, low];
  const path = values.map((v, i) =>
    (i ? 'L' : 'M') + (1000 * i / end).toFixed(2) + ' ' + y(v).toFixed(2)).join('');
  const i = Math.min(cursor ?? end, end);
  const mark = bars[i];
  function point(e: PointerEvent<HTMLDivElement>) {
    const { left, width } = e.currentTarget.getBoundingClientRect();
    setCursor(Math.max(0, Math.min(end, Math.round(end * (e.clientX - left) / width))));
  }
  return (
    <figure className={'sa-plot ' + tone(delta)}>
      <figcaption>
        <span>模擬收盤價 · {end} 個交易日</span>
        {cursor === null ? <strong>區間 {percent(delta)}</strong> :
          <strong>{mark.date}　{price(mark.close, digits)}</strong>}
      </figcaption>
      <div className="sa-graph">
        <div className="sa-lines" aria-hidden="true">
          {ticks.map((v, index) =>
            <div key={index} style={{ top: y(v) + '%' }}><span>{price(v, digits)}</span></div>)}
        </div>
        <div className="sa-trace" role="slider" tabIndex={0} aria-label="逐日查看收盤價"
          aria-valuemin={0} aria-valuemax={end} aria-valuenow={i}
          aria-valuetext={mark.date + ' 收盤 ' + price(mark.close, digits)}
          onPointerDown={point} onPointerMove={point}
          onPointerLeave={e => { if (e.pointerType !== 'touch') setCursor(null); }}
          onPointerCancel={() => setCursor(null)}
          onBlur={() => setCursor(null)}
          onKeyDown={e => {
            switch (e.key) {
              case 'Home': setCursor(0); break;
              case 'End': setCursor(end); break;
              case 'ArrowLeft': case 'ArrowDown': setCursor(Math.max(0, i - 1)); break;
              case 'ArrowRight': case 'ArrowUp': setCursor(Math.min(end, i + 1)); break;
              case 'Escape': setCursor(null); break;
              default: return;
            }
            e.preventDefault();
          }}>
          <svg viewBox="0 0 1000 100" preserveAspectRatio="none" aria-hidden="true">
            <defs>
              <linearGradient id={gradient} x1="0" x2="0" y1="0" y2="1" gradientUnits="objectBoundingBox">
                <stop offset="0" stopColor="currentColor" stopOpacity=".25" />
                <stop offset="1" stopColor="currentColor" stopOpacity=".015" />
              </linearGradient>
            </defs>
            {ticks.map((v, n) => <line key={n} x1="0" y1={y(v)} x2="1000" y2={y(v)}
              stroke="#354358" strokeDasharray="3 4" vectorEffect="non-scaling-stroke" />)}
            <path d={path + 'L1000 100L0 100Z'} fill={'url(#' + gradient + ')'} />
            <path d={path} fill="none" stroke="currentColor" strokeWidth="2" strokeLinejoin="round"
              strokeLinecap="round" vectorEffect="non-scaling-stroke" />
          </svg>
          {cursor !== null && <i style={{ left: 100 * i / end + '%' }} />}
          <b style={{ left: 100 * i / end + '%', top: y(mark.close) + '%' }} />
        </div>
      </div>
      <div className="sa-dates"><time>{bars[0].date}</time><time>{bars[end].date}</time></div>
    </figure>
  );
}

function Reading({ period }: { period: Period }) {
  const score = period.state === 'ready' ? period.score : null;
  return (
    <div className="sa-reading" aria-live="polite">
      <div className="sa-summary">
        {score !== null && <div className="sa-score" role="img" aria-label={'訊號強度 ' + score + ' 分，滿分 100 分'}>
          <svg viewBox="0 0 88 88" aria-hidden="true">
            <circle cx="44" cy="44" r="39" />
            <circle cx="44" cy="44" r="39" pathLength="100" strokeDasharray={score + ' 100'}
              transform="rotate(-90 44 44)" />
          </svg>
          <b>{score}</b><span>/ 100</span>
        </div>}
        <div>
          <h3>{period.label}</h3>
          <p>{period.summary}</p>
        </div>
      </div>
      {score !== null && <p className="sa-caption">這是固定權重的訊號強度分數，未經機率校準。</p>}
    </div>
  );
}

function Observations({ period }: { period: Period }) {
  const [first, ...rest] = period.risks;
  return (
    <div className="sa-observations">
      {first && <div className="sa-caution">
        <h4><AlertTriangle size={16} />留意風險</h4>
        <p>{first}</p>
        {rest.length > 0 && <details>
          <summary>其他 {rest.length} 項風險 <ChevronDown size={14} /></summary>
          <ul>{rest.map((risk, i) => <li key={i}>{risk}</li>)}</ul>
        </details>}
      </div>}
      {period.review && <div>
        <h4><Eye size={17} />下次觀察</h4>
        <p>{period.review}</p>
      </div>}
    </div>
  );
}

function Evidence({ period, source }: { period: Period; source?: string }) {
  if (!period.metrics.length) return null;
  return (
    <details className="sa-evidence">
      <summary><ChartNoAxesColumn size={17} />查看評分依據 <span>{period.metrics.length} 項指標</span>
        <ChevronDown size={17} /></summary>
      <dl>
        {period.metrics.map((m, i) => <div key={i}>
          <dt>{m.label}<strong>{m.value}</strong></dt>
          <dd>{m.note}</dd>
          <dd className="sa-weight">指標分數 {m.score} / 100　權重 {m.weight}%</dd>
        </div>)}
      </dl>
      {source && <p className="sa-caption">{source}</p>}
    </details>
  );
}

type RecordTrade = (ticker: string) => void;
const storageKey = 'as15:showcase:analysis';
export function StockAnalysis({ revision = 0, recordTrade, alerts }: {
  scope?: string | null; revision?: number; recordTrade?: RecordTrade; alerts?: NewsModel;
} = {}) {
  const [saved, setSaved] = useState<Saved>({ pinned: [], recent: [] });
  const [temporary, setTemporary] = useState(false);
  const [ready, setReady] = useState(false);
  const [ticker, setTicker] = useState<Ticker>(() => covers('NOK') ? 'NOK' : tickers[0]);
  const [draft, setDraft] = useState('');
  const [error, setError] = useState('');
  const [listing, setListing] = useState(false);
  const [horizon, setHorizon] = useState<Horizon>(horizons[0]);
  const input = useRef<HTMLInputElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);

  useEffect(() => {
    const initial = readSaved(storageKey);
    const last = initial.recent[0] || initial.pinned[0];
    if (last && covers(last)) setTicker(last);
    setSaved(initial);
    setReady(true);
  }, []);
  useEffect(() => {
    if (!ready) return;
    try {
      localStorage.setItem(storageKey, JSON.stringify(saved));
      setTemporary(false);
    } catch { setTemporary(true); }
  }, [saved, ready]);

  const search = useCallback((value: string) => {
    const symbol = resolveSymbol(value);
    if (!symbol) {
      setError(value.trim() ? '此代號未收錄。請從下方清單挑選，或輸入完整代號。' : '請輸入代號，或從下方清單挑選。');
      setDraft(value);
      setListing(true);
      input.current?.focus();
      return;
    }
    setError('');
    setDraft('');
    setListing(false);
    setTicker(symbol);
    input.current?.blur();
    setSaved(s => ({ ...s, recent: [symbol, ...s.recent.filter(t => t !== symbol)].slice(0, 8) }));
  }, []);

  useEffect(() => {
    function analyze(event: Event) {
      const detail = (event as CustomEvent).detail;
      const ticker = typeof detail === 'string' ? detail : detail?.ticker;
      if (typeof ticker !== 'string') return;
      const selected = horizons.find(h => h.key === detail?.period);
      if (selected) setHorizon(selected);
      search(ticker);
      requestAnimationFrame(() => {
        heading.current?.focus({ preventScroll: true });
        document.getElementById('analysis')?.scrollIntoView({ block: 'start' });
      });
    }
    window.addEventListener('analyze-stock', analyze);
    return () => window.removeEventListener('analyze-stock', analyze);
  }, [search]);

  const data = useMemo(() => evaluateTicker(ticker), [ticker, revision]);
  const period = data[horizon.key];
  const matching = matches(draft);
  const choices = matching.length ? matching : ordered;
  const pinned = saved.pinned.includes(ticker);
  const recent = saved.recent.filter(t => !saved.pinned.includes(t));
  function togglePin(ticker: string) {
    setSaved(s => ({ ...s, pinned: s.pinned.includes(ticker)
      ? s.pinned.filter(t => t !== ticker) : [ticker, ...s.pinned] }));
  }
  function shortcut(symbol: string) {
    return <button key={symbol} type="button" aria-current={symbol === ticker || undefined}
      onClick={() => search(symbol)}>{symbol}</button>;
  }

  return (
    <section id="analysis" className="stock-analysis" aria-labelledby="sa-title">
      <div className="sa-top">
        <div className="heading-copy">
          <div className="eyebrow"><span />模擬收盤</div>
          <h1 id="sa-title" ref={heading} tabIndex={-1}>個股分析</h1>
        </div>
        <form role="search" aria-label="查詢美股" onSubmit={e => { e.preventDefault(); search(draft); }}>
          <div className="sa-search">
            <Search size={19} aria-hidden="true" />
            <input ref={input} type="search" placeholder="代號或常見名稱，如 NOK"
              value={draft} onChange={e => { setDraft(e.target.value); setError(''); setListing(!!e.target.value); }}
              autoComplete="off" autoCorrect="off" autoCapitalize="characters" spellCheck={false}
              aria-label="美股代號或常見名稱" aria-invalid={!!error}
              onKeyDown={e => { if(e.key === 'Escape') {setListing(false);setError('');} }}
              aria-describedby={error ? 'sa-error' : undefined} maxLength={64} />
            {draft && <button type="button" aria-label="清除查詢" onClick={() => {
              setDraft(''); setError(''); setListing(false); input.current?.focus();
            }}><X size={18} /></button>}
          </div>
          <button type="submit">查詢</button>
        </form>
        {error ? null : recordTrade ? <button type="button" className="sa-record" onClick={() => recordTrade(data.ticker)}>
          記錄 {data.ticker} 交易
        </button> : <a href="#portfolio">我的持股</a>}
      </div>
      {error && <p id="sa-error" role="alert">{error}</p>}
      <div className="sa-shortcuts period-choices">
        <button className="period-open" type="button" aria-controls="period-pool" aria-expanded={listing}
          onClick={() => {setError('');setDraft('');setListing(open => !open || !!draft);}}>全部 {tickers.length} 檔 <ChevronDown size={15} /></button>
        {['NOK', 'NVDA', 'MSFT', 'AAPL', 'CRWV'].filter(covers).map(shortcut)}
      </div>
      <div className="period-pool" id="period-pool" hidden={!listing} aria-label="可查詢的股票">
        {draft.trim() && !matching.length && <p role="status">沒有相符的名稱，以下為全部可選的股票。</p>}
        <div>
          {listing && choices.map(t => <button type="button" key={t} aria-current={t === ticker || undefined}
            onClick={() => { search(t); input.current?.focus(); }}>
            <strong>{t}</strong><span>{equities[t].name}</span>
          </button>)}
        </div>
      </div>
      {(saved.pinned.length > 0 || recent.length > 0) && <div className="sa-shortcuts">
        {saved.pinned.length > 0 && <><span><Star size={14} />收藏</span>{saved.pinned.map(shortcut)}</>}
        {recent.length > 0 && <><span><History size={15} />最近</span>{recent.map(shortcut)}
          <button className="sa-clear" type="button" onClick={() => {
            setSaved(s => ({ ...s, recent: [] }));
          }}>清除最近查詢</button></>}
      </div>}
      {temporary && <p className="sa-caption" role="status">此頁的收藏和最近查詢暫時無法儲存。</p>}
        <article className="sa-card panel" hidden={!!error} aria-label={data.ticker + ' 收盤分析'}>
          <header>
            <div className="sa-name">
              <h2>{data.ticker}</h2>
              <button type="button" aria-pressed={pinned} onClick={() => togglePin(data.ticker)}
                aria-label={(pinned ? '取消收藏 ' : '收藏 ') + data.ticker}
                title={pinned ? '取消收藏' : '收藏到此瀏覽器'}>
                <Star size={19} fill={pinned ? 'currentColor' : 'none'} />
              </button>
              {alerts && <StockAlert model={alerts} symbol={data.ticker} />}
              {data.name && data.name !== data.ticker && <span>{data.name}</span>}
            </div>
            <div className="sa-price">
              <strong>{price(data.close)}</strong>
              {data.changePct !== null && <span className={tone(data.changePct)}>日漲跌 {percent(data.changePct)}</span>}
            </div>
            <div className="sa-source">
              <span>美東 <time>{data.asOf}</time> 收盤 · 美元</span>
              <span>模擬行情{horizon.key === 'long' ? '、模擬財報' : ''}</span>
            </div>
          </header>
          {data.asOf < data.expectedDate && <p role="status" className="sa-stale">
            <AlertTriangle size={16} />資料只到 {data.asOf}，尚未更新至 {data.expectedDate}。
          </p>}
          <PeriodTabs id="sa" label="分析期間" value={horizon.key} onChange={setHorizon} />
          <div role="tabpanel" id="sa-result" key={horizon.key} aria-labelledby={'sa-tab-' + horizon.key}>
            <Reading period={period} />
            <PriceChart history={data.history} horizon={horizon} />
            <Observations period={period} />
            <a className="sa-plans" href={planHref('signals', horizon.key)}>查看{horizon.title}波段計畫</a>
            <Evidence period={period} source={horizon.key === 'long'
              ? (data.reportEnd && period.metrics.length > 4 ? '財務指標來自模擬年報，期間截至 ' + data.reportEnd + '，不代表公司實際營運。' : undefined)
              : '個股和大盤（SPY）採同一交易日的模擬收盤價。'} />
          </div>
        </article>
    </section>
  );
}
