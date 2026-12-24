'use client';

import { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle, BookmarkPlus, CalendarDays, Check, ChevronDown,
  CircleHelp, ClipboardList, History, LoaderCircle, Search, Target,
} from 'lucide-react';
import { analyzeStock } from '@/lib/desk-ux';
import { currency, percent, tickers } from '@/lib/market';
import { currentIssue, planId as idOf, replay, watched } from '@/lib/period-analysis';
import type { Plan, Progress } from '@/lib/period-levels.mjs';
import { Modal } from './interface';

const terms = {
  medium: { name: '中期', wait: 10, hold: '6 個月', average: 50, volatility: 63 },
  long: { name: '長期', wait: 20, hold: '3 年', average: 200, volatility: 252 },
};
const statuses = {
  PENDING: '待進場', ACTIVE: '持有中', HIT_SL: '止損結案', HIT_TP1: '達第一目標',
  HIT_TP2: '達第二目標', EXPIRED: '到期結算', CANCELLED: '未進場失效', UNAVAILABLE: '資料待補',
};
type Period = keyof typeof terms;
type SavedPlan = { plan: Plan; progress: Progress };
type Snapshot = ReturnType<typeof watched>;
type Props = {
  period: Period;
  tracking: boolean;
  onTrackView: () => void;
  onPlansView: () => void;
};
const price = (value: number | null) => value != null && Number.isFinite(value) ? currency(value) : '—';
const range = (p: Plan) => price(p.buyLow) + ' – ' + price(p.buyHigh);
const watchKey = 'as15:showcase:terms';
let fallback: string[] | undefined;
function readIds() {
  if (fallback) return fallback;
  try {
    const value: unknown = JSON.parse(localStorage.getItem(watchKey) || '[]');
    return Array.isArray(value) ? currentIssue().plans.map(idOf).filter(key => value.includes(key)) : [];
  } catch { return []; }
}

function usePlans() {
  const [ids, setIds] = useState<string[] | null>(null);
  const [update, setUpdate] = useState<{plan: Plan; tracked: boolean} | null>(null);
  const [temporary, setTemporary] = useState(false);
  useEffect(() => {
    function sync() {
      setIds(readIds());
      setTemporary(Boolean(fallback));
      setUpdate(null);
    }
    function storage(e: StorageEvent) {
      if (e.key == null || e.key === watchKey) sync();
    }
    sync();
    window.addEventListener('storage', storage);
    return () => window.removeEventListener('storage', storage);
  }, []);
  const data = useMemo(() => ids && watched(ids), [ids]);
  function save(plan: Plan, tracked: boolean) {
    if (!data || !data.plans.some(p => idOf(p) === idOf(plan))) return;
    const next = readIds().filter(id => id !== idOf(plan));
    if (tracked) next.push(idOf(plan));
    try {
      localStorage.setItem(watchKey, JSON.stringify(next));
      fallback = undefined;
      setTemporary(false);
    } catch {
      fallback = next;
      setTemporary(true);
    }
    setIds(next);
    setUpdate({ plan, tracked });
  }
  return { update, data, save, temporary };
}

function Rules({ period, close }: { period: Period; close: () => void }) {
  const t = terms[period];
  return (
    <Modal label={t.name + '波段計畫'} title="選股與結算規則" onClose={close}>
      <div className="term-rules">
        <h3>如何選股</h3>
        <p>從 {tickers.length} 檔模擬行情中初選。
          {period === 'long'
            ? '先按長期股價表現取前 15 名，再以模擬年報複評。至少要有兩項可用的年報指標。'
            : '比較近 3 個月和 6 個月相對大盤的表現、均價趨勢、成交量及回跌幅度。'}
          {t.name}評分至少 55 分才有資格入選，每次最多 3 檔。分數反映訊號強弱，並非上漲機率。</p>
        <h3>怎麼看價位</h3>
        <p>買入區間參考 {t.average} 日均價及近 {t.volatility} 個交易日的股價波動。目標與止損的漲跌幅都以區間中點計算。計算風險報酬比時，以中點到止損價的距離為 1，再看中點到第一目標有幾倍遠。</p>
        <h3>何時進場</h3>
        <p>選股後從下一個交易日起，最多等 {t.wait} 個交易日。開盤價在區間內就按開盤價模擬進場，否則按首次觸及的區間邊界計算。期限內未碰到區間，計畫就失效。</p>
        <h3>何時結案</h3>
        <p>進場後最多持有 {t.hold}。達標或止損時全數結算。同日觸及目標和止損，先算止損。跳空跌破止損時採較低的開盤價。盤中才進場，當天只檢查止損。若同日達到兩個目標，採第二目標。</p>
        <p>到期仍持有就以收盤價結算，休市順延到下一個交易日。進度依完整日線模擬，未計入費用、股息及稅負。資料不足時暫停計算。</p>
        <h3>追蹤會做什麼</h3>
        <p>追蹤會保存選股日的原始計畫，從該計畫生效日起計算進度。這裡只會在本機記錄追蹤項目，不會下單、修改「我的持股」，或影響短期計畫績效。</p>
      </div>
    </Modal>
  );
}

function PriceLevels({ plan }: { plan: Plan }) {
  const middle = (plan.buyLow + plan.buyHigh) / 2;
  const levels = [['第一目標', plan.tp1], ['第二目標', plan.tp2], ['止損價', plan.stop]] as const;
  return (
    <div className="price-plan term-levels">
      <div className="buy-zone"><span>計畫買入區間</span><strong>{range(plan)}</strong></div>
      <div className="levels">
        {levels.map(([label, value]) => (
          <div key={label}>
            <span className="level-label">{label}</span><b>{price(value)}</b>
            <span className={'level-return ' + (value < middle ? 'term-loss' : 'term-gain')}>
              {percent((value / middle - 1) * 100, 1)}
            </span>
          </div>
        ))}
      </div>
      <p className="price-basis">漲跌幅以區間中點 {price(middle)} 計算。</p>
    </div>
  );
}

function Rationale({ plan }: { plan: Plan }) {
  return (
    <div className="term-rationale">
      <p>{plan.summary}</p>
      {plan.reasons.length > 0 && <ul>{plan.reasons.map((reason, i) => <li key={i}>{reason}</li>)}</ul>}
      {plan.reportEnd && <p className="term-muted">模擬年報期間截至 <time>{plan.reportEnd}</time></p>}
      {plan.risks.length > 0 && <>
        <h4><AlertTriangle size={15} />留意風險</h4>
        <ul>{plan.risks.map((risk, i) => <li key={i}>{risk}</li>)}</ul>
      </>}
      {plan.review && <><h4><Target size={15} />下次觀察</h4><p>{plan.review}</p></>}
    </div>
  );
}

function SnapshotPrice({ plan }: { plan: Plan }) {
  return (
    <div className="term-reference">
      <span>選股日收盤 <strong>{price(plan.close)}</strong></span>
      <span>風險報酬比 <b>1 ∶ {plan.rr.toFixed(2)}</b></span>
    </div>
  );
}

function PlanCard({ plan, index, tracked, toggle }: {
  plan: Plan; index: number; tracked: boolean; toggle: () => void;
}) {
  return (
    <article className={'trade-card term-card panel' + (tracked ? ' is-tracked' : '')} aria-label={plan.ticker + ' 波段計畫'}>
      <div className="trade-top">
        <div className="ticker-heading">
          <span className="stock-mark model-mark">{String(index + 1).padStart(2, '0')}</span>
          <div><h3>{plan.ticker}</h3>{plan.name && plan.name !== plan.ticker && <p>{plan.name}</p>}</div>
        </div>
        <div className="term-score">{terms[plan.period].name}評分<div><b>{plan.score}</b> / 100</div></div>
      </div>
      <SnapshotPrice plan={plan} />
      <PriceLevels plan={plan} />
      <details className="plan-evidence term-evidence">
        <summary>入選原因與風險 <ChevronDown size={16} /></summary>
        <Rationale plan={plan} />
      </details>
      <div className="plan-actions">
        <button type="button" className="secondary-button" onClick={() => analyzeStock(plan.ticker, plan.period)}>
          <Search size={15} />分析 {plan.ticker}
        </button>
        <button type="button" className="track-button" aria-pressed={tracked} onClick={toggle}>
          {tracked ? <Check size={15} /> : <BookmarkPlus size={15} />}
          {tracked ? '取消追蹤' : '加入追蹤'}
        </button>
      </div>
    </article>
  );
}

type Group = 'open' | 'closed' | 'unknown';
function groupOf(p: Progress): Group {
  if (p.status === 'UNAVAILABLE') return 'unknown';
  return p.status === 'PENDING' || p.status === 'ACTIVE' ? 'open' : 'closed';
}
function SavedRow({ row, expected, remove }: {
  row: SavedPlan; expected: string; remove?: () => void;
}) {
  const { plan, progress: p } = row;
  const closed = groupOf(p) === 'closed';
  const missing = groupOf(p) === 'unknown';
  const late = !closed && p.asOf && p.asOf < expected;
  const waiting = p.status === 'PENDING';
  const expired = p.status === 'CANCELLED';
  const statusNote = waiting ? (p.waitLeft != null ? '還可等 ' + p.waitLeft + ' 個交易日' : '') :
    expired ? (p.asOf ? p.asOf + ' 到期' : '') : closed ? (p.exitDate ? p.exitDate + ' 結案' : '') :
    missing ? '暫停計算' : p.deadline ? '到期日 ' + p.deadline : '';
  const profit = p.returnPct;
  const tone = profit == null || profit === 0 ? '' : profit > 0 ? 'term-gain' : 'term-loss';
  return (
    <article className="panel term-row" aria-label={plan.ticker + ' ' + plan.asOf + ' 計畫'}>
      <div className="term-facts">
        <div>
          <h3>{plan.ticker}</h3>
          <span>選股日 <time>{plan.asOf}</time></span>
        </div>
        <div>
          <b className="term-status" data-status={p.status}>{statuses[p.status]}</b>
          <span>{statusNote}</span>
        </div>
        {missing ? (
          <p className="term-missing">日線不完整或原始價位已變動，暫時無法核對進度。原計畫仍保留。</p>
        ) : <>
          <div>
            <span>{p.entryDate ? '進場 · ' + p.entryDate : '計畫買入區間'}</span>
            <strong>{p.entryDate ? price(p.entryPrice) : range(plan)}</strong>
          </div>
          <div>
            <span>{closed && !expired ? '結算價' : p.asOf ? '收盤 · ' + p.asOf : '收盤價'}</span>
            <strong>{price(closed && !expired ? p.exitPrice : p.last)}</strong>
          </div>
          <div>
            <span>{closed ? '結算報酬' : '模擬報酬'}</span>
            <strong className={tone}>{profit != null ? percent(profit) : '—'}</strong>
          </div>
        </>}
      </div>
      {late && <p className="term-late">進度截至 {p.asOf}，尚未更新至 {expected}。</p>}
      <div className="term-row-actions">
        <details className="term-evidence">
          <summary>查看原計畫 <ChevronDown size={15}/></summary>
          <div className="term-origin">
            <div>
              <h4>{plan.name || plan.ticker} · {terms[plan.period].name}評分 {plan.score} / 100</h4>
              <SnapshotPrice plan={plan} />
              <PriceLevels plan={plan} />
            </div>
            <Rationale plan={plan} />
          </div>
        </details>
        <div>
          <button type="button" onClick={() => analyzeStock(plan.ticker, plan.period)} aria-label={'分析 ' + plan.ticker}>
            <Search size={15} />個股分析
          </button>
          {remove && <button type="button" onClick={remove} aria-label={'取消追蹤 ' + plan.ticker + ' ' + plan.asOf}>
            取消追蹤
          </button>}
        </div>
      </div>
    </article>
  );
}

const filters = [
  ['all', '全部'], ['open', '進行中'], ['closed', '已結案'], ['unknown', '資料待補'],
] as const;
function SavedList({ rows, data, remove }: {
  rows: SavedPlan[]; data: Snapshot; remove?: (plan: Plan) => void;
}) {
  const [filter, setFilter] = useState<'all' | Group>('all');
  const matches = (group: typeof filter) => rows.filter(row => group === 'all' || groupOf(row.progress) === group);
  const groups = filters.filter(([key]) => matches(key).length > 0);
  const current = groups.some(([key]) => key === filter) ? filter : 'all';
  return (
    <>
      {groups.length > 2 && <div className="term-filters" role="group" aria-label="追蹤狀態">
        {groups.map(([key, label]) => (
          <button key={key} type="button" onClick={() => setFilter(key)} aria-pressed={current === key}>
            {label} {matches(key).length}
          </button>
        ))}
      </div>}
      <div className="term-list">
        {matches(current).map(row => <SavedRow key={idOf(row.plan)} row={row} expected={data.expectedDate}
          remove={remove && (() => remove(row.plan))} />)}
      </div>
    </>
  );
}

export function TermPlans({ period, tracking, onTrackView, onPlansView }: Props) {
  const { data, update, save, temporary } = usePlans();
  const [rules, setRules] = useState(false);
  const [past, setPast] = useState(false);
  const t = terms[period];
  const plans = data?.plans.filter(plan => plan.period === period) ?? [];
  const rows = data?.tracked.filter(row => row.plan.period === period) ?? [];
  const tracked = new Set(rows.map(row => idOf(row.plan)));
  const previous = useMemo(() => past ? replay(period) : [], [past, period]);

  return (
    <div className="term-plans">
      <div className="term-intro">
        <p>{tracking
          ? '追蹤只保存在這個瀏覽器。價格固定在模擬日，可切換歷史範例查看後續進度。'
          : '以模擬行情' + (period === 'long' ? '和模擬年報' : '') +
            '選出最多 3 檔。從下一個交易日起，最多等 ' + t.wait + ' 個交易日進場，持有上限為 ' + t.hold + '。'}</p>
        <button type="button" onClick={() => setRules(true)} aria-haspopup="dialog">
          <CircleHelp size={16} />選股與結算規則
        </button>
      </div>
      {rules && <Rules period={period} close={() => setRules(false)} />}
      {temporary && <p className="term-notice" role="status">瀏覽器未開放儲存。重新整理後，本次變更將會重設。</p>}
      {!data ? (
        <div className="panel empty-state" role="status">
          <LoaderCircle className="animate-spin" size={22}/>正在計算{t.name}評分…
        </div>
      ) : <>
        <div className="term-strip">
          <div className="term-date"><CalendarDays size={16} />
            {tracking ? '模擬日 ' + data.expectedDate : '選股日 ' + data.asOf}
          </div>
          {tracking ? <>
            <span>已追蹤 <b>{rows.length}</b> 份</span>
            <button type="button" aria-pressed={past} onClick={() => setPast(v => !v)}>
              <History size={15}/>{past ? '我的追蹤' : '歷史範例'}
            </button>
          </> : <>
            {period === 'medium'
              ? <span>已分析 <b>{data.analyzed} / {data.candidates}</b> 檔</span>
              : <span>模擬年報可用 <b>{data.reports} / {data.longReview}</b> 檔</span>}
            <span>入選 <b>{plans.length}</b> 檔</span>
          </>}
        </div>
        {update && !past && <div className="term-notice confirmed" role="status">
          <Check size={16} />{update.plan.ticker} {update.tracked ? '已加入追蹤。' : '已取消追蹤。'}
          {update.tracked && !tracking && <button type="button" onClick={onTrackView}>查看追蹤</button>}
        </div>}
        {tracking ? (
          past ? <>
            <p className="term-notice" role="status">用 30 個交易日前的資料選股，再逐日重播至模擬日。這組範例不會加入你的追蹤。</p>
            {previous.length ? <SavedList key="past" rows={previous} data={data} /> :
              <p className="panel empty-state">之前的模擬日沒有符合條件的股票。</p>}
          </> : rows.length ? <SavedList key="saved" rows={rows} data={data} remove={p => save(p, false)} /> :
            <div className="panel empty-state">
              <ClipboardList size={22}/>
              <p>還沒有追蹤的{t.name}計畫。選一份計畫，按「加入追蹤」就能在這裡看進度。</p>
              <button type="button" className="secondary-button" onClick={onPlansView}>查看{t.name}計畫</button>
            </div>
        ) : plans.length ? (
          <div className="signal-grid term-grid">
            {plans.map((plan, index) => {
              const saved = tracked.has(idOf(plan));
              return <PlanCard key={idOf(plan)} plan={plan} index={index} tracked={saved}
                toggle={() => save(plan, !saved)} />;
            })}
          </div>
        ) : (
          <div className="panel empty-state">
            <ClipboardList size={22}/>
            <p>{(period === 'medium' ? !data.analyzed : data.reports === 0) ? '可用資料不足，這次未產生新計畫。' :
              '這次沒有符合' + t.name + '條件的股票。'}</p>
            <button type="button" className="secondary-button" onClick={onTrackView}>查看{t.name}追蹤</button>
          </div>
        )}
      </>}
    </div>
  );
}
