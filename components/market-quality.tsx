'use client';
import {useState,useEffect} from 'react';
import {Activity,ArrowUpRight,ChevronDown,Grid2X2} from 'lucide-react';
import {useHeatmapModel,type Official} from './use-official';
import type {Period} from '@/lib/horizon-data';
import {marketStatus,marketTime} from '@/lib/live-feed';
import {clock} from '@/lib/session-clock';
import archive from '@/lib/market-trends.json';
import listings from '@/lib/listings.json';
import {currentTicker} from '@/lib/issuer';
import './market-quality.css';

const sectors=archive.series.slice(2);
const pct=(n:number|null)=>n===null?'—':(n>0?'+':'')+n.toFixed(2)+'%';
const lag=(n:number)=>n<60?n+' 秒':Math.floor(n/60)+' 分鐘';
const term={short:'短期',medium:'中期',long:'長期'};
const level=(count:number)=>count===617?'完整':count>=611?'少量缺漏':count>=587?'部分異常':'有限參考';

export function MarketQuality({feed}:{feed:Official}){
  const tape=feed.tape.data,ops=feed.health.data;
  const latest=feed.model.data;
  const compact=feed.trend.data;
  const versionDate=[latest?.asOf,compact?.asOf].filter(Boolean).sort().at(-1);
  const state=clock();
  const quality=tape?.quality;
  const count=tape?.groups.all.count??0;
  const alerts=[];
  if(feed.tape.phase==='unavailable')alerts.push(tape?'連線失敗，目前使用快取':'未取得市場行情');
  if(tape&&marketStatus(tape).outdated)alerts.push('行情日期或發布時間落後');
  if(tape&&!quality?.stale&&marketStatus(tape).oldTrades)alerts.push('最早一筆成交距今已超過 15 分鐘');
  if(count>0&&count<617)alerts.push('缺 '+(617-count)+' 檔行情');
  if(quality?.stale)alerts.push('彙整時有 '+quality.stale+' 檔成交超過 15 分鐘');
  if(state.state==='盤中'&&(quality?.unchangedCycles??0)>=2)alerts.push('連續多輪未變，請核對來源');
  if(quality?.weakSectors.length)alerts.push('產業覆蓋率不足');
  if(ops?.market?.status==='failed'||ops?.close?.status==='failed')alerts.push('有作業失敗，沿用上次成功版本');
  if(versionDate&&versionDate<state.expected)alerts.push('等待收盤推論');
  if(feed.rows[0].day<state.expected)alerts.push('等待盤後統計');
  return <details className="wq-health">
    <summary><Activity size={16}/><b>資料品質</b><span className={alerts.length?'wq-warn':''}>{alerts[0]??(count?level(count):'等待資料')}</span><ChevronDown size={16}/></summary>
    <div className="wq-strip">
      <div><span>當日涵蓋</span><strong>{count?count+' / 617':'—'}</strong></div>
      <div><span>更新延遲中位數</span><strong>{quality?lag(quality.p50Sec):'未提供'}</strong></div>
      <div><span>第 95 百分位</span><strong>{quality?lag(quality.p95Sec):'未提供'}</strong></div>
    </div>
    <p>延遲分布以行情彙整當下的最後交易時間計算，收盤後停止累計。成交稀疏或停牌也可能使報價較舊。</p>
    {alerts.length>0&&<p className="wq-warn" role="status">{alerts.join(' · ')}</p>}
    {quality&&<>
      <p>五分鐘內 {quality.fresh} 檔 · 五至十五分鐘 {quality.delayed} 檔 · 超過十五分鐘 {quality.stale} 檔</p>
      {([['缺漏',quality.missing],['延遲',quality.delayedSymbols],['過期',quality.staleSymbols]] as const).map(([label,items])=>
        items.length>0&&<details key={label}><summary>{label} {items.length} 檔</summary>
          <div className="wq-list">{items.map(ticker=><a key={ticker} href={'#analysis/'+ticker}>{ticker}</a>)}</div>
        </details>)}
    </>}
    <dl>{(['short','medium','long'] as const).map(key=><div key={key}>
      <dt>{term[key]}模型</dt><dd>{versionDate??'等待資料'} · {compact?.asOf===versionDate&&compact?compact.counts[key]:latest?.horizons[key].count??'—'} 檔</dd>
    </div>)}
    <div><dt>盤後結算統計</dt><dd>{feed.rows[0].day}</dd></div>
    {(['market','close'] as const).map(name=>{
      const item=ops?.[name]; if(!item)return null;
      return <div key={name}><dt>{name==='market'?'行情':'推論'}作業</dt>
        <dd>{item.asOf} · {marketTime(item.checkedAt)} ET · {{ok:'成功',degraded:'部分完成',failed:'失敗'}[item.status]} · {item.attempts} 次 {item.reason}</dd>
      </div>;
    })}</dl>
    {(!ops||feed.health.phase==='unavailable')&&<p>目前無法核對後端健康紀錄。上方日期來自實際收到的公開檔案。</p>}
    <a className="wq-link" href="#performance">查看模型效能與樣本外驗證 <ArrowUpRight size={15}/></a>
  </details>;
}

function shade(n:number|null){
  if(n===null||n===0)return '#222d3e';
  const amount=Math.min(1,Math.abs(n)/3);
  return n>0?'rgba(11, 134, 101,'+(.28+amount*.6)+')':'rgba(175, 55, 72,'+(.26+amount*.6)+')';
}

export function MarketMap({feed}:{feed:Official}){
  const [view,setView]=useState<'sector'|Period>('sector');
  const [filter,select]=useState('');
  const [search,query]=useState('');
  const [limit,more]=useState(60);
  const data=feed.tape.data;
  const latest=feed.trend.data;
  const currentDoc=feed.model.data;
  const outdated=!!latest&&(!currentDoc||currentDoc.asOf<latest.asOf||
    currentDoc.asOf===latest.asOf&&(currentDoc.revision??0)<(latest.revision??0));
  const detail=useHeatmapModel(view!=='sector'&&(!currentDoc||outdated),feed.health);
  const doc=outdated?detail.data:currentDoc??detail.data;
  useEffect(()=>more(60),[filter,search,view]);
  const stocks=listings.filter(s=>(filter===''||s.sector===filter)&&
    (s.ticker+' '+s.name).toUpperCase().includes(currentTicker(search.trim())));
  const current=view==='sector'?null:doc?.horizons[view];
  const ranked=stocks.map(s=>({...s,score:current?.rows[s.ticker]?.[0].prediction??null}))
    .sort((a,b)=>(b.score??-Infinity)-(a.score??-Infinity)||a.ticker.localeCompare(b.ticker));
  return <article className="panel wm-box wq-map">
    <div className="as-top"><h3 className="as-title"><Grid2X2 size={18}/>市場熱力圖</h3><small>{(view==='sector'?data:doc)?.asOf??'等待資料'} 美東</small></div>
    <div className="wq-tabs" role="group" aria-label="熱力圖內容">
      <button aria-pressed={view==='sector'} onClick={()=>setView('sector')}>產業漲跌</button>
      {(['short','medium','long'] as const).map(k=><button key={k} aria-pressed={view===k} onClick={()=>setView(k)}>{term[k]}預測</button>)}
    </div>
    {view==='sector'?data?<>
      <div className="wq-grid">{sectors.map(({id,name})=>{
        const item=data.groups[id],weak=item.count/item.total<.9;
        return <button key={id} style={{background:shade(item.changePct)}} onClick={()=>{query('');select(name);setView('short')}}>
          <span>{name}</span><strong>{pct(item.changePct)}</strong><small>{item.count} / {item.total} 檔{weak?' · 缺漏':''}</small>
        </button>;
      })}</div>
      <p>產業為當日相對前收等權漲跌。點選區塊查看該產業的個股預測。</p>
    </>:<p>目前無有效的單日行情。可切換至下方歷史走勢。</p>:<>
      <div className="wq-tools"><select aria-label="熱力圖產業" value={filter} onChange={e=>select(e.target.value)}>
        <option value="">全部產業</option>{sectors.map(s=><option key={s.id} value={s.name}>{s.name}</option>)}
      </select><input aria-label="熱力圖搜尋" placeholder="搜尋代號或公司" value={search} onChange={e=>query(e.target.value)}/></div>
      <p>共 {ranked.length} 檔 · 收盤後 {current?.days??'—'} 個交易日相對 SPY 的預測差，單位為百分點。灰色代表零或資料不足。</p>
      {current?<><div className="wq-grid wq-stock">{ranked.slice(0,limit).map(row=>
        <a key={row.ticker} href={'#analysis/'+row.ticker+'/'+view} title={row.name} style={{background:shade(row.score)}}>
          <span>{row.ticker}</span><b>{row.score===null?'缺資料':(row.score>0?'+':'')+row.score.toFixed(2)}</b>
        </a>)}</div>
        {ranked.length>limit&&<button className="secondary-button" onClick={()=>more(limit+60)}>顯示更多 · {limit} / {ranked.length}</button>}
        {!ranked.length&&<p>此篩選未找到股票。</p>}</>:<p>{detail.phase==='loading'?'正在讀取模型…':'暫無可用推論，請稍後再試。'}</p>}
    </>}
  </article>;
}
