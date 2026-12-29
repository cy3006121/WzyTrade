'use client';

import {useMemo,useState,useSyncExternalStore} from 'react';
import type {horizons} from '@/lib/horizon-data';
import {latestFor,price} from '@/lib/analysis-tools';
import {
  account,chronological,ledgerKey,pauses,readLedger,sessionDates,validateChange,type Trade,
} from '@/lib/personal-ledger';
import {Directory,listings} from './listings';
import {Modal} from './interface';

const change=ledgerKey+':change';
function subscribe(notify:()=>void){
  function changed(e:StorageEvent){if(e.key===null||e.key===ledgerKey)notify()}
  window.addEventListener('storage',changed);
  window.addEventListener(change,notify);
  return ()=>{window.removeEventListener('storage',changed);window.removeEventListener(change,notify)};
}
function snapshot(){
  try{return localStorage.getItem(ledgerKey)}catch{return undefined}
}

type Edit={row?:Trade;remove?:boolean;initial:string|null};
const money=(n:number|null)=>n===null?'—':(n<0?'−':'')+price(Math.abs(n));
const shares=(n:number)=>n.toLocaleString('en-US',{maximumFractionDigits:8});
const side=(row:Trade)=>row.side==='buy'?'買入':'賣出';
function summary(row:Trade){
  return row.date+' · '+row.ticker+' '+side(row)+' '+shares(row.quantity)+' 股 × '+price(row.price);
}

export function PersonalPortfolio({models}:{models:typeof horizons}){
  const raw=useSyncExternalStore(subscribe,snapshot,()=>null);
  const rows=useMemo(()=>raw===undefined?null:readLedger(raw),[raw]);
  const [edit,setEdit]=useState<Edit|null>(null);
  const [error,setError]=useState('');
  const [ticker,choose]=useState('');
  const [result,setResult]=useState('');
  const dates=sessionDates(models.short);
  const {holdings,marketValue,unrealized,realized,cost}=useMemo(()=>
    account(rows??[],models.short,ticker=>latestFor(models,{ticker,period:'short'})?.close??null),[rows,models]);

  function open(row?:Trade,remove=false){
    if(raw===undefined||!rows)return;
    setError('');
    setResult('');
    choose(row?.ticker??'');
    setEdit({row,remove,initial:raw});
  }
  function save(fields?:FormData){
    if(!edit||!rows||edit.initial!==snapshot()){
      setError('帳本已在其他分頁更動，請關閉後重新確認。');
      return;
    }
    const id=edit.row?.id??rows.reduce((n,t)=>Math.max(n,t.id),0)+1;
    const next=rows.filter(t=>t.id!==id);
    if(fields){
      if(!ticker)return setError('請先選擇成交股票。');
      next.push({id,ticker,date:String(fields.get('date')),side:fields.get('side') as Trade['side'],
        quantity:Number(fields.get('quantity')),price:Number(fields.get('price')),fee:Number(fields.get('fee'))});
    }
    const problem=validateChange(rows,next,models.short,id);
    if(problem)return setError(problem);
    try{
      localStorage.setItem(ledgerKey,JSON.stringify(next));
    }catch{return setError('本機儲存空間不足或無權寫入。此次變更未儲存。')}
    window.dispatchEvent(new Event(change));
    setEdit(null);
    setResult(edit.remove?'已刪除紀錄':edit.row?'已更新紀錄':'已新增紀錄');
  }

  return <>
    <div className="wp-row">
      <p>手動記錄美元成交，僅保存在此瀏覽器。未連結券商，不會送出委託。</p>
      <button type="button" className="wp-button primary" onClick={()=>open()} disabled={!rows}>＋ 新增成交</button>
    </div>
    {result&&<p role="status">{result}</p>}
    {!rows?<p role="alert" className="wp-warning">{raw===undefined?'瀏覽器停用本機儲存。':'帳本格式無法讀取，原始內容保留。'} 無法編輯帳本。</p>:<>
      <dl className="wp-totals">
        <div><dt>持股成本</dt><dd>{money(cost)}</dd></div>
        <div><dt>參考市值</dt><dd>{money(marketValue)}</dd></div>
        <div><dt>未實現損益</dt><dd>{money(unrealized)}</dd></div>
        <div><dt>已實現損益</dt><dd>{money(realized)}</dd></div>
      </dl>
      <p>取 {models.short.asOf} 短期模型的收盤參考價。採移動平均成本，計入手續費，未納入稅金、股息及匯差。同日依輸入順序計算。</p>
      {marketValue===null&&<p className="wp-warning" role="status">部分持股缺少參考價或無法確認股數，相關總計暫不顯示。</p>}
      <div className="wp-grid">{holdings.map(h=>
        <article className="wp-card" key={h.ticker}>
          <div className="wp-row"><a className="wp-symbol" href={'#analysis/'+h.ticker+'/short'}>{h.ticker} ↗</a>
            {!('paused' in h)&&<b>{h.quantity?shares(h.quantity)+' 股':'已出清'}</b>}</div>
          {'paused' in h?<p className="wp-warning">{pauses[h.paused]}</p>:<>
            <dl className="wp-values">
              <div><dt>均價</dt><dd>{money(h.quantity?h.cost/h.quantity:null)}</dd></div>
              <div><dt>參考價</dt><dd>{money(h.reference)}</dd></div>
              <div><dt>市值</dt><dd>{money(h.marketValue)}</dd></div>
              <div><dt>成本</dt><dd>{money(h.cost)}</dd></div>
              <div><dt>未實現</dt><dd>{money(h.unrealized)}</dd></div>
              <div><dt>已實現</dt><dd>{money(h.realized)}</dd></div>
            </dl>
            {h.ratio!==1&&h.quantity>0&&<small>已按拆併股生效日調整股數及均價。下方保留原始成交內容。</small>}
          </>}
        </article>
      )}</div>
      <h2>成交紀錄 · {rows.length}</h2>
      {!rows.length&&<p className="wp-empty">尚無成交。新增買入後，就能依最新可用的收盤參考價追蹤損益。</p>}
      {chronological(rows).reverse().map(row=><div key={row.id} className="wp-line wp-row">
        <div><strong>{summary(row)}</strong><p>手續費 {price(row.fee)}</p></div>
        <div className="wp-actions">
          <button className="wp-button" type="button" onClick={()=>open(row)}>編輯</button>
          <button className="wp-button" type="button" onClick={()=>open(row,true)}>刪除</button>
        </div>
      </div>)}
    </>}
    <p><a href="#portfolio/sim">切換至獨立的模擬帳本 →</a></p>
    {edit&&<Modal title={edit.remove?'刪除此筆成交？':edit.row?'編輯成交':'新增成交'} label="本機帳本" onClose={()=>setEdit(null)} wide>
      <div className="wp-desk wp-edit">
        {edit.remove&&edit.row?<><p>{summary(edit.row)}</p><p>刪除後將重算全部交易，無法復原。</p>
          <div className="wp-actions"><button className="wp-button" onClick={()=>setEdit(null)}>取消</button>
            <button className="wp-button primary" onClick={()=>save()}>確認刪除</button></div>
        </>:<form onSubmit={event=>{event.preventDefault();save(new FormData(event.currentTarget))}}>
          <h3>{ticker?'已選擇 '+ticker:'請先選擇股票'}</h3>
          <Directory selected={listings.find(s=>s.ticker===ticker)??{ticker:'',name:'',exchange:'',sector:''}} onChoose={s=>choose(s.ticker)}/>
          <div className="wp-fields">
            <label>成交日（美東）<input name="date" type="date" required min={dates[0]} max={models.short.asOf} defaultValue={edit.row?.date??models.short.asOf}/></label>
            <label>交易方向<select name="side" defaultValue={edit.row?.side}>
              <option value="buy">買入</option><option value="sell">賣出</option></select></label>
            <label>成交股數<input name="quantity" type="number" inputMode="decimal" step="0.00000001" min="0.00000001" required defaultValue={edit.row?.quantity}/></label>
            <label>成交單價<input name="price" type="number" inputMode="decimal" min="0.0001" step="0.0001" required defaultValue={edit.row?.price}/></label>
            <label>手續費<input name="fee" type="number" inputMode="decimal" min="0" step="0.0001" required defaultValue={edit.row?.fee??0}/></label>
          </div>
          <p>可選擇 {dates[0]} 至 {models.short.asOf} 的交易日。跨日股數需有完整拆併股資料才能核算。僅支援現股，無法放空。</p>
          <div className="wp-actions"><button type="button" className="wp-button" onClick={()=>setEdit(null)}>取消</button>
            <button className="wp-button primary" type="submit">儲存成交</button></div>
        </form>}
        {error&&<p role="alert" className="wp-warning">{error}</p>}
      </div>
    </Modal>}
  </>;
}
