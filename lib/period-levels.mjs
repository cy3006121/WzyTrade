// Pure, descriptive plans. The caller supplies only completed sessions and
// keeps the original prices, report period and evidence fixed at publication.
const rules = {
  medium: {history: 150, average: 50, moves: 63, waitDays: 10, holdMonths: 6,
    minPull: 0.015, maxPull: 0.08, minWidth: 0.01, maxWidth: 0.03,
    minRisk: 0.06, maxRisk: 0.15, riskScale: 4, first: 1.5, second: 2.5},
  long: {history: 253, average: 200, moves: 252, waitDays: 20, holdMonths: 36,
    minPull: 0.03, maxPull: 0.12, minWidth: 0.02, maxWidth: 0.05,
    minRisk: 0.12, maxRisk: 0.28, riskScale: 7, first: 1.75, second: 3},
};
const financialLabels = new Set(['營收年增率', '營業利益率', '營業現金流占比']);
const day = 86400000;
const dateOK = s => typeof s === 'string' && /^\d{4}-\d\d-\d\d$/.test(s) &&
  Number.isFinite(Date.parse(s)) && new Date(s).toISOString().slice(0, 10) === s;
const adjacent = (a, b) => a < b && Date.parse(b) - Date.parse(a) <= 7 * day;
const positive = x => Number.isFinite(x) && x >= Number.EPSILON && x <= Number.MAX_SAFE_INTEGER;
const samePrice = (x, y) => positive(x) && Math.abs(x / y - 1) <= 1e-7;
const round = x => Math.round(100 * x) / 100;
const clamp = (x, low, high) => Math.max(low, Math.min(high, x));
const text = x => typeof x === 'string' && x.trim().length > 0;
const ordered = ({stop, buyLow, buyHigh, tp1, tp2}) => {
  const prices = [stop, buyLow, buyHigh, tp1, tp2];
  return prices.every((n, i) => positive(n) && (!i || prices[i - 1] < n));
};

// Daily close-to-close percentage volatility. Both periods use the same
// units, but different lookbacks, tolerances and risk multiples.
function levels(history, close, r) {
  const prices = history.map(row => row.close);
  const average = prices.slice(-r.average).reduce((s, v) => s + v, 0) / r.average;
  const window = prices.slice(-r.moves - 1);
  const moves = window.slice(1).map((x, i) => x / window[i] - 1);
  const mean = moves.reduce((s, v) => s + v, 0) / r.moves;
  const vol = Math.sqrt(moves.reduce((s, v) => s + (v - mean) ** 2, 0) / r.moves);
  if (!Number.isFinite(vol)) return null;

  // Anchor a pullback halfway toward the trailing average when it is below
  // spot. Bound the zone and distance to the stop so a single shock cannot
  // produce negative prices, and a quiet series cannot collapse the zone.
  const gap = Math.max(0, 1 - average / close);
  const width = clamp(vol * 0.75, r.minWidth, r.maxWidth);
  const pull = clamp(gap / 2 + vol, Math.max(r.minPull, width), r.maxPull);
  const buyLow = round(close * (1 - pull - width));
  const buyHigh = round(close * (1 - pull + width));
  const mid = (buyLow + buyHigh) / 2;
  const risk = clamp(vol * r.riskScale + gap / 4, r.minRisk, r.maxRisk);
  const stop = round(mid * (1 - risk));
  const tp1 = round(mid + (mid - stop) * r.first);
  const tp2 = round(mid + (mid - stop) * r.second);
  const pricesOut = {buyLow, buyHigh, tp1, tp2, stop};
  if (!ordered(pricesOut) || tp1 <= close) return null;
  return {...pricesOut, rr: round((tp1 - mid) / (mid - stop)), average, vol};
}

export function makePlan(analysis, period) {
  if (!analysis || (period !== 'medium' && period !== 'long')) return null;
  const r = rules[period], view = analysis[period];
  const {ticker, name, asOf, close, history, expectedDate, reportEnd} = analysis;
  if (!text(ticker) || !/^[A-Z][A-Z0-9]{0,5}(\.[A-Z0-9]{1,2})?$/.test(ticker) ||
    !dateOK(asOf) || expectedDate !== asOf || !positive(close) ||
    view?.state !== 'ready' || !Number.isFinite(view.score) || view.score < 55 || view.score > 100 ||
    !Array.isArray(view.metrics) || !view.metrics.length || !Array.isArray(view.risks) ||
    !text(view.summary) || !text(view.review) || !Array.isArray(history) || history.length < r.history) return null;
  const recent = Array.from(history.slice(-r.history));
  if (recent.some((row, i) => !dateOK(row?.date) || !positive(row.close) ||
    (i && !adjacent(recent[i-1].date, row.date))) ||
    recent.at(-1).date !== asOf || recent.at(-1).close !== close) return null;

  const currentReport = dateOK(reportEnd) && reportEnd < asOf && Date.parse(asOf) - Date.parse(reportEnd) <= 550 * day;
  const metrics = view.metrics.filter(m => text(m?.label) && text(m.value) && Number.isFinite(m.score));
  const evidence = period === 'long' ? metrics.filter(m => financialLabels.has(m.label)) : metrics.slice(0, 2);
  if (!evidence.length || (period === 'long' && (!currentReport || new Set(evidence.map(m => m.label)).size < 2))) return null;

  const result = levels(recent, close, r);
  if (!result) return null;
  const {average, vol, ...targets} = result;
  const reasons = [
    evidence.map(m => m.label + ' ' + m.value).join('，') + '。',
    '進場區參考 ' + r.average + ' 日均價 ' + average.toFixed(2) + ' 美元，以及近 ' + r.moves +
      ' 個交易日的漲跌幅標準差 ' + (vol * 100).toFixed(2) + '%。',
    '從進場區中點算起，兩個目標與中點的距離約為停損距離的 ' + r.first + ' 倍和 ' + r.second + ' 倍。',
  ];
  const risks = [...view.risks.filter(text), '若開盤跳空跌破停損價，損失可能超過試算。'];
  return {ticker, name: text(name) ? name : ticker, period, asOf, close, score: view.score,
    summary: view.summary, risks, reasons, ...targets, waitDays: r.waitDays, holdMonths: r.holdMonths,
    review: view.review, reportEnd: period === 'long' ? reportEnd : null};
}

// End-of-month anniversaries are clamped, so e.g. Aug 31 + 6 months is
// Feb 28/29. Expiration uses the first actual session on or after this day.
function anniversary(start, months) {
  const d = new Date(start), original = d.getUTCDate();
  d.setUTCMonth(d.getUTCMonth() + months + 1, 0);
  d.setUTCDate(Math.min(original, d.getUTCDate()));
  return d.toISOString().slice(0, 10);
}
const validBar = b => b && [b.open, b.high, b.low, b.close, b.volume].every(positive)
  && b.low <= Math.min(b.open, b.close) && b.high >= Math.max(b.open, b.close);
const unavailable = () => ({status: 'UNAVAILABLE', asOf: null, entryDate: null, entryPrice: null,
  exitDate: null, exitPrice: null, returnPct: null, deadline: null, waitLeft: null, last: null});

// bars ascend, days descend. Iterate the exchange calendar, never infer an
// order from an incomplete bar sequence or replay on a changed split basis.
export function followPlan(plan, bars, days) {
  if (!plan || !ordered(plan) || !positive(plan.close) || !dateOK(plan.asOf) ||
    !Number.isSafeInteger(plan.waitDays) || plan.waitDays < 1 ||
    !Number.isSafeInteger(plan.holdMonths) || plan.holdMonths < 1 || plan.holdMonths > 36 ||
    !Array.isArray(bars) || !Array.isArray(days)) return unavailable();
  const start = days.indexOf(plan.asOf);
  let cursor = bars.findIndex(b => b?.date === plan.asOf);
  const base = bars[cursor];
  if (start < 0 || !samePrice(base?.close, plan.close) || bars[cursor - 1]?.date >= plan.asOf ||
    bars[cursor + 1]?.date <= plan.asOf || days[start + 1] >= plan.asOf) return unavailable();

  const state = {...unavailable(), status: 'PENDING', asOf: plan.asOf, waitLeft: plan.waitDays, last: base.close};
  const gain = price => round(100 * (price / state.entryPrice - 1));
  const exit = (status, price) => ({...state, status, exitDate: state.asOf, exitPrice: price, returnPct: gain(price)});
  for (let i = start - 1; i >= 0; i--) {
    const date = days[i], b = bars[++cursor];
    if (!dateOK(date) || !adjacent(state.asOf, date) || !validBar(b) || b.date !== date ||
      bars[cursor + 1]?.date === date || days[i - 1] === date) return unavailable();
    // An immutable archive may contain bars from successive vendor snapshots.
    // Compare the preceding close on the incoming basis before trusting a gap.
    if (b.previous_close !== undefined && !samePrice(b.previous_close, state.last)) return unavailable();
    state.asOf = date;
    state.last = b.close;
    const heldAtOpen = state.status === 'ACTIVE';
    if (!heldAtOpen) {
      if (b.low > plan.buyHigh || b.high < plan.buyLow) {
        if (--state.waitLeft === 0) return {...state, status: 'CANCELLED'};
        continue;
      }
      state.status = 'ACTIVE';
      state.waitLeft = 0;
      state.entryDate = date;
      state.entryPrice = clamp(b.open, plan.buyLow, plan.buyHigh);
      state.deadline = anniversary(date, plan.holdMonths);
    }

    // Stops precede all targets. A position carried overnight can gap down
    // through its stop. An intraday entry cannot be sold at the earlier open.
    if (b.low <= plan.stop) return exit('HIT_SL', heldAtOpen ? Math.min(b.open, plan.stop) : plan.stop);
    // No ordering of the day's highs/lows is observable after an intraday fill.
    if (heldAtOpen || b.open === state.entryPrice) {
      if (b.high >= plan.tp2) return exit('HIT_TP2', plan.tp2);
      if (b.high >= plan.tp1) return exit('HIT_TP1', plan.tp1);
    }
    if (date >= state.deadline) return exit('EXPIRED', b.close);
    state.returnPct = gain(b.close);
  }
  return state;
}
