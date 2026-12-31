import scope from './watch-scope.json';
import {currentTicker} from './issuer';
import type {Forecast, Period} from './horizon-data';

export type Basis = {
  asOf:string;
  sessions?:string[];
  splits?:Record<string,{date:string;ratio:number}[]>;
  splitVerified?:string[];
  revision?:number;
  historyIncomplete?:boolean;
  historyDays?:string[];
};
type Model = Record<Period, Basis & {days:number; rows:Record<string, Forecast[]>}>;
type Selection = {ticker:string; period:Period};
export type Reminder = Selection & {after:string|null; condition:'update'|'positive'|'negative'; readThrough?:string;resetAt?:string;triggered?:string};
export type SavedPlan = Selection & {asOf:string; close:number; levels:NonNullable<Forecast['plan']>;revision?:number};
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
  return Array.isArray(list) ? [...new Set(list.map(v=>typeof v==='string'?currentTicker(v):v).filter(isTicker))] : [];
}

function cleanReminder(r:Reminder):Reminder|null {
  if (!validSelection(r) || !['update','positive','negative'].includes(r.condition) ||
      !(savedDay(r.after ?? '') || (r.after === null && r.condition === 'update'))) return null;
  const result:Reminder = {ticker:r.ticker, period:r.period, after:r.after, condition:r.condition};
  if (r.readThrough && savedDay(r.readThrough) && (!r.after || r.readThrough>r.after))
    result.readThrough = r.readThrough;
  if (result.readThrough&&r.resetAt&&savedDay(r.resetAt)&&r.resetAt>result.readThrough)
    result.resetAt=r.resetAt;
  if (r.triggered&&savedDay(r.triggered)&&r.triggered>(result.readThrough??r.after??''))
    result.triggered=r.triggered;
  return result;
}

function cleanPlan(p:SavedPlan):SavedPlan|null {
  if (!validSelection(p) || !savedDay(p.asOf) || !validPrice(p.close) || !p.levels) return null;
  const {ticker,period,asOf,close} = p;
  const {stop,buyLow,buyHigh,tp1,tp2} = p.levels;
  const prices = [stop,buyLow,buyHigh,tp1,tp2];
  if (!prices.every((price,i) => validPrice(price) && (!i || prices[i-1] < price))) return null;
  const revision=typeof p.revision==='number'&&Number.isSafeInteger(p.revision)&&p.revision>=0?p.revision:null;
  return {ticker,period,asOf,close,levels:{stop,buyLow,buyHigh,tp1,tp2},...(revision!==null?{revision}:{})};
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

export function rankedPlans(models:Model,period:Period){
  return Object.keys(models[period].rows).flatMap(ticker=>{
    const choice={ticker,period};
    const row=latestFor(models,choice);
    const plan=planFor(models,choice,row);
    if(!row||!plan)return [];
    // S4 models the net swing return. An equity upgrade alone must not
    // silently change P1's forecast, order or filters.
    const prediction=row.swing?.prediction??row.h1Prediction??row.prediction;
    return [{ticker,row:prediction===row.prediction?row:{...row,prediction},plan}];
  }).sort((a,b)=>b.row.prediction-a.row.prediction||a.ticker.localeCompare(b.ticker))
    .map((value,i)=>({...value,rank:i+1}));
}

// Replay observed publications in date order. A missed update still counts
// after the sign changes again. Never infer a reversal from absent data.
export function reminderDay(models:Model, reminder:Reminder):string|null {
  const {readThrough,condition,period,ticker,after,resetAt,triggered}=reminder;
  const series=models[period];
  const start=readThrough??after??'';
  if(start>=series.asOf)return null;
  const rows=(series.rows[ticker]??[]).filter(row=>row.asOf>start&&row.asOf<=series.asOf&&
    (row.asOf===series.asOf||row.asOf>endOfArchive)&&Number.isFinite(row.prediction));
  const pending=triggered&&triggered>start&&triggered<=series.asOf?triggered:'';
  if(condition==='update')return rows.reduce((last,row)=>row.asOf>last?row.asOf:last,pending)||null;
  if(pending)return pending;
  const sign=condition==='positive'?1:-1;
  let armed=!readThrough;
  for(const row of rows.sort((a,b)=>a.asOf.localeCompare(b.asOf))){
    if(sign*row.prediction<=0)armed=true;
    else if(armed||(resetAt&&resetAt>start&&resetAt<row.asOf))return row.asOf;
  }
  // Frozen research dates are sparse. They can corroborate an intervening
  // reset but do not independently trigger overdue notifications.
  const latest=latestFor(models,reminder);
  return latest&&readThrough&&sign*latest.prediction>0&&series.rows[ticker].some(row=>
    row.asOf>start&&row.asOf<series.asOf&&Number.isFinite(row.prediction)&&sign*row.prediction<=0)
    ?latest.asOf:null;
}

export function due(models:Model,reminder:Reminder) {
  return reminderDay(models,reminder)!==null;
}

export function observeDirections(tools:Tools,models:Model):Tools {
  const reminders=tools.reminders.map(r=>{
    const triggered=reminderDay(models,r);
    if(triggered)return triggered===r.triggered?r:{...r,triggered};
    if(r.condition==='update'||r.triggered)return r;
    if(!r.readThrough||r.resetAt)return r;
    const series=models[r.period];
    const reset=series.rows[r.ticker]?.find(row=>row.asOf>r.readThrough!&&row.asOf<=series.asOf&&
      Number.isFinite(row.prediction)&&(r.condition==='positive'?row.prediction<=0:row.prediction>=0));
    return reset?{...r,resetAt:reset.asOf}:r;
  });
  return {...tools,reminders};
}

export function markRead(tools:Tools, models:Model, reminder:Reminder):Tools {
  const current = tools.reminders.find(item=>sameSelection(item,reminder));
  if (!current || current.after !== reminder.after || current.condition !== reminder.condition ||
      current.readThrough!==reminder.readThrough ||
      !due(models,current)) return tools;
  const readThrough=reminderDay(models,current)!;
  return {...tools,reminders:tools.reminders.map(item=>item===current ? {...item,readThrough,resetAt:undefined,triggered:undefined} : item)};
}

export function planFor(models:Model, choice:Selection, forecast:Forecast|null):SavedPlan|null {
  if (!forecast || !validSelection(choice)) return null;
  // Resolve from the selected symbol, never reuse another tab's levels.
  const row = models[choice.period].rows[choice.ticker]?.find(item=>item === forecast);
  if (!row?.plan||row.close===null) return null;
  return cleanPlan({...choice,asOf:row.asOf,close:row.close,levels:row.plan,
    revision:row.asOf===models[choice.period].asOf?models[choice.period].revision:undefined});
}

// Ratio = new shares per old share. Trades made on the split date are
// already on the new basis. Missing coverage must never imply no split.
export function shareRatio(basis:Basis,ticker:string,from:string,to=basis.asOf):number|null {
  if(to<from||to>basis.asOf)return null;
  if(from===to)return 1;
  const {sessions:days,splits,splitVerified}=basis;
  if(!days?.includes(from)||!days.includes(to)||!splitVerified?.includes(ticker)||!splits)return null;
  let ratio=1;
  const seen=new Set<string>();
  for(const event of splits[ticker]??[]){
    if(!days.includes(event.date)||seen.has(event.date)||!validPrice(event.ratio))return null;
    seen.add(event.date);
    if(event.date>from&&event.date<=to)ratio*=event.ratio;
  }
  return validPrice(ratio)?ratio:null;
}

export function adjustPlan(p:SavedPlan,ratio:number):SavedPlan {
  const {stop,buyLow,buyHigh,tp1,tp2}=p.levels;
  return {...p,close:p.close/ratio,levels:{stop:stop/ratio,buyLow:buyLow/ratio,buyHigh:buyHigh/ratio,tp1:tp1/ratio,tp2:tp2/ratio}};
}

// The entire frozen archive uses prices already adjusted through its last
// session. Applying earlier actions again would double-adjust an old plan.
// Manual trades retain their actual fill-day basis and use shareRatio directly.
export function planRatio(basis:Basis,plan:SavedPlan){
  if(plan.asOf>basis.asOf)return null;
  if(basis.asOf<=endOfArchive)return 1;
  return shareRatio(basis,plan.ticker,plan.asOf<endOfArchive?endOfArchive:plan.asOf);
}

// Published snapshots are sparse. We compare closes only, never infer an entry or settlement.
export function comparePlan(models:Model, p:SavedPlan):string {
  const series = models[p.period];
  const base = series.rows[p.ticker]?.find(item=>item.asOf === p.asOf);
  if (!base && (p.asOf<=endOfArchive||!series.sessions)) return '已超出快照範圍，保留本機紀錄';
  if (base&&base.close !== p.close) return '原收盤價基準已改變，暫停比對';
  const fields = ['stop','buyLow','buyHigh','tp1','tp2'] as const;
  if (base&&fields.some(key=>base.plan?.[key] !== p.levels[key])) return '本機價位與原始快照不符，暫停比對';
  if(p.asOf===series.asOf&&p.revision!==undefined&&p.revision!==series.revision)return '推論版本已變更，暫停比對';
  const now = latestFor(models,p);
  if (!now || now.asOf < p.asOf || now.close===null || !validPrice(now.close)) return '最新資料不足，暫停比對';
  if (now.asOf === p.asOf) return '等待下一期資料';
  const dates=series.sessions;
  if(dates&&p.asOf<dates[0]&&dates.length>series.days) return '已超過 ' + series.days + ' 個交易日的觀察期';
  const start = dates?.indexOf(p.asOf)??sessions.get(p.asOf), end = dates?.indexOf(now.asOf)??sessions.get(now.asOf);
  if(start===-1||end===-1) return '交易日曆不足，暫停比對';
  if (start === undefined || end === undefined) return '交易日曆不足，暫停比對';
  if (end-start > series.days) return '已超過 ' + series.days + ' 個交易日的觀察期';
  // All frozen snapshots use one common historical basis. A frozen close
  // cannot be matched to a later live price without a verified adjustment.
  const ratio=planRatio(series,p);
  if(ratio===null)return now.asOf+' 拆併股基準未確認，暫停比對';
  const {stop,buyLow,buyHigh,tp1,tp2} = adjustPlan(p,ratio).levels;
  const close = now.close;
  const label = close <= stop ? '達停損線或以下' : close >= tp2 ? '達第二目標' :
    close >= tp1 ? '達第一目標' : close < buyLow ? '低於觀察區' :
    close <= buyHigh ? '在觀察區內' : '高於觀察區';
  return now.asOf + (dates?' 模型參考價 ':' 收盤 ') + price(close) + '，' + label+
    (ratio===1?'':'（每股已調整為 '+ratio+' 股）');
}
