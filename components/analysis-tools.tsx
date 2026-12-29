'use client';

import {useEffect, useMemo, useState, useSyncExternalStore} from 'react';
import {Bell, BookmarkCheck, History, Star, Target} from 'lucide-react';
import {Modal} from './interface';
import type {horizons,Forecast,Period} from '@/lib/horizon-data';
import {
  adjustPlan, comparePlan, createToolsStore, due, latestFor, markRead, observeDirections, planFor, planId, planRatio, price, reminderDay,
  readTools, sameSelection, setReminder, togglePin, togglePlan, toolsKey, visit,
  type Reminder, type SavedPlan, type Tools,
} from '@/lib/analysis-tools';

const changed = toolsKey + ':changed';
const store = createToolsStore(()=>window.localStorage);
function subscribe(notify:()=>void) {
  function storage(e:StorageEvent) { if (e.key === toolsKey || e.key === null) notify(); }
  window.addEventListener('storage',storage);
  window.addEventListener(changed,notify);
  return () => {
    window.removeEventListener('storage',storage);
    window.removeEventListener(changed,notify);
  };
}
export function update(edit:(tools:Tools)=>Tools) {
  if (store.update(edit)) window.dispatchEvent(new Event(changed));
}
export const toolsTemporary=store.isTemporary;
export function migrateTools(){
  if(store.snapshot()===null)update(tools=>tools);
}
export function useTools() {
  const raw = useSyncExternalStore(subscribe,store.snapshot,()=>null);
  return useMemo(()=>readTools(raw),[raw]);
}

export function rememberAnalysis(ticker:string) {
  update(tools=>visit(tools,ticker));
}

export function AnalysisShortcuts({ticker,onSelect}:{ticker:string; onSelect:(symbol:string)=>void}) {
  const {pinned,recent} = useTools();
  useEffect(migrateTools,[]);
  const saved = pinned.includes(ticker);
  function chip(t:string, label:string) {
    return <button key={t} type="button" aria-label={label + ' ' + t} aria-current={t===ticker || undefined}
      onClick={()=>onSelect(t)}>{t}</button>;
  }
  function clearRecent() {
    update(s=>({...s,recent:[]}));
    try { localStorage.removeItem('wzy:last-quote'); } catch {}
  }
  return <div className="wa-shortcuts">
    <button type="button" className="wa-pin" aria-pressed={saved} onClick={()=>update(s=>togglePin(s,ticker))}>
      <Star size={16} fill={saved?'currentColor':'none'}/>{saved?'取消收藏':'收藏'} {ticker}
    </button>
    {!!pinned.length && <div role="group" aria-label="收藏股票">
      <span>收藏</span>{pinned.map(t=>chip(t,'查看收藏'))}
    </div>}
    {!!recent.length && <div role="group" aria-label="最近查詢">
      <span><History size={15}/>最近查詢</span>{recent.map(t=>chip(t,'重新查詢'))}
      <button type="button" className="wa-clear" onClick={clearRecent}>清除紀錄</button>
    </div>}
    {store.isTemporary() && <p role="status">此瀏覽器無法存取儲存空間，收藏、紀錄與追蹤僅保留至頁面重新載入。</p>}
  </div>;
}

export const terms = {short:'短期', medium:'中期', long:'長期'};
export const rules = {update:'有新預測',positive:'預測轉正',negative:'預測轉負'};
const identity = (s:{ticker:string; period:Period}) => s.ticker + ' · ' + terms[s.period];
type Models=typeof horizons;

export function ReadStatus({item,horizons}:{item:Reminder;horizons:Models}) {
  if (due(horizons,item)) return <>
    <strong role="status">{reminderDay(horizons,item)} 符合條件</strong>
    <button type="button" onClick={()=>update(s=>markRead(s,horizons,item))}>標為已讀</button>
  </>;
  return item.readThrough ? <p role="status">已讀至 {item.readThrough}</p> : null;
}

export function Levels({plan}:{plan:SavedPlan}) {
  const {buyLow,buyHigh,stop,tp1,tp2} = plan.levels;
  return <dl className="wa-levels">
    <div><dt>買入觀察區</dt><dd>{price(buyLow)} – {price(buyHigh)}</dd></div>
    <div><dt>停損參考</dt><dd>{price(stop)}</dd></div>
    <div><dt>第一目標</dt><dd>{price(tp1)}</dd></div>
    <div><dt>第二目標</dt><dd>{price(tp2)}</dd></div>
  </dl>;
}

export function TrackedLevels({plan,models}:{plan:SavedPlan;models:Models}){
  const series=models[plan.period];
  const ratio=planRatio(series,plan);
  return <>
    <p>{comparePlan(models,plan)}</p>
    {ratio!==null&&ratio!==1?<><small>以下為拆併股後等值價位，原始計畫保持不變。</small>
      <Levels plan={adjustPlan(plan,ratio)}/><details><summary>查看原始計畫</summary><Levels plan={plan}/></details>
    </>:<><small>建立日原始價位</small><Levels plan={plan}/></>}
  </>;
}

type ActionsProps = {
  models:typeof horizons;
  ticker:string;
  period:Period;
  forecast:Forecast|null;
  archived?:boolean;
  onSelect:(ticker:string,period:Period)=>void;
};

export function AnalysisActions({ticker,period,forecast,archived,onSelect,models:horizons}:ActionsProps) {
  const choice = {ticker,period};
  const {reminders,plans} = useTools();
  useEffect(()=>{
    if(horizons.short.sessions&&reminders.length)
      update(s=>observeDirections(s,horizons));
  },[horizons,reminders]);
  const [panel,show] = useState<'reminder'|'plan'|'list'|null>(null);
  const close = () => show(null);
  const current = latestFor(horizons,choice);
  const reminder = reminders.find(r=>sameSelection(r,choice));
  const signals = reminders.filter(r=>due(horizons,r));
  const plan = planFor(horizons,choice,forecast);
  const tracked = plan && plans.some(p=>planId(plan)===planId(p));
  const heading = identity(choice);
  const asOf = horizons[period].asOf;
  function configure(condition:Reminder['condition']) {
    update(s=>setReminder(s,choice,{...choice,condition,after:asOf||null}));
    close();
  }
  function remove(item:Reminder) { update(s=>setReminder(s,item,null)); }
  function revisit(item:Reminder|SavedPlan) {
    close();
    onSelect(item.ticker,item.period);
  }

  return <div className="wa-actions" role="group" aria-label={heading + ' 追蹤工具'}>
    <button type="button" aria-haspopup="dialog" data-active={!!reminder} onClick={()=>show('reminder')}>
      <Bell size={16}/>{reminder?'已設提醒':'個股提醒'}
    </button>
    <button type="button" aria-haspopup="dialog" data-active={!!tracked} onClick={()=>show('plan')}>
      <Target size={16}/>{tracked?'已追蹤計畫':'波段計畫'}
    </button>
    <button type="button" aria-haspopup="dialog" data-active={!!signals.length} onClick={()=>show('list')}>
      <BookmarkCheck size={16}/>本機追蹤 {reminders.length+plans.length}
      {!!signals.length && <strong role="status">{signals.length} 則新提醒</strong>}
    </button>

    {panel==='reminder' && <Modal title="個股提醒" label={heading} onClose={close}>
      <div className="wa-editor">
        {reminder && <div className="wa-record">
          <b>{rules[reminder.condition]}時提醒{reminder.after && ' · 基準日 '+reminder.after}</b>
          <ReadStatus item={reminder} horizons={horizons}/>
          <button type="button" onClick={()=>{ remove(reminder); close(); }}>取消提醒</button>
        </div>}
        {archived || (forecast && forecast.asOf !== asOf)
          ? <><p>目前檢視歷史資料。提醒須從最新一期開始比對。</p>
            <button type="button" onClick={()=>{close();onSelect(ticker,period);}}>查看最新一期</button></>
          : <>
            <p>{asOf ? '以 '+asOf+' 為基準日。' : '本期尚無資料。'}
              開啟正式頁面時比對已發布的推論。只在頁內提醒，不會背景推播或讀取外部圖表報價。</p>
            <div className="wa-buttons">
              <button type="button" onClick={()=>configure('update')}>{reminder?'重新設定':'設定'}新預測提醒</button>
              {current && current.prediction<=0 && <button type="button" onClick={()=>configure('positive')}>預測轉正時提醒</button>}
              {current && current.prediction>=0 && <button type="button" onClick={()=>configure('negative')}>預測轉負時提醒</button>}
            </div>
            {current && <p>正負方向依模型預測的相對 SPY 超額報酬判定。轉向提醒已讀後，需在後續快照中看到預測離開該方向再轉回，才會再次提醒。每檔股票的每個期間可保留一項提醒。</p>}
          </>}
      </div>
    </Modal>}

    {panel==='plan' && <Modal title="波段計畫" label={heading} onClose={close}>
      <div className="wa-editor">
        {plan ? <>
          <b>{plan.asOf} 參考價 {price(plan.close)} · 觀察 {horizons[period].days} 個交易日</b>
          <Levels plan={plan}/>
          {forecast&&forecast.volatility*Math.sqrt(horizons[period].days/252)>=25&&
            <p className="wp-warning">本期預估波幅已達 25% 上限。實際波動可能高於計畫所示。</p>}
          <p>風控價位四捨五入至美分，模型預測落後 SPY 時也能觀察。加入後會保留當日價位，供你比對後續快照。此功能不會下單或推算盤中成交。</p>
          <details>
            <summary>價位如何計算？</summary>
            <p>將年化波動率乘以 √({horizons[period].days} / 252)，限制在 1% 至 25%。以收盤價乘上此比率得到波幅。觀察區從收盤價往下延伸半個波幅，停損線低 1.5 個波幅，兩個目標分別高 1 和 2 個波幅。</p>
          </details>
          <button type="button" onClick={()=>{ update(s=>togglePlan(s,plan)); close(); }}>
            {tracked?'取消追蹤':'加入本機追蹤'}
          </button>
        </> : <p>{forecast?'這筆預測沒有可用的風控價位。':'此期缺少模型結果，無法建立波段計畫。'}</p>}
      </div>
    </Modal>}

    {panel==='list' && <Modal title="本機追蹤" label="個股分析" onClose={close}>
      <div className="wa-editor">
        <p>以下比對各期間最新一期資料。波段計畫只比較盤後模型參考價與保存的價位，無法確認盤中觸價、成交或損益。</p>
        {!reminders.length && !plans.length && <p>尚無追蹤項目。可在個股分析頁設定提醒或加入波段計畫。</p>}
        {!!reminders.length && <h3>個股提醒 · {reminders.length}</h3>}
        {reminders.map(r=><div className="wa-record" key={identity(r)}>
          <b>{identity(r)} · {rules[r.condition]}</b>
          {r.after ? <p>基準日 {r.after}</p> : !r.readThrough && !signals.includes(r) && <p>等待首筆資料</p>}
          <ReadStatus item={r} horizons={horizons}/>
          <div className="wa-buttons">
            <button type="button" onClick={()=>revisit(r)}>查看最新分析</button>
            <button type="button" onClick={()=>remove(r)}>取消提醒</button>
          </div>
        </div>)}
        {!!plans.length && <h3>波段計畫 · {plans.length}</h3>}
        {plans.map(p=><div className="wa-record" key={planId(p)}>
          <b>{identity(p)} · {p.asOf}</b>
          <TrackedLevels plan={p} models={horizons}/>
          <div className="wa-buttons">
            <button type="button" onClick={()=>revisit(p)}>查看最新分析</button>
            <button type="button" onClick={()=>update(s=>togglePlan(s,p))}>取消追蹤</button>
          </div>
        </div>)}
      </div>
    </Modal>}
  </div>;
}
