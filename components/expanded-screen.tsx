'use client';
import { useMemo, useRef, useState } from 'react';
import { FileUp, Download } from 'lucide-react';
import { analyzeStock } from '@/lib/desk-ux';
import { downloadCsv } from '@/lib/export-csv';
import { equities, histories, tickers, percent, points, type Ticker } from '@/lib/market';
import { runScreen } from '@/lib/wzy-screen';
import list from '@/lib/watch-scope.json';

type Result = ReturnType<typeof runScreen>;
const demo = (names: Ticker[]) => [
  ['date','ticker','open','high','low','close','volume'],
  ...names.flatMap(t=>histories[t].slice(-100).map(b=>[b.date,t,b.open,b.high,b.low,b.close,b.volume])),
];
const rowsPerPage = 20;
const inDemo = (t:string): t is Ticker => Object.hasOwn(equities,t);

export function ExpandedScreen({initial}:{initial:string}){
  const example = useMemo(()=>runScreen(demo(tickers).map(r=>r.join(',')).join('\n'),list.symbols,list.dates),[]);
  const input=useRef<HTMLInputElement>(null);
  const [local,replace]=useState<Result|null>(null);
  const [busy,load]=useState(false), [fault,report]=useState('');
  const [query,search]=useState(initial), [limit,more]=useState(rowsPerPage);
  const [view,show]=useState('all');
  const result=local||example;
  const lookup=new Map(result.rows.map(r=>[r.ticker,r]));
  const codes=[...lookup.keys(), ...list.symbols.filter(t=>!lookup.has(t))];
  const q=query.trim().toUpperCase();
  const match=codes.filter(t=>{
    const row=lookup.get(t);
    if(view==='pass' && (!row||row.reason) || view==='ready' && !row || view==='missing' && row)return false;
    return t.includes(q) || (inDemo(t) && equities[t].name.toUpperCase().includes(q));
  });
  const count=result.rows.filter(r=>!r.reason).length;
  function update(data:Result|null){
    replace(data);show(data&&data.rows.length?'ready':'all');search('');more(rowsPerPage);report('');
  }
  async function importCsv(file:File){
    load(true);report('');
    try {
      if(file.size>12*1024*1024)throw Error('檔案超過 12 MB，請只保留最近 100 個交易日。');
      const data=runScreen(await file.text(),list.symbols,list.dates);
      if(!data.day)throw Error('找不到名單內的股票。請下載代號清單核對格式。');
      update(data);
    } catch(e){report((e instanceof Error?e.message:'無法讀取 CSV。')+' 下方保留原有資料。')}
    finally{load(false)}
  }
  return <div className="panel as-screen wz-screen">
    <div className="as-top">
      <div><div className="as-title">{local?'匯入日線':'模擬日線'} · {result.day}</div>
      <p className="as-hint">名單 {codes.length} 檔　可計算 {result.rows.length} 檔　{result.rows.length?'通過 '+count+' 檔':'資料不足，未篩選'}</p></div>
      <div className="as-intro-actions">
        {local&&<button className="secondary-button" disabled={busy} onClick={()=>update(null)}>清除匯入</button>}
        <input hidden ref={input} type="file" accept=".csv,text/csv" aria-label="選擇日線 CSV" onChange={e=>{
          const f=e.currentTarget.files?.[0];e.currentTarget.value='';if(f)void importCsv(f);
        }}/>
        <button className="as-primary" disabled={busy} onClick={()=>input.current?.click()}><FileUp size={16}/>{busy?'讀取中…':'匯入日線 CSV'}</button>
      </div>
    </div>
    {fault&&<p role="alert" className="as-callout">{fault}</p>}
    {local?<p className="as-hint" role="status">已切換為本機資料，未混入模擬行情。缺少完整 100 日資料 {local.incomplete} 檔，名單外略過 {local.ignored} 檔。離開初篩頁即清除。</p>:
      <p className="as-hint">內建 {tickers.length} 檔模擬行情，其餘股票可匯入資料初篩。試試 <button onClick={()=>{search('NOK');show('all')}}>NOK</button> 或 <button onClick={()=>{search('CRWV');show('all')}}>CRWV</button>。初篩結果不會加入模型排名或歷史戰績。</p>}
    <details><summary>篩選條件、CSV 格式與下載</summary>
      <p className="as-hint">以檔案內名單股票的最新交易日為準，逐檔檢查連續 100 個交易日。收盤價至少 5 美元、20 日平均成交額至少 2,500 萬美元，且 14 日平均真實波幅（ATR）占收盤價 0.5% 至 10% 才通過。通過者優先，依 20 日漲跌幅排序。</p>
      <p className="as-hint">請用美元計價、拆股調整方式一致的日線。交易日曆涵蓋 {list.dates[0]} 至 {list.dates.at(-1)}。使用 YYYY-MM-DD、UTF-8、逗號分隔，最多 12 MB、15 萬筆。檔案只在此頁讀取，不會上傳。</p>
      <code>date,ticker,open,high,low,close,volume</code>
      <div className="as-intro-actions"><button className="secondary-button" onClick={()=>downloadCsv('WzyTrade-sample.csv',demo(['NOK','CRWV']))}><Download size={15}/>模擬範例 CSV</button>
      <button className="secondary-button" onClick={()=>downloadCsv('WzyTrade-universe.csv',[['ticker'],...list.symbols.map(t=>[t])])}><Download size={15}/>617 檔代號</button></div>
    </details>
    <div className="as-tools">
      <label>搜尋代號<input type="search" value={query} placeholder="輸入股票代號" maxLength={48} onChange={e=>{search(e.target.value);more(rowsPerPage)}}/></label>
      <label>顯示範圍<select value={view} onChange={e=>{show(e.target.value);more(rowsPerPage)}}>
       <option value="all">全部名單（{codes.length}）</option><option value="ready">可計算（{lookup.size}）</option>
       <option value="pass">通過初篩（{count}）</option><option value="missing">待補日線（{codes.length-lookup.size}）</option>
      </select></label>
      <span role="status">符合 {match.length} 檔</span>
    </div>
    <div className="as-scroll"><table className="as-table as-ranking"><thead><tr>
      <th>股票</th><th>初篩結果</th><th>20 日漲跌</th><th>收盤價</th><th>日均成交額（百萬美元）</th><th>ATR 占比</th>
    </tr></thead><tbody>
      {match.slice(0,limit).map(t=>{const r=lookup.get(t);return <tr key={t}>
       <th>{!local&&inDemo(t)?<button aria-label={'模擬分析 '+t} onClick={()=>analyzeStock(t)}>{t}<small>{equities[t].name}</small></button>:t}</th>
       <td className={'as-status '+(r&&!r.reason?'gain':'muted')}>{r?r.reason||'通過':'待補日線'}</td>
       <td className={r?(r.momentum>0?'gain':r.momentum<0?'loss':''):''}>{r?percent(r.momentum):'—'}</td>
       <td>{r?'$'+points(r.close):'—'}</td><td>{r?points(r.amount/1e6):'—'}</td><td>{r?r.atrPct.toFixed(2)+'%':'—'}</td>
      </tr>})}
    </tbody></table></div>
    {!match.length&&<div className="as-empty">此範圍沒有符合的代號。<button onClick={()=>{search('');show('all')}}>顯示全部</button></div>}
    {match.length>limit&&<button className="secondary-button" onClick={()=>more(limit+rowsPerPage)}>再顯示 {Math.min(rowsPerPage,match.length-limit)} 檔</button>}
  </div>
}
