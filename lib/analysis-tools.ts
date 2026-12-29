import scope from './watch-scope.json';
import type {Forecast, Period} from './horizon-data';

type Model = Record<Period, {days:number; asOf:string; rows:Record<string, Forecast[]>}>;
type Selection = {ticker:string; period:Period};
export type Reminder = Selection & {after:string|null; condition:'update'|'positive'|'negative'};
export type SavedPlan = Selection & {asOf:string; close:number; levels:NonNullable<Forecast['plan']>};
export type Tools = {pinned:string[]; recent:string[]; reminders:Reminder[]; plans:SavedPlan[]};

const tickers = new Set(scope.symbols);
const sessions = new Map(scope.dates.map((day, index) => [day, index]));
const isTicker = (s:unknown):s is string => typeof s === 'string' && tickers.has(s);
const validSelection = (x:Selection) => isTicker(x?.ticker) && ['short','medium','long'].includes(x.period);
const validPrice = (n:number) => Number.isFinite(n) && n > 0 && n <= Number.MAX_SAFE_INTEGER;
const selected = (x:Selection) => x.ticker + '/' + x.period;
export const planId = (x:SavedPlan) => selected(x) + '/' + x.asOf;
export const sameSelection = (a:Selection, b:Selection) => selected(a) === selected(b);

function cleanTickers(list:unknown) {
  return Array.isArray(list) ? [...new Set(list.filter(isTicker))] : [];
}

function cleanReminder(r:Reminder):Reminder|null {
  if (!validSelection(r) || !['update','positive','negative'].includes(r.condition) ||
      !(sessions.has(r.after ?? '') || (r.after === null && r.condition === 'update'))) return null;
  return {ticker:r.ticker, period:r.period, after:r.after, condition:r.condition};
}

function cleanPlan(p:SavedPlan):SavedPlan|null {
  if (!validSelection(p) || !sessions.has(p.asOf) || !validPrice(p.close) || !p.levels) return null;
  const {ticker,period,asOf,close} = p;
  const {stop,buyLow,buyHigh,tp1,tp2} = p.levels;
  const prices = [stop,buyLow,buyHigh,tp1,tp2];
  if (!prices.every((price,i) => validPrice(price) && (!i || prices[i-1] < price))) return null;
  return {ticker,period,asOf,close,levels:{stop,buyLow,buyHigh,tp1,tp2}};
}

function unique<T>(list:unknown, clean:(item:T)=>T|null, id:(item:T)=>string) {
  const items = new Map<string,T>();
  if (Array.isArray(list)) for (const value of list) {
    const item = clean(value);
    if (item && !items.has(id(item))) items.set(id(item),item);
  }
  return Array.from(items.values());
}

export function readTools(raw:string|null, legacy=false):Tools {
  let state:Partial<Tools> = {};
  try { state = JSON.parse(raw || '{}') ?? {}; } catch {}
  // The demo can supply symbols only. Its prices, dates and notifications are unrelated.
  return {
    pinned:cleanTickers(state.pinned),
    recent:cleanTickers(state.recent).slice(0,8),
    reminders:legacy ? [] : unique<Reminder>(state.reminders,cleanReminder,selected),
    plans:legacy ? [] : unique<SavedPlan>(state.plans,cleanPlan,planId),
  };
}

export function visit(tools:Tools, ticker:string):Tools {
  if (!isTicker(ticker) || tools.recent[0] === ticker) return tools;
  return {...tools,recent:[ticker,...tools.recent.filter(t=>t !== ticker)].slice(0,8)};
}

export function togglePin(tools:Tools,ticker:string):Tools {
  if (!isTicker(ticker)) return tools;
  const pinned = tools.pinned.includes(ticker)
    ? tools.pinned.filter(t=>t !== ticker) : [ticker,...tools.pinned];
  return {...tools,pinned};
}

export function setReminder(tools:Tools, target:Selection, next:Reminder|null):Tools {
  if (next && (!sameSelection(next,target) || !cleanReminder(next))) return tools;
  const reminders = tools.reminders.filter(item=>!sameSelection(item,target));
  if (next) reminders.unshift(next);
  return {...tools,reminders};
}

export function togglePlan(tools:Tools, plan:SavedPlan):Tools {
  const next = cleanPlan(plan);
  if (!next) return tools;
  const plans = tools.plans.filter(p=>planId(p) !== planId(next));
  if (plans.length === tools.plans.length) plans.unshift(next);
  return {...tools,plans};
}

// A stale row at index 0 does not count as a new publication.
export function latestFor(models:Model, {ticker, period}:Selection) {
  const row = models[period].rows[ticker]?.[0];
  return row && row.asOf === models[period].asOf && Number.isFinite(row.prediction) ? row : null;
}

export function due(models:Model, reminder:Reminder):boolean {
  const row = latestFor(models,reminder);
  if (!row || (reminder.after && row.asOf <= reminder.after)) return false;
  if (reminder.condition === 'positive') return row.prediction > 0;
  if (reminder.condition === 'negative') return row.prediction < 0;
  return true;
}

export function planFor(models:Model, choice:Selection, forecast:Forecast|null):SavedPlan|null {
  if (!forecast || !validSelection(choice)) return null;
  // Resolve from the selected symbol, never reuse another tab's levels.
  const row = models[choice.period].rows[choice.ticker]?.find(item=>item === forecast);
  if (!row?.plan) return null;
  return cleanPlan({...choice,asOf:row.asOf,close:row.close,levels:row.plan});
}

// Published snapshots are sparse. We compare closes only, never infer an entry or settlement.
export function comparePlan(models:Model, p:SavedPlan):string {
  const series = models[p.period];
  const base = series.rows[p.ticker]?.find(item=>item.asOf === p.asOf);
  if (!base) return '已超出快照範圍，保留本機紀錄';
  if (base.close !== p.close) return '原收盤價基準已改變，暫停比對';
  const fields = ['stop','buyLow','buyHigh','tp1','tp2'] as const;
  if (fields.some(key=>base.plan?.[key] !== p.levels[key])) return '本機價位與原始快照不符，暫停比對';
  const now = latestFor(models,p);
  if (!now || now.asOf < p.asOf || !validPrice(now.close)) return '最新資料不足，暫停比對';
  if (now.asOf === p.asOf) return '等待下一期資料';
  const start = sessions.get(p.asOf), end = sessions.get(now.asOf);
  if (start === undefined || end === undefined) return '交易日曆不足，暫停比對';
  if (end-start > series.days) return '已超過 ' + series.days + ' 個交易日的觀察期';
  const {stop,buyLow,buyHigh,tp1,tp2} = p.levels;
  const close = now.close;
  const label = close <= stop ? '達停損線或以下' : close >= tp2 ? '達第二目標' :
    close >= tp1 ? '達第一目標' : close < buyLow ? '低於觀察區' :
    close <= buyHigh ? '在觀察區內' : '高於觀察區';
  return now.asOf + ' 收盤 $' + close.toFixed(2) + '，' + label;
}
