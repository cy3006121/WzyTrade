'use client';

import {useEffect,useMemo,useState,type ReactNode} from 'react';
import {
  CalendarDays, ChartNoAxesColumn, ChevronDown, CircleAlert, History,
  Scale, ShieldCheck, TrendingDown, TrendingUp,
} from 'lucide-react';
import {horizons,publishedHorizons, type Forecast, type Period} from '@/lib/horizon-data';
import {useArchiveDay,type Official} from './use-official';
import {currentTicker} from '@/lib/issuer';
import shadow from '@/lib/legacy-analysis.json';
import {AnalysisActions, AnalysisShortcuts, rememberAnalysis} from './analysis-tools';
import {Directory, listings, type Listing} from './listings';

export default function ForecastDesk({stock,onChoose,publication,quote}:{
  stock:Listing;onChoose:(s:Listing)=>void;publication:Official['model'];quote:ReactNode;
}) {
  const [period,setPeriod]=useState<Period>('short');
  const [date,setDate]=useState('');
  const lookup=useArchiveDay(publication.data,publication.index,date);
  const models=useMemo(()=>publishedHorizons(lookup.publication),[lookup.publication]);
  useEffect(()=>{
    const read=()=>{
      const [,ticker,term='short']=location.hash.split('/');
      if(ticker&&currentTicker(ticker)===stock.ticker&&periods.includes(term as Period)){
        rememberAnalysis(stock.ticker);
        setPeriod(term as Period);
        setDate('');
      }
    };
    read();
    window.addEventListener('hashchange',read);
    return ()=>window.removeEventListener('hashchange',read);
  },[stock.ticker]);
  // A link from favorites carries a ticker/period. Once the user searches a
  // different stock, a reload should follow the new selection. Preserve the
  // active historical date while comparing companies.
  function replaceLink(hash:string){
    if(location.hash.startsWith('#analysis/')){
      try{window.history.replaceState(window.history.state,'',hash)}catch{}
    }
  }
  function choose(item:Listing) {
    if(item.ticker!==stock.ticker)replaceLink('#analysis');
    rememberAnalysis(item.ticker);
    onChoose(item);
  }
  function changePeriod(key:Period){
    replaceLink('#analysis/'+stock.ticker+'/'+key);
    setPeriod(key);
  }
  function revisit(ticker:string, target?:Period) {
    const match=listings.find(s=>s.ticker===ticker);
    if (!match) return;
    choose(match);
    // Preserve the research date while comparing symbols. Only the explicit
    // latest-analysis links in a reminder or saved plan supply a target period.
    if (target) {
      changePeriod(target);
      setDate('');
    }
  }
  return <>
    <Directory selected={stock} onChoose={choose}/>
    <AnalysisShortcuts ticker={stock.ticker} onSelect={revisit}/>
    <div className="wm-quote-summary">
      {quote}
      <div className="wm-status">
        <b>{models.short.asOf} 美東收盤 · 三期模型</b>
        {publication.phase==='loading'?'核對中':publication.phase==='unavailable'?
          <><span>連線失敗，保留已載入資料</span><button className="wz-why" onClick={publication.retry}>重試</button></>:
          <span>收盤後更新 · 盤中報價不參與模型或提醒</span>}
      </div>
    </div>
    <HorizonView stock={stock} period={period} setPeriod={changePeriod} date={date} setDate={setDate} onSelect={revisit}
      models={models} source={publication.data?.source} lookup={lookup} available={publication.index.map(e=>e.asOf)}/>
  </>;
}

const periods: Period[] = ['short', 'medium', 'long'];
const names = {short: '短期', medium: '中期', long: '長期'};
const archiveDates = Array.from(new Set(periods.flatMap(key => {
  const {asOf, rows} = horizons[key];
  return [asOf, ...Object.values(rows).flatMap(records => records.map(r => r.asOf))];
}))).filter(Boolean).sort().reverse();

function signed(value: number) {
  const digits = Math.abs(value) < .005 && value !== 0 ? 4 : 2;
  return (value > 0 ? '+' : value < 0 ? '−' : '') + Math.abs(value).toFixed(digits);
}

function tone(n: number) {
  return n > 0 ? 'hv-gain' : n < 0 ? 'hv-loss' : '';
}

function ForecastRank({rank, count}: {rank:number; count:number}) {
  // Rank 1 fills the dial. The visual encodes relative order, not a probability.
  const fraction = (count - rank) / (count - 1);
  const angle = Math.PI * (1 - fraction);
  return <figure className="hv-rank">
    <svg viewBox="0 0 168 91" aria-hidden>
      <path d="M 9 82 A 75 75 0 0 1 159 82" pathLength="100" stroke="#313e50" />
      <path d="M 9 82 A 75 75 0 0 1 159 82" pathLength="100"
        stroke="currentColor" strokeDasharray={100 * fraction + ' 100'} />
      <circle cx={84 + 75 * Math.cos(angle)} cy={82 - 75 * Math.sin(angle)} r="6.5"
        fill="#ffe2a3" stroke="#161c25" strokeWidth="2" />
    </svg>
    <figcaption>
      <b>{rank}<small> / {count}</small></b>
      同日預測排名
    </figcaption>
  </figure>;
}

const shadowScores: Record<string,number> = shadow.scores;
function PriorScores({ticker, row}: {ticker:string; row:Forecast}) {
  const original = row.legacy;
  const candidate = row.asOf === shadow.asOf && shadow.through < row.asOf
    ? shadowScores[ticker] : undefined;
  if (!Number.isFinite(original) && !Number.isFinite(candidate)) return null;
  return <div className="hv-legacy">
    {original !== undefined && Number.isFinite(original) &&
      <p>原版 AS15 · 25 項特徵 <b>{signed(original)}</b></p>}
    {candidate !== undefined && Number.isFinite(candidate) &&
      <p>{shadow.version} · 41 項特徵 <b>{signed(candidate)}</b></p>}
    <span>原 64 檔研究模型各自計分，訓練至 2025 年底。分數不代表報酬率，也不參與上方排名。</span>
  </div>;
}

function Projection({ticker, row, peers, period}: {ticker:string; row:Forecast; peers:Forecast[]; period:Period}) {
  const {prediction} = row;
  const {days} = horizons[period];
  const rank = 1 + peers.filter(p => p.prediction > prediction).length;
  const Icon = prediction > 0 ? TrendingUp : prediction < 0 ? TrendingDown : Scale;
  return <div className="hv-projection">
    <div className="hv-reading">
      <div>
        <h3>{days} 日預測超額報酬</h3>
        <p className={'hv-number ' + tone(prediction)}>
          <strong>{signed(prediction)}</strong> 百分點
        </p>
        <span className={'hv-direction ' + tone(prediction)}>
          <Icon size={17}/>{prediction > 0 ? '預期領先 SPY' : prediction < 0 ? '預期落後 SPY' : '預期與 SPY 持平'}
        </span>
      </div>
      {peers.length > 1 && <ForecastRank rank={rank} count={peers.length}/>}
    </div>
    <p className="hv-note">從次日開盤到第 {days} 個交易日收盤，比較個股和 SPY 的報酬差。排名依當日預測值由高至低排列。</p>
    {period === 'short' && <PriorScores ticker={ticker} row={row}/>}
  </div>;
}

function Evidence({row}: {row:Forecast}) {
  const sorted = [...row.contributions].sort((a, b) => Math.abs(b[1]) - Math.abs(a[1]));
  const limit = Math.max(...sorted.map(([, v]) => Math.abs(v))) || 1;
  function factor([name, contribution]: [string, number]) {
    const width = Math.abs(contribution) / limit * 50 + '%';
    return <div className="hv-factor" key={name}>
      <span>{name}</span>
      <div aria-hidden className="hv-bar">
        <i className={tone(contribution)} style={contribution < 0 ? {right:'50%', width} : {left:'50%', width}}/>
      </div>
      <b className={tone(contribution)}>{signed(contribution)}</b>
    </div>;
  }
  return <div className="hv-evidence">
    <h3><ChartNoAxesColumn size={17}/>評分依據<small>貢獻值 · 百分點</small></h3>
    {row.h1Prediction!==undefined&&<p className="hv-note">H4 已通過驗證 · 原 H1 預測 {signed(row.h1Prediction)} 百分點。歷史誤差參考 {row.equityBand?.toFixed(2)} 百分點，非保證區間。</p>}
    {sorted.slice(0, 3).map(factor)}
    <details>
      <summary>{row.h1Prediction===undefined?'查看全部 '+sorted.length+' 項特徵與截距':'查看主要貢獻、其餘合計與截距'}<ChevronDown size={15}/></summary>
      {sorted.slice(3).map(factor)}
      <div className="hv-baseline">模型截距<b>{signed(row.intercept)}</b></div>
      <p className="hv-note">Ridge 迴歸將各項特徵貢獻與截距相加，得到預測值。顯示數字經四捨五入，合計可能略有差異。</p>
    </details>
  </div>;
}

function Risk({row, lookback}: {row:Forecast; lookback:number}) {
  return <div className="hv-risk">
    <h3><ShieldCheck size={17}/>風險分析<small>近 {lookback} 個交易日</small></h3>
    <dl>
      <div><dt>年化波動率</dt><dd>{row.volatility.toFixed(2)}%</dd></div>
      <div><dt>最大回撤幅度</dt><dd>{row.drawdown.toFixed(2)}%</dd></div>
    </dl>
    <p className="hv-note">回撤衡量從區間高點到後續低點的最大跌幅。即使領先 SPY，股價仍可能下跌。</p>
  </div>;
}

const methods = {ridge: 'Ridge', momentum: '20 日動能', spy: 'SPY'};
function Backtest({period}: {period:Period}) {
  const [bps, setBps] = useState<'10'|'20'>('10');
  const {days, backtest} = horizons[period];
  const report = backtest[bps];
  const audit=horizons[period].concentration[bps];
  const best=audit?.best;
  const range = Object.values(report).find(r => r.status === 'complete');
  return <div className="hv-backtest">
    <div className="hv-test-head">
      <h3>{names[period]}投組回測</h3>
      <div role="group" aria-label="單邊交易成本">
        單邊成本
        {(['10', '20'] as const).map(cost =>
          <button key={cost} type="button" aria-pressed={cost === bps}
            onClick={() => setBps(cost)}>{(Number(cost)/100).toFixed(2)}%</button>)}
      </div>
    </div>
    <p>{range && <>{range.from} 至 {range.to} · </>}包含 2026 年已知行情重播</p>
    <table aria-label={names[period] + '投組回測，單邊成本 ' + Number(bps)/100 + '%'}>
      <thead><tr><th scope="col">策略</th><th scope="col">累積淨報酬</th><th scope="col">最大回撤</th></tr></thead>
      <tbody>
        {(['ridge', 'momentum', 'spy'] as const).map(method => {
          const {status, netPct, maxDrawdownPct} = report[method];
          return <tr key={method}>
            <th scope="row">{methods[method]}</th>
            {status === 'complete' && netPct !== undefined && maxDrawdownPct !== undefined
              ? <><td className={tone(netPct)}>{signed(netPct)}%</td><td>{maxDrawdownPct.toFixed(2)}%</td></>
              : <td colSpan={2}>行情缺漏，回測中止</td>}
          </tr>;
        })}
      </tbody>
    </table>
    {best && <p className="hv-caution">
      Ridge 共 {audit?.rounds} 輪。報酬最高的一輪從 {best.entry} 至 {best.exit}，淨報酬 {signed(best.netPct)}%，
      其中 {best.ticker} 單檔貢獻 {signed(best.points)} 個百分點。固定名單包含低價股，少數股票的大幅波動會主導累積結果。
    </p>}
    <p className="hv-note">每 {days} 個交易日換股。Ridge 與動能策略各取正值前十名，每檔分配一成資金，未用資金保留現金。SPY 對照組全額投入。次日開盤買入，第 {days} 日收盤賣出。此處未套用波段計畫的停損或目標價。</p>
  </div>;
}

function ErrorSummary({title, result}: {title:string; result:typeof horizons.short.validation}) {
  if (!result) return <p>{title}暫無可驗證的資料。</p>;
  const {from, to, settledThrough, pending, missing, n, hitRate, mae, baselineMae, meanDailyIC} = result;
  return <div>
    <h3>{title}</h3>
    <p>已結算訊號日 {from} 至 {to}<br/>結算至 {settledThrough}</p>
    <p>有效 {n.toLocaleString('zh-TW')} 筆，未到期 {pending.toLocaleString('zh-TW')} 筆，缺價 {missing.toLocaleString('zh-TW')} 筆。</p>
    <p>方向命中率 {hitRate.toFixed(1)}%。平均絕對誤差為 {mae.toFixed(3)} 個百分點。
      若一律預測與 SPY 持平，誤差為 {baselineMae.toFixed(3)} 個百分點。
      {mae.toFixed(3) === baselineMae.toFixed(3) ? '兩者誤差相近。' : mae < baselineMae ? '模型誤差較低。' : '模型誤差較高。'}</p>
    {meanDailyIC !== null && <p>平均單日排名相關係數 {meanDailyIC.toFixed(4)}</p>}
  </div>;
}

function Validation({period}: {period:Period}) {
  const {validation, holdout} = horizons[period];
  return <details className="hv-validation">
    <summary>
      <span><History size={16}/>{names[period]}樣本外驗證與回測</span>
      <span>事後統計{validation && ' · 平均絕對誤差 ' + validation.mae.toFixed(3) + ' 個百分點'}</span>
      <ChevronDown size={16}/>
    </summary>
    <p>以下為整個股票池的事後統計，含歷史推論當天尚未知曉的結果。每年只用年初前已知的結果訓練。2025 年保留組包含在三年統計內，這段行情已用於過往研究。</p>
    <div className="hv-errors">
      <ErrorSummary title="2023–2025 時序驗證" result={validation}/>
      <ErrorSummary title="其中 2025 年保留比較" result={holdout}/>
    </div>
    <p className="hv-note">每個取樣日比較預測與實際超額報酬的排名，相關係數越接近 1，兩者順序越一致。固定名單有選樣偏差，重疊的預測期間也會讓樣本彼此相關。命中率不代表個股獲利機率。</p>
    <Backtest period={period}/>
  </details>;
}

type ViewProps = {
  stock: Listing;
  period: Period;
  setPeriod: (p:Period) => void;
  date: string;
  setDate: (date:string) => void;
  onSelect: (ticker:string, period?:Period) => void;
  models?: typeof horizons;
  source?: string;
  available?: string[];
  lookup?:ReturnType<typeof useArchiveDay>;
};

export function HorizonView({stock, period, setPeriod, date, setDate, onSelect,models=horizons,source,available=[],lookup}: ViewProps) {
  const {ticker, name, exchange, sector} = stock;
  const model = models[period];
  const dates=models===horizons?archiveDates:Array.from(new Set([model.asOf,...available,...(model.historyDays??[]),...archiveDates])).sort().reverse();
  const day = date || model.asOf;
  const live = day>horizons[period].asOf;
  const rowsForDay = (key: Period) => Object.values(models[key].rows).flatMap(
    rows => rows.filter(r => r.asOf === day)
  );
  // Never carry a forecast across a missing date or between tickers or horizons.
  const row = model.rows[ticker]?.find(item => item.asOf === day) ?? null;
  const peers = rowsForDay(period);
  const archived = day !== model.asOf;
  return <>
    <article className="panel hv-panel" aria-label={ticker + ' 自主模型分析'}>
      <p className="sr-only" role="status">
        {ticker} {day} {names[period]}{row ? '預測超額報酬 ' + signed(row.prediction) + ' 個百分點' : '暫無預測'}
      </p>
      <header className="hv-head">
        <div className="hv-company">
          <h2>{ticker}</h2>
          <div><b>{name}</b><span>{exchange} · {sector}</span></div>
        </div>
        <div className="hv-meta">
          {row?.close!=null && <p>{live?'計畫參考價':'歷史收盤'} <b>${row.close.toLocaleString('en-US', {minimumFractionDigits:2, maximumFractionDigits:4})}</b></p>}
          <label>
            <CalendarDays size={16}/> {archived ? '歷史推論' : '模型資料日'}
            {day ? <select aria-label="查詢歷史推論日期" value={day}
              onChange={e => setDate(e.target.value===model.asOf?'':e.target.value)}>
              {date&&!dates.includes(date)&&<option value={date}>{date} · 未載入</option>}
              {dates.map(d => <option key={d} value={d}>{d}</option>)}
            </select> : <span>尚無資料</span>}
          </label>
        </div>
      </header>
      <div className="hv-tabs" role="tablist" aria-label="分析期間">
        {periods.map((key, i) => {
          const m = models[key];
          const count = day === m.asOf ? m.count : rowsForDay(key).length;
          return <button key={key} id={'hv-' + key} type="button" role="tab"
            tabIndex={period === key ? 0 : -1} aria-selected={period === key}
            aria-controls="hv-details" onClick={() => setPeriod(key)}
            onKeyDown={event => {
              const index = event.key === 'ArrowRight' ? (i + 1) % periods.length :
                event.key === 'ArrowLeft' ? (i + periods.length - 1) % periods.length :
                event.key === 'Home' ? 0 : event.key === 'End' ? periods.length - 1 : -1;
              if (index < 0) return;
              event.preventDefault();
              setPeriod(periods[index]);
              document.getElementById('hv-' + periods[index])?.focus();
            }}>
            <b>{names[key]} <span>{m.days} 日</span></b>
            <small>{lookup?.waiting?'待核對':'有效 '+count+' 檔'}</small>
          </button>;
        })}
      </div>
      <div id="hv-details" role="tabpanel" aria-labelledby={'hv-' + period} key={[ticker, period, day].join(':')}>
        <div className="hv-origin">
          <span>{live ? (archived?'歷史推論':'盤後推論')+' · '+source : (archived ? '歷史推論' : '凍結快照')+' · Yahoo Finance 拆股調整日線'}
            <span className="hv-basis">預測未計股息與費用</span></span>
          {row && <span>{row.h1Prediction!==undefined?'H4 ':''}Ridge 訓練資料截至 {row.trainedThrough}</span>}
          {archived && <button type="button" onClick={() => setDate('')}>回到最新快照</button>}
        </div>
        {model.historyIncomplete&&<p className="hv-note">部分歷史推論未載入。僅顯示已驗證的日期，缺漏日無法確認轉向。</p>}
        {lookup?.waiting?<p className="hv-note" role="status">{lookup.error?<>未能取得 {day} 的首版推論。<button className="secondary-button" onClick={lookup.retry}>重試</button></>:'正在讀取 '+day+' 的首版推論…'}</p>:row ? <div className="hv-body">
          <Projection ticker={ticker} row={row} peers={peers} period={period}/>
          <Evidence row={row}/>
          <Risk row={row} lookback={model.lookback}/>
        </div> : <div className="hv-missing" role="status">
          <CircleAlert size={21}/>
          <div><h3>{ticker} 暫無{names[period]}預測</h3>
            <p>{day ? day + ' ' : ''}缺少可用的模型結果。此期需連續 {model.lookback} 個交易日的完整行情，缺價時不會用舊分數補值。</p>
          </div>
        </div>}
        <Validation period={period}/>
      </div>
    </article>
    <AnalysisActions key={[ticker, period, day].join(':')} ticker={ticker} period={period}
      models={models} forecast={row} archived={archived} onSelect={onSelect}/>
  </>;
}
