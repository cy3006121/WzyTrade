import {
  barsAt,
  daysUntil,
  equities,
  featured,
  recapDates,
  round,
  type Ticker,
} from "./market";

export type TradePlan = {
  id: string;
  ticker: Ticker;
  date: string;
  lower: number;
  upper: number;
  tp1: number;
  tp2: number;
  stop: number;
};
export function tradePlan(ticker: Ticker, date: string): TradePlan {
  const equity = equities[ticker];
  const close = barsAt(ticker, date).at(-1)!.close;
  const [lower, upper, tp1, tp2, stop] = equity.plan.map((level) =>
    round((level * close) / equity.price),
  );
  return {
    id: date + ":" + ticker,
    ticker,
    date,
    lower,
    upper,
    tp1,
    tp2,
    stop,
  };
}
export function referencePrice(plan: TradePlan) {
  return (plan.lower + plan.upper) / 2;
}
export function riskReward(plan: TradePlan) {
  const reference = referencePrice(plan);
  return (plan.tp1 - reference) / (reference - plan.stop);
}
export type Status =
  | "等待進場"
  | "持有中"
  | "觸及止盈 TP1"
  | "觸及止盈 TP2"
  | "未進場作廢"
  | "觸及止損"
  | "15日到期結算";
export type Position = {
  plan: TradePlan;
  status: Status;
  remaining: number;
  elapsed: number;
  entry: number | null;
  entryDate: string | null;
  endDate: string | null;
  price: number;
  pnl: number | null;
  holdingDays: number;
};
export function positionAt(plan: TradePlan, asOf: string): Position {
  const bars = barsAt(plan.ticker, asOf);
  let entry: number | null = null, entryDate: string | null = null, endDate: string | null = null;
  let price = bars.at(-1)!.close;
  let status: Status = "等待進場";
  let elapsed = 0, waiting = 0, holdingDays = 0;
  for (const bar of bars.filter(b => b.date > plan.date)) {
    elapsed++;
    if (entry === null) {
      waiting++;
      if (bar.low >= plan.lower && bar.low <= plan.upper) {
        entry = Math.min(bar.open, plan.upper);
        entryDate = bar.date;
        status = "持有中";
      } else if (waiting === 3) {
        status = "未進場作廢"; endDate = bar.date; price = bar.close; break;
      } else continue;
    }
    holdingDays++;
    if (bar.low <= plan.stop) { price = plan.stop; status = "觸及止損"; }
    else if (bar.high >= plan.tp2) { price = plan.tp2; status = "觸及止盈 TP2"; }
    else if (bar.high >= plan.tp1) { price = plan.tp1; status = "觸及止盈 TP1"; }
    else if (holdingDays === 15) { price = bar.close; status = "15日到期結算"; }
    if (status !== "持有中") { endDate = bar.date; break; }
  }
  return { plan, status, remaining:endDate ? 0 : entry === null ? 3-waiting : 15-holdingDays,
    elapsed, entry, entryDate, endDate, price, pnl:entry === null ? null : (price/entry-1)*100, holdingDays };
}
const exampleDates: [Ticker, string][] = [
  ["AMD", "2026-11-16"],
  ["LLY", "2026-11-13"],
  ["GOOGL", "2026-11-18"],
  ["MSFT", "2026-11-16"],
  ["META", "2026-10-16"],
  ["LLY", "2026-11-02"],
  ["NVDA", "2026-10-27"],
  ["LLY", "2026-10-23"],
  ["NVDA", "2026-10-30"],
  ["MSFT", "2026-10-29"],
  ["MSFT", "2026-10-30"],
  ["AMD", "2026-11-02"],
];
export const examples = exampleDates.map(([symbol, date]) =>
  tradePlan(symbol, date),
);
export const availableSignals = recapDates.flatMap((date) =>
  featured[date].map((symbol) => tradePlan(symbol, date)),
);
export function validSavedIds(input: unknown): string[] {
  if (!Array.isArray(input)) return [];
  const known = new Set(availableSignals.map((s) => s.id));
  return [
    ...new Set(
      input.filter(
        (id): id is string => typeof id === "string" && known.has(id),
      ),
    ),
  ];
}
export function positionsAt(date: string, saved: string[]) {
  const plans = [
    ...examples,
    ...availableSignals.filter((s) => saved.includes(s.id)),
  ];
  return plans
    .filter((plan) => plan.date <= date)
    .sort((a, b) => b.date.localeCompare(a.date))
    .map((plan) => positionAt(plan, date));
}
export function performance(positions: Position[], date: string) {
  const closed = positions.filter(
    (p) =>
      p.endDate &&
      p.pnl !== null &&
      daysUntil(p.endDate, date) >= 0 &&
      daysUntil(p.endDate, date) < 30,
  );
  const total = closed.length;
  return {
    total,
    wins: closed.filter((p) => p.pnl! > 0).length,
    winRate: total
      ? (closed.filter((p) => p.pnl! > 0).length / total) * 100
      : null,
    average: total ? closed.reduce((n, p) => n + p.pnl!, 0) / total : null,
    holding: total
      ? closed.reduce((n, p) => n + p.holdingDays, 0) / total
      : null,
  };
}
