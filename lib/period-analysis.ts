import { barsAt, equities, latestDate, randomGenerator, spyBars, tickers, type Ticker } from './market';
import { analyzeSymbol } from './period-horizons.mjs';
import { followPlan, makePlan, type Duration, type Plan } from './period-levels.mjs';

export function covers(ticker: string): ticker is Ticker {
  return tickers.some(t => t === ticker);
}

// Hypothetical FY data, generated independently of prices. Neither estimates nor issuer filings.
// Use the same cut-off for stock analysis and the long-horizon shortlist.
function annual(ticker: Ticker, asOf: string) {
  const y = Number(asOf.slice(0, 4));
  const year = String(asOf >= y + '-04-01' ? y - 1 : y - 2);
  const end = year + '-12-31';
  const filed = (Number(year) + 1) + '-04-01';
  const seed = Array.from(ticker + year).reduce((n, c) => Math.imul(n ^ c.charCodeAt(0), 16777619), 2166136261);
  const random = randomGenerator(seed);
  return {
    year, end, filed,
    revenueGrowth: random() * .38 - .1,
    operatingMargin: random() * .39 - .06,
    cashMargin: random() * .35 - .03,
  };
}

export function evaluateTicker(ticker: Ticker, asOf: string = latestDate, includeAnnual = true) {
  const bars = barsAt(ticker, asOf);
  const spy = spyBars.filter(b => b.date <= asOf);
  const last = bars.at(-1);
  if (!last || last.date !== asOf) throw Error('Missing simulation close');
  const close = last.close;
  const previous = bars.at(-2)?.close;
  const financials = includeAnnual ? annual(ticker, asOf) : null;
  return {
    ticker, name: equities[ticker].name, asOf, expectedDate: asOf,
    close, changePct: previous ? (close / previous - 1) * 100 : null,
    history: bars, reportEnd: financials?.end ?? null,
    ...analyzeSymbol({ ticker, bars, spy, financials }),
  };
}

// Simulate an immutable publication on a fixed session, using only information available by that day.
function issue(asOf: string) {
  const rows = tickers.map(t => evaluateTicker(t, asOf, false));
  const shortlist = rows.filter(r => r.long.state === 'ready')
    .sort((a,b) => b.long.score! - a.long.score! || a.ticker.localeCompare(b.ticker))
    .slice(0, 15)
    .map(r => evaluateTicker(r.ticker, asOf));
  const publish = (period: Duration, pool: typeof rows) => pool
    .map(r => makePlan(r, period)).filter((p): p is Plan => p !== null)
    .sort((a,b) => b.score - a.score || a.ticker.localeCompare(b.ticker))
    .slice(0, 3);
  return {
    asOf, expectedDate: asOf, candidates: tickers.length,
    analyzed: rows.filter(r => r.medium.state === 'ready').length,
    longReview: shortlist.length,
    reports: shortlist.filter(r => r.long.metrics.length >= 6).length,
    plans: [...publish('medium', rows), ...publish('long', shortlist)],
  };
}

export const planId = (p: Plan) => [p.period, p.ticker, p.asOf].join('/');
const days = spyBars.filter(b => b.date <= latestDate).map(b => b.date).reverse();
let today: ReturnType<typeof issue> | undefined, prior: ReturnType<typeof issue> | undefined;
export function currentIssue() {
  return today ??= issue(latestDate);
}
function progress(plan: Plan) {
  const bars = covers(plan.ticker) ? barsAt(plan.ticker, latestDate) : [];
  return { plan, progress: followPlan(plan, bars, days) };
}
export function replay(period: Duration) {
  // Fixed offset, not selected by historical returns. Never add replays to local watchlists.
  if (!days[30]) return [];
  prior ??= issue(days[30]);
  return prior.plans.filter(p => p.period === period).map(progress);
}
export function watched(ids: string[]) {
  const current = currentIssue();
  return { ...current, tracked: current.plans.filter(p => ids.includes(planId(p))).map(progress) };
}
