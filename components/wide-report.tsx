'use client';
import {useState} from 'react';
import {BarChart3,Layers3,Search} from 'lucide-react';
import {SectionHeading} from './interface';
import report from '@/lib/expanded-results.json';

const models=['ridge','heldout','momentum'] as const;
const names={ridge:'Ridge 模型',heldout:'跨產業留出',momentum:'20 日動能'};
const fmt=(n:number)=>n.toLocaleString('en-US');
const sign=(n:number,d=2)=> (n>0?'+':'')+n.toFixed(d);
const color=(n:number)=>n>0?'gain':n<0?'loss':'muted';
const sectors=[...report.industry].sort((a,b)=>b.heldout-a.heldout);
const all=Object.keys(report.coverage);
const coverage:Record<string,(string|number|null)[]>=report.coverage;
const without=sectors.filter(s=>s.heldout<=0).map(s=>s.name).join('、');

function Lookup(){
 const [q,change]=useState('NOK');
 const ticker=q.trim().toUpperCase().replace('-', '.');
 const c=Object.prototype.hasOwnProperty.call(coverage,ticker)?coverage[ticker]:null;
 return <article className="panel as-report">
  <div className="as-top"><h3 className="as-title"><Search size={18}/>查個股有沒有參與回測</h3><a className="wz-why" href="#lab/screen">匯入自己的行情做初篩</a></div>
  <div className="wz-lookup"><input type="search" aria-label="回測股票代號" maxLength={10} placeholder="輸入代號" autoComplete="off" autoCorrect="off" spellCheck={false} value={q} onChange={e=>change(e.target.value)}/>
  {(ticker&&!c?all.filter(t=>t.startsWith(ticker)).slice(0,5):['NOK','CRWV','WIT','VYLR']).map(t=><button className="wz-why" key={t} onClick={()=>change(t)}>{t}</button>)}</div>
  <p aria-live="polite">{c?<><strong>{ticker} · {c[4]}</strong>　自 {c[0]} 起共 {fmt(Number(c[1]))} 根有效日線。{c[2]?'首次評分日為 '+c[2]+'，共評分 '+fmt(Number(c[3]))+' 天。':ticker==='VYLR'?'不足連續 100 個交易日，無法計算特徵。':'評估期內股價未達 5 美元門檻，沒有評分。'}</>:ticker?'請輸入名單內的完整代號。':'輸入美股代號，或選擇上方例子。'}</p>
  <p>評分天數只計 2023 年起符合條件的訊號日。股票還需通過資金、相關性與風險限制，才可能成交。</p>
 </article>
}
export function WideReport(){
 const [fee,setFee]=useState<'10'|'20'>('10');
 const [index,select]=useState(0);
 const f=report.folds[index], avg=report.means[fee];
 return <section className="as-methods wz-study">
  <SectionHeading title="617 檔歷史回測" english="15 日波段研究" action={<a href="#validation" className="secondary-button">64 檔基準</a>}/>
  <p className="flow-intro">{report.start} 至 {report.end}　·　Yahoo Finance 真實日線　·　{fmt(report.bars)} 筆含 SPY　·　617 檔中有 {report.scored} 檔曾獲評分</p>
  <article className="panel as-report">
   <div className="as-top"><h3 className="as-title"><BarChart3 size={19}/>哪種方法表現較好？</h3>
   <div className="as-choice" role="group" aria-label="每邊交易成本">{(['10','20'] as const).map(k=><button key={k} aria-pressed={fee===k} onClick={()=>setFee(k)}>每邊 0.{k}%</button>)}</div></div>
   <p>2023 至 2025 年，每年以 10 萬美元重新開始。下列報酬為扣除成本後的年度算術平均，回撤取三年中最大的一次。</p>
   <div className="wz-metrics" aria-live="polite">{models.map(k=><div key={k}><span>{names[k]}</span><b className={color(avg[k].change)}>{sign(avg[k].change)}%</b><small>最大回撤 {avg[k].maxDD.toFixed(2)}%　·　{avg[k].closed} 筆結案</small></div>)}</div>
   <div className="as-callout"><b>保留原策略</b>　兩種交易成本下，20 日動能的平均報酬都較高。當模型只能從其他產業學習時，合併投組的平均報酬為負。這次研究未更換正式模型。</div>
   <div className="as-top wz-fold"><h3 className="as-title">逐年比較</h3><div className="as-choice" role="group" aria-label="選擇回測年度">{report.folds.map((x,i)=><button key={x.year} aria-pressed={i===index} onClick={()=>select(i)}>{x.year}{i===3?' 重播':''}</button>)}</div></div>
   <p aria-live="polite">{index===3?'2026 年屬已知歷史重播，不計入三年平均。':''}訓練結果截至 {f.trainThrough}。本期從 {f.start} 至 {f.end}，最後訊號日 {f.lastSignal}，共 {fmt(f.symbols)} 檔、{fmt(f.predictions)} 筆評分。</p>
   <div className="as-scroll"><table className="as-table"><thead><tr><th>方法</th><th>淨報酬</th><th>最大回撤</th><th>勝率</th><th>結案筆數</th><th>報酬減回撤（百分點）</th></tr></thead>
   <tbody>{models.map(k=>{const a=f.methods[fee][k];return <tr key={k}><th>{names[k]}</th><td className={color(a.change)}>{sign(a.change)}%</td><td>{a.maxDD.toFixed(2)}%</td><td>{a.win.toFixed(2)}%</td><td>{a.closed}</td><td className={color(a.utility)}>{sign(a.utility)}</td></tr>})}</tbody></table></div>
   <details><summary>三種方法如何比較？</summary><p>Ridge 是帶有正則化的線性模型。每年只使用結果已知的歷史樣本，重新標準化 41 個特徵，固定懲罰係數 4,000。跨產業測試輪流拿掉一個產業的訓練樣本，只預測被拿掉的產業，再合併為單一投組。當天的產業與市場特徵仍可使用。動能對照則按過去 20 日漲跌排序。</p>
   <p>三種方法都用相同風控和 15 日結算，每年最後 17 個交易日僅結算。成本切換套用同一批預測，獨立重跑成交和部位配置。訓練標籤成本固定每邊 0.10%。</p></details>
  </article>
  <Lookup/>
  <article className="panel as-report">
   <div className="as-top"><h3 className="as-title"><Layers3 size={19}/>沒學過這個產業，還能排對順序嗎？</h3></div>
   <p>2023 至 2025 年，{sectors.filter(s=>s.heldout>0).length} 個產業的留出相關係數為正。{without}為負。數值普遍接近零，排名能力有限。</p>
   <div className="as-scroll"><table className="as-table"><thead><tr><th>產業</th><th>名單</th><th>留出相關</th><th>完整模型</th><th>留出為正的年度</th><th>有效配對</th></tr></thead>
   <tbody>{sectors.map(s=><tr key={s.name}><th>{s.name}</th><td>{s.count}</td><td className={color(s.heldout)}>{sign(s.heldout,5)}</td><td className={color(s.ridge)}>{sign(s.ridge,5)}</td><td>{s.positiveYears} / 3</td><td>{fmt(s.pairs)}</td></tr>)}</tbody></table></div>
   <p>每日在同產業內比較模型評分與後續風險調整結果的排序，計算 Spearman 相關係數，再將三年的年度平均等權合併。數值介於 −1 和 +1。這張表衡量排序，固定使用驗證期資料，不隨上方年度或成本切換。</p>
   <details><summary>資料範圍與研究限制</summary><p>固定使用 617 個代號及現代產業分類，額外使用 SPY。未還原當年下市股票和所有分類變化，存在倖存者與選樣偏差。歷史日線採拆股調整，未計現金股息。資料中斷不補值，使用連續 100 日特徵，當日覆蓋至少 80%。舊基準維持原名單與 90% 門檻。</p><p>每個產業每日需至少 5 筆配對且排序有變化才計入。相鄰日期的交易可能重疊。正相關不保證獲利，歷史模擬僅供研究，不構成投資建議。</p></details>
  </article>
 </section>
}
