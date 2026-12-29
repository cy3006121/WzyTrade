import scope from './watch-scope.json';
import type {Forecast, Period} from './horizon-data';

type Model = Record<Period, {days:number; asOf:string; sessions?:string[]; rows:Record<string, Forecast[]>}>;
type Selection = {ticker:string; period:Period};
export type Reminder = Selection & {after:string|null; condition:'update'|'positive'|'negative'; readThrough?:string;resetAt?:string};
export type SavedPlan = Selection & {asOf:string; close:number; levels:NonNullable<Forecast['plan']>};
export type Tools = {pinned:string[]; recent:string[]; reminders:Reminder[]; plans:SavedPlan[]};

const tickers = new Set(scope.symbols);
const sessions = new Map(scope.dates.map((day, index) => [day, index]));
const endOfArchive=scope.dates.at(-1)!;
function savedDay(day:string) {
  if(sessions.has(day)) return true;
  // Later publications can outlive the rolling calendar and must survive
  // offline reads. Actual day offsets always use confirmed exchange sessions.
  if(typeof day!=='string'||day<=endOfArchive||!/^\d{4}-\d\d-\d\d$/.test(day)) return false;
  const date=new Date(day);
  return date.getUTCDay()>0&&date.getUTCDay()<6&&date.toISOString().slice(0,10)===day;
}
const isTicker = (s:unknown):s is string => typeof s === 'string' && tickers.has(s);
const validSelection = (x:Selection) => isTicker(x?.ticker) && ['short','medium','long'].includes(x.period);
const validPrice = (n:number) => Number.isFinite(n) && n > 0 && n <= Number.MAX_SAFE_INTEGER;
const selected = (x:Selection) => x.ticker + '/' + x.period;
export const planId = (x:SavedPlan) => selected(x) + '/' + x.asOf;
export const sameSelection = (a:Selection, b:Selection) => selected(a) === selected(b);
export const price = (value:number) =>
  '$' + value.toLocaleString('en-US',{minimumFractionDigits:2,maximumFractionDigits:4});

function cleanTickers(list:unknown) {
  return Array.isArray(list) ? [...new Set(list.filter(isTicker))] : [];
}

function cleanReminder(r:Reminder):Reminder|null {
  if (!validSelection(r) || !['update','positive','negative'].includes(r.condition) ||
      !(savedDay(r.after ?? '') || (r.after === null && r.condition === 'update'))) return null;
  const result:Reminder = {ticker:r.ticker, period:r.period, after:r.after, condition:r.condition};
  if (r.readThrough && savedDay(r.readThrough) && (!r.after || r.readThrough>r.after))
    result.readThrough = r.readThrough;
  if (result.readThrough&&r.resetAt&&savedDay(r.resetAt)&&r.resetAt>result.readThrough)
    result.resetAt=r.resetAt;
  return result;
}

function cleanPlan(p:SavedPlan):SavedPlan|null {
  if (!validSelection(p) || !savedDay(p.asOf) || !validPrice(p.close) || !p.levels) return null;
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

export const toolsKey = 'wzy:analysis:tools:v1';

// A failed read must never cause a write of an empty state over saved data.
// Keep the last known state in memory for this tab until the next reload.
export function createToolsStore(storage:()=>Pick<Storage,'getItem'|'setItem'>) {
  let raw:string|null = null;
  let temporary = false;
  function snapshot() {
    if (!temporary) {
      try { raw = storage().getItem(toolsKey); } catch { temporary = true; }
    }
    return raw;
  }
  function update(edit:(tools:Tools)=>Tools) {
    const current = snapshot();
    let legacy = null;
    if (!temporary && current === null) {
      try { legacy = storage().getItem('as15:showcase:analysis'); } catch {}
    }
    const next = JSON.stringify(edit(readTools(current ?? legacy,current === null)));
    if (next === current) return false;
    if (!temporary) {
      try { storage().setItem(toolsKey,next); } catch { temporary = true; }
    }
    raw = next;
    return true;
  }
  return {snapshot,update,isTemporary:()=>temporary};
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
  const item = next && cleanReminder(next);
  if (next && (!item || !sameSelection(item,target))) return tools;
  const reminders = tools.reminders.filter(item=>!sameSelection(item,target));
  if (item) reminders.unshift(item);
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
  const {readThrough, condition, period, ticker} = reminder;
  if (readThrough && row.asOf <= readThrough) return false;
  if (condition === 'update') return true;
  const sign = condition === 'positive' ? 1 : -1;
  if (sign * row.prediction <= 0) return false;
  // After acknowledgement, another same-sign publication is not a reversal.
  // Require an observed intervening reset, never infer one from a missing month.
  return !readThrough || !!(reminder.resetAt&&reminder.resetAt>readThrough&&reminder.resetAt<row.asOf) ||
    models[period].rows[ticker].some(r =>
    r.asOf > readThrough && r.asOf < row.asOf && Number.isFinite(r.prediction) && sign * r.prediction <= 0);
}

// The public object rolls forward daily. Remember only the observation date
// needed to re-arm an acknowledged direction alert, never infer a missing sign.
export function observeDirections(tools:Tools,models:Model):Tools {
  const reminders=tools.reminders.map(r=>{
    if(!r.readThrough||r.resetAt||r.condition==='update') return r;
    const row=latestFor(models,r);
    if(!row||row.asOf<=r.readThrough) return r;
    return (r.condition==='positive'?row.prediction<=0:row.prediction>=0)?{...r,resetAt:row.asOf}:r;
  });
  return {...tools,reminders};
}

export function markRead(tools:Tools, models:Model, reminder:Reminder):Tools {
  const current = tools.reminders.find(item=>sameSelection(item,reminder));
  if (!current || current.after !== reminder.after || current.condition !== reminder.condition ||
      !due(models,current)) return tools;
  const readThrough = models[current.period].asOf;
  return {...tools,reminders:tools.reminders.map(item=>item===current ? {...item,readThrough,resetAt:undefined} : item)};
}

export function planFor(models:Model, choice:Selection, forecast:Forecast|null):SavedPlan|null {
  if (!forecast || !validSelection(choice)) return null;
  // Resolve from the selected symbol, never reuse another tab's levels.
  const row = models[choice.period].rows[choice.ticker]?.find(item=>item === forecast);
  if (!row?.plan||row.close===null) return null;
  return cleanPlan({...choice,asOf:row.asOf,close:row.close,levels:row.plan});
}

// Published snapshots are sparse. We compare closes only, never infer an entry or settlement.
export function comparePlan(models:Model, p:SavedPlan):string {
  const series = models[p.period];
  const base = series.rows[p.ticker]?.find(item=>item.asOf === p.asOf);
  if (!base && (p.asOf<=endOfArchive||!series.sessions)) return '已超出快照範圍，保留本機紀錄';
  if (base&&base.close !== p.close) return '原收盤價基準已改變，暫停比對';
  const fields = ['stop','buyLow','buyHigh','tp1','tp2'] as const;
  if (base&&fields.some(key=>base.plan?.[key] !== p.levels[key])) return '本機價位與原始快照不符，暫停比對';
  const now = latestFor(models,p);
  if (!now || now.asOf < p.asOf || now.close===null || !validPrice(now.close)) return '最新資料不足，暫停比對';
  if (now.asOf === p.asOf) return '等待下一期資料';
  const dates=series.sessions;
  if(dates&&p.asOf<dates[0]&&dates.length>series.days) return '已超過 ' + series.days + ' 個交易日的觀察期';
  const start = dates?.indexOf(p.asOf)??sessions.get(p.asOf), end = dates?.indexOf(now.asOf)??sessions.get(now.asOf);
  if(start===-1||end===-1) return '交易日曆不足，暫停比對';
  if (start === undefined || end === undefined) return '交易日曆不足，暫停比對';
  if (end-start > series.days) return '已超過 ' + series.days + ' 個交易日的觀察期';
  const {stop,buyLow,buyHigh,tp1,tp2} = p.levels;
  const close = now.close;
  const label = close <= stop ? '達停損線或以下' : close >= tp2 ? '達第二目標' :
    close >= tp1 ? '達第一目標' : close < buyLow ? '低於觀察區' :
    close <= buyHigh ? '在觀察區內' : '高於觀察區';
  return now.asOf + (dates?' 模型參考價 ':' 收盤 ') + price(close) + '，' + label;
}
