'use client';
import {useState} from 'react';
import { BarChart3, BookOpen, FlaskConical, ShieldCheck, Search, Layers3, RotateCcw, ChartNoAxesCombined } from 'lucide-react';
import {ExpandedScreen} from './expanded-screen';
import {MarketOverview} from './market-overview';
import {Modal,SectionHeading} from './interface';
import {SessionChart} from './charts';
import {analyzeStock} from '@/lib/desk-ux';
import {equities,latestDate,points,percent,signed,displayDate, type IndexQuote,type RecapDate,type Ticker} from '@/lib/market';
import {resetLocal} from '@/lib/showcase';
import study from '@/lib/study.json';
import evaluation from '@/lib/evaluation.json';
import snapshot from '@/lib/snapshot.json';
const experiment=evaluation.stockBlend;
const keys=['ridge','momentum','stable'] as const;
const names={ridge:'Ridge 迴歸',momentum:'20 日動能',blend:'雙因子排名',stable:'穩定性篩選'};
const colors=['#ffc160','#8bbafe','#5ad4bd'];
const positive=(v:number)=>v>0?'gain':v<0?'loss':'';
const bps=(v:number)=>signed(v);
const stat=(v:number)=>v.toFixed(2)+'%';
export function ProjectNotes({close}:{close:()=>void}){
 const [confirm,ask]=useState(false),[error,fail]=useState(false);
 return <Modal title="WzyTrade" label="量化研究作品" onClose={close}>
 <div className="as-notes">
  <p>從每天的市場變化，到一筆計畫如何結束，這個工作台把選股依據、進出場規則與驗證結果放在一起。</p>
  <h3>試一次完整流程</h3>
  <p>在<a onClick={close} href="#analysis">個股分析</a>查詢 617 檔股票、比較三期模型、收藏股票和追蹤計畫。在<a onClick={close} href="#analysis/sim">模擬試算</a>查看固定權重評分，或到<a onClick={close} href="#lab/screen">擴大初篩</a>匯入日線。<a onClick={close} href="#signals">模擬波段計畫</a>可試算股數、記錄成交與查看事件時間軸。</p>
  <h3>模型該不該升級？</h3>
  <p>在<a onClick={close} href="#lab">選股工具</a>點開個股的重訓結果，再到<a onClick={close} href="#validation/expanded">模型驗證</a>切換交易成本，檢查逐年報酬與最大回撤。也能打開<a href="./cases.html" target="_blank" rel="noopener noreferrer">工程案例集</a>，試試同一根日 K 的兩種可能走勢和排程重送。</p>
  <h3>技術與資料</h3>
  <p>首頁會自動讀取 617 檔的漲跌統計、產業走勢和盤後彙總。WzyTrade 自行訓練的三組 Ridge 模型以收盤後日線推論。斷線時保留已載入的資料及日期。交易日誌示例、持股及消息使用獨立模擬情境。訪客無法存取私人帳本或觸發選股排程。<a href="https://github.com/cy3006121/WzyTrade" target="_blank" rel="noreferrer">查看 GitHub 專案與研究方法</a>。</p>
  <p>TradingView 提供外部行情元件，會收到要顯示的股票代號，報價可能延遲。收藏、提醒與追蹤紀錄保存在瀏覽器。請勿在公用裝置輸入真實個資。所有內容僅供研究，不構成投資建議。</p>
  <div className="as-buttons">{!confirm?<button className="secondary-button" onClick={()=>ask(true)}><RotateCcw size={15}/>重設展示資料</button>:<>
  <p>這會清除本機的虛擬交易、日誌、追蹤與偏好設定，無法復原。</p>
  <button className="secondary-button" onClick={()=>ask(false)}>取消</button>
  <button className="secondary-button loss" onClick={()=>{try{resetLocal()}catch{fail(true)}}}>確認清除</button></>}{error&&<p role="alert">此瀏覽器不允許存取本機儲存空間。</p>}</div>
 </div></Modal>
}
export function WorkspaceIndex(){
 const [date,change]=useState<RecapDate>(latestDate),[q,set]=useState<IndexQuote|null>(null);
 return <>
 <div className="as-disclosure"><span><ShieldCheck size={16}/>模擬行情 · 僅供研究，不構成投資建議</span><a href="#validation/expanded"><FlaskConical size={15}/>模型驗證</a></div>
 <MarketOverview date={date} change={change} inspect={set}/>
 {date!==latestDate&&<p className="as-hint">日期僅切換本頁的指數和市場摘要。其他頁面以 {latestDate} 為模擬基準日。</p>}
 <article className="panel as-intro">
 <div><div className="as-title"><ChartNoAxesCombined size={18}/>選股策略研究</div><p>617 檔股票、11 個產業。把一整個產業從訓練資料拿掉，模型還能挑出表現較好的股票嗎？</p></div>
 <div className="as-intro-actions"><a className="secondary-button" href="#lab">試用選股工具</a><a className="as-primary" href="#validation/expanded">查看驗證結果</a></div>
 </article>
 {q&&<Modal wide title={q.name+' 分時走勢'} label="盤後市場" onClose={()=>set(null)}>
  <div className="dialog-subtitle">{q.full} · {displayDate(date)} ET · 模擬行情</div>
  <div className="quote-summary"><strong>{points(q.close)}</strong><span className={positive(q.pct)}>{signed(q.change)}（{percent(q.pct)}）</span></div>
  <SessionChart values={q.values} rising={q.pct>=0}/>
  <dl className="detail-facts">{[['前收',q.previous],['盤中最高',Math.max(...q.values)],['盤中最低',Math.min(...q.values)]].map(([t,v])=><div key={t}><dt>{t}</dt><dd>{points(+v)}</dd></div>)}</dl>
 </Modal>}
 </>
}
type StockRow=(typeof snapshot.screens)[number]['rows'][number]
type Fee='10'|'20';
export function Lab({expanded}:{expanded:boolean}){
 const [period,setDay]=useState(0),[query,search]=useState(''),[sector,filter]=useState(''),[eligible,limit]=useState(false);
 const [order,sort]=useState<'stable'|'blend'|'ridge'|'momentum'>('stable');
 const [explanation,explain]=useState(false);
 const [chosen,detail]=useState<StockRow|null>(null);
 const frame=snapshot.screens[period], sectors=[...new Set(frame.rows.map(r=>r.sector))].sort();
 const stable=order==='stable';
 const included=(r:StockRow)=>stable?r.consistent:order==='blend'?r.eligible:order==='ridge'?r.ridge>0:r.momentum>0;
 const score=(r:StockRow)=>order==='blend'?r.blendPct:order==='momentum'?r.momentumPct:r.ridgePct;
 const ordered=[...frame.rows].sort((a,b)=>Number(included(b))-Number(included(a))||score(b)-score(a)||a.ticker.localeCompare(b.ticker,'en'));
 const rows=ordered.filter(r=>(!sector||sector===r.sector)&&(!eligible||included(r))&&(r.ticker+' '+equities[r.ticker as Ticker].name).toUpperCase().includes(query.trim().toUpperCase()));
 const valid=frame.rows.filter(included).length;
 const base=frame.rows.filter(r=>r.ridge>0).length;
 const sample=snapshot.screens.findIndex(s=>s.rows.some(included));
 const reasons={stable:'先看 Ridge 預測為正的股票，再輪流拿掉 2020 至 2025 年其中一年重訓。六次都維持正值才保留，依原始 Ridge 排名排序。',blend:'Ridge 與 20 日動能的百分位各占一半。兩項原始值都大於零才通過。',ridge:'保留 Ridge 預測為正的股票，按當日百分位排序。',momentum:'保留過去 20 個交易日上漲的股票，按漲幅排序。'};
 function blocked(r:StockRow){
   if(order==='momentum')return '動能未通過';
   if(order==='blend'&&r.ridge<=0&&r.momentum<=0)return '兩項未通過';
   if(r.ridge<=0)return '原始分數非正';
   return stable?'方向不一致':'動能未通過';
 }
 return <section className="as-lab">
 <SectionHeading english="模擬市場" title="選股工具" action={<a href="#validation/expanded" className="secondary-button"><FlaskConical size={16}/>模型驗證</a>}/>
 <div className="as-top wz-mode"><div className="as-choice" role="group" aria-label="研究範圍">
  <button aria-pressed={!expanded} onClick={()=>{location.hash='lab'}}>模型排名 · 64</button>
  <button aria-pressed={expanded} onClick={()=>{location.hash='lab/screen'}}>擴大初篩 · 617</button>
 </div><button className="wz-why" onClick={()=>explain(true)}>64、66 和 617 檔有何不同？</button></div>
 {explanation&&<Modal title="研究範圍" label="股票名單與資料限制" onClose={()=>explain(false)}><div className="as-notes">
 <h3>64 檔用來比較策略</h3><p>最初的研究固定了 14 個產業類別的 64 檔股票，另用 SPY 衡量大盤。相同名單可以重跑每年的測試，也能公平比較不同策略。半導體、科技硬體、軟體與資安合計 21 檔，結果可能偏向科技股。</p>
 <h3>66 檔提供模擬試算</h3><p>NOK 與 CRWV 是另外加入的個股案例。你可以查看三種投資期間的分析，兩者未計入 64 檔的歷史報酬。</p>
 <h3>617 檔提供行情查詢、初篩與回測</h3><p>用自己的日線檢查股價、成交額及波動，或查看<a href="#validation/expanded" onClick={()=>explain(false)}>真實歷史回測</a>。這份固定名單包含 NOK、CRWV，未還原歷年上市及下市成分。</p>
 <p>所有排名僅供研究，不代表獲利機率。</p></div></Modal>}
 {expanded?<ExpandedScreen initial={query}/>:<>
 <p className="as-hint">固定 64 檔的模擬排名。要查 NOK、CRWV 或其他代號，請切換到<a href="#lab/screen">擴大初篩</a>。</p>
 <div className="panel as-screen">
  <div className="as-tools">
   <label>模擬交易日<select value={period} onChange={e=>setDay(+e.target.value)}>{snapshot.screens.map((s,i)=><option key={s.day} value={i}>{s.day} · {s.rows.filter(included).length} 檔通過</option>)}</select></label>
   <label>排序依據<select value={order} onChange={e=>sort(e.target.value as typeof order)}>{(['stable','ridge','momentum','blend'] as const).map(k=><option key={k} value={k}>{names[k]}</option>)}</select></label>
   <label>產業<select value={sector} onChange={e=>filter(e.target.value)}><option value="">全部產業</option>{sectors.map(s=><option key={s}>{s}</option>)}</select></label>
   <label>搜尋<input type="search" placeholder="代號或公司名稱" value={query} onChange={e=>search(e.target.value)}/></label>
  </div>
  <p className="as-hint">{reasons[order]}{stable&&'點選重訓次數可查看哪一年影響判斷。'}</p>
  <div className="as-summary"><label><input type="checkbox" checked={eligible} onChange={e=>limit(e.target.checked)}/>只看通過的股票</label><span role="status">顯示 {rows.length} 檔　{stable&&'原始正分 '+base+' 檔　'}股票池通過 {valid} / {frame.rows.length}</span></div>
  {!valid&&<div className="as-callout">當天沒有股票通過{names[order]}。{sample>=0&&<button onClick={()=>{setDay(sample);search('');filter('');limit(true)}}>查看 {snapshot.screens[sample].day} 的 {snapshot.screens[sample].rows.filter(included).length} 檔</button>}</div>}
  <div className="as-scroll"><table className="as-table as-ranking"><thead><tr><th>股票</th>{stable&&<th>重訓結果</th>}<th>篩選結果</th><th>模擬收盤</th><th>Ridge 百分位</th><th>20 日漲跌</th>{order==='blend'&&<th>雙因子分數</th>}<th>產業</th></tr></thead><tbody>
  {rows.map(r=><tr key={r.ticker}><th><button onClick={()=>analyzeStock(r.ticker)} aria-label={'分析 '+r.ticker}>{r.ticker}<small>{equities[r.ticker as Ticker].name}</small></button></th>
    {stable&&<td><button className="as-votes" aria-label={r.ticker+' 重訓結果，'+r.votes+' 次為正'} onClick={()=>detail(r)}><span aria-hidden="true">{r.directions.map((plus,i)=><i key={i} className={plus?'plus':''}/>)}</span>{r.votes} / 6</button></td>}
    <td className={'as-status '+(included(r)?'gain':'muted')}>{included(r)?'通過 · 第 '+(ordered.indexOf(r)+1)+' 名':blocked(r)}</td>
    <td>${points(r.close)}</td><td>{r.ridgePct.toFixed(1)}</td><td className={positive(r.momentum)}>{percent(100*r.momentum)}</td>
    {order==='blend'&&<td><div className="as-meter"><span style={{width:r.blendPct+'%'}}/>{r.blendPct.toFixed(1)}</div></td>}<td>{r.sector}</td></tr>)}
  </tbody></table></div>
  {!rows.length&&<div className="as-empty">此模型排名沒有符合的股票。<a className="wz-why" href="#lab/screen">查詢擴大名單</a>　<button onClick={()=>{search('');filter('');limit(false)}}>清除篩選</button></div>}
  <p className="as-hint">左右滑動可查看完整欄位。切換日期只更新這張排名表。點選代號可查看 {latestDate} 的模擬個股分析。</p>
 </div>
 {chosen&&<Modal title={chosen.ticker+' · 重訓結果'} label={frame.day+' 模擬收盤'} onClose={()=>detail(null)}>
  <div className="as-notes"><p>原始模型{chosen.ridge>0?'給出正分':'未給出正分'}，六次重訓中有 {chosen.votes} 次為正。{chosen.consistent?'這檔股票通過穩定性檢查。':'這檔股票未通過穩定性檢查。'}</p>
  <div className="as-omissions">{chosen.directions.map((x,i)=><div key={i}><span>移除 {2020+i} 年</span><strong className={x?'gain':'loss'}>{x?'正分':'零或負分'}</strong></div>)}</div>
  <p>每次重訓都會移除與指定年份重疊的特徵及結果資料。這六次測試共用部分樣本，只能反映方向是否穩定，無法推算上漲機率。</p></div>
 </Modal>}
 </>}
 </section>
}
function ResearchCurve({fee}:{fee:Fee}){
 const values=study.curve[fee];
 const [pos,point]=useState(values.length-1),a=values[pos];
 const x=(i:number)=>48+730*i/(values.length-1),y=(v:number)=>14+196*(12-v)/18;
 function inspect(e:React.PointerEvent<SVGSVGElement>){
  const box=e.currentTarget.getBoundingClientRect();
  const at=(((e.clientX-box.left)/box.width)*800-48)/730;
  point(Math.min(values.length-1,Math.max(0,Math.round(at*(values.length-1)))));
 }
 return <div className="as-curve">
   <div className="as-legend">{keys.map((k,j)=><span key={k}><i style={{background:colors[j]}}/>{names[k]} <b>{percent(a[k])}</b></span>)}</div>
   <svg viewBox="0 0 800 225" preserveAspectRatio="none" aria-label="三種策略的歷史模擬累計報酬" role="img" style={{touchAction:'pan-y',cursor:'crosshair'}} onPointerDown={inspect} onPointerMove={inspect}>
    {[-6,0,6,12].map(v=><g key={v}><text x="0" y={y(v)+5} fill="#a7b7ce" fontSize="16">{v}%</text><path d={'M48 '+y(v)+' H778'} stroke={v===0?'#677283':'#2b3543'} strokeDasharray="4 4"/></g>)}
    {keys.map((k,j)=><polyline points={values.map((r,i)=>x(i)+','+y(r[k])).join(' ')} key={k} fill="none" stroke={colors[j]} strokeWidth="2" strokeLinejoin="round" vectorEffect="non-scaling-stroke"/>)}
    <path d={'M'+x(pos)+' 10 V210'} stroke="#96a5b7" strokeDasharray="3 4"/>
    {keys.map((k,j)=><circle key={k} r="4.5" fill={colors[j]} cx={x(pos)} cy={y(a[k])} stroke="#101822" strokeWidth="1.5"/>)}
   </svg>
   <input aria-label="逐日查看回測報酬" type="range" min="0" max={values.length-1} value={pos} onChange={e=>point(Number(e.target.value))} aria-valuetext={a.day+' '+keys.map(k=>names[k]+' '+percent(a[k])).join('，')}/>
   <div className="as-summary"><span>2026/01/02</span><b>{a.day}</b><span>2026/12/18</span></div>
 </div>
}
export function Methods(){
 const [fee,choose]=useState<Fee>('10');
 const results=study.gate.costs[fee==='10'?0:1],observed=study.replay2026.byFee[fee],audit=experiment.audit;
 const old=experiment.gate.costs[fee==='10'?0:1];
 const metrics=results.byStrategy;
 return <section className="as-methods">
  <SectionHeading title="64 檔基準驗證" english="歷史研究" action={<a href="#validation/expanded" className="secondary-button"><BarChart3 size={15}/>617 檔回測</a>}/>
  <p className="flow-intro">拿掉任何一年的訓練資料，原本看好的股票還會入選嗎？「穩定性篩選」只保留原始 Ridge 和每次重訓都給出正分的標的，其他交易與風控規則相同。</p>
  <div className="panel as-report">
   <div className="as-top"><h3 className="as-title"><BarChart3 size={19}/>逐年驗證 · 2023–2025</h3>
   <div className="as-choice" role="group" aria-label="每邊費率">{(['10','20'] as const).map(k=><button key={k} aria-pressed={fee===k} onClick={()=>choose(k)}>{k==='10'?'每邊 0.10%':'每邊 0.20%'}</button>)}</div></div>
   <p>每年重新訓練，從 10 萬美元開始模擬。表格以年度報酬率減去最大回撤幅度計分，單位為百分點，愈高愈好。切換成本會同步更新下方的歷史重播。</p>
   <div className="as-scroll"><table className="as-table"><thead><tr><th>評分方式</th><th>2023</th><th>2024</th><th>2025</th><th>三年平均</th><th>最差年度回撤</th></tr></thead><tbody>
    {keys.map(k=><tr key={k}><th>{names[k]}</th>{study.folds.map(f=><td key={f.year} className={positive(f.byFee[fee][k].utility)}>{bps(f.byFee[fee][k].utility)}</td>)}<td className={positive(metrics[k].mean)}><b>{bps(metrics[k].mean)}</b></td><td>{stat(metrics[k].worstDD)}</td></tr>)}
   </tbody></table></div>
   <div className="as-callout" aria-live="polite"><b>維持原策略</b>　篩選後的最差年度回撤從 {stat(metrics.ridge.worstDD)} 降至 {stat(metrics.stable.worstDD)}，但三年平均仍低於 20 日動能，且沒有一年同時領先兩項基準。這項篩選僅供研究。</div>
   <details><summary>多少訊號經得起逐年重訓？</summary>
    <p>每天每檔股票計一次，先看原始分數為正的訊號，再檢查移除各年度後是否仍為正分。通過後仍須符合產業、風險與資金限制，才有機會進場。</p>
    <div className="as-scroll"><table className="as-table"><thead><tr><th>年份</th><th>移除年度數</th><th>原始正分</th><th>保留</th><th>保留比例</th></tr></thead><tbody>{study.folds.map(f=><tr key={f.year}><th>{f.year}</th><td>{f.training.length-1}</td><td>{f.positive.toLocaleString('en-US')}</td><td>{f.retained.toLocaleString('en-US')}</td><td>{stat(100*f.retained/f.positive)}</td></tr>)}</tbody></table></div>
   </details>
   <details><summary>如何降低過擬合風險？</summary>
    <p>以 64 檔股票和 SPY 的 100 日行情建立 41 項特徵。每次拿掉一整個訓練年，凡是特徵或結果與該年重疊的樣本都剔除，並以當次剩餘樣本重新估計平均值與標準差。驗證年開始前，須已能取得完整的 17 個交易日結果。</p>
    <p>設定先固定，不依歷史成績改動門檻。兩種費率都須每年有成交、至少兩年同時領先兩項基準、三年平均領先且最差回撤不超過任一基準。即使通過，仍需前瞻驗證。已知歷史成績與固定股票名單都可能造成選擇偏差。</p>
    <p>共 {audit.coverage.sessions.toLocaleString('en-US')} 個交易日，{audit.coverage.barCount.toLocaleString('en-US')} 根歷史日線。22 組模型經 Python 與 JavaScript 交叉核對 {study.comparisons.toLocaleString('en-US')} 次，所有預測正負方向相符。本輪使用與前次雙因子研究相同的資料。更早期的訓練檔指紋不同，舊報告的 24 項基準數值在報告精度下吻合。</p>
   </details>
   <details><summary>先前的雙因子排名結果</summary>
    <p>Ridge 和 20 日動能各占一半，兩項原始值都為正才保留。這次切換的費率下，三年平均分數為 {bps(old.byStrategy.blend.mean)}，最差年度回撤 {stat(old.byStrategy.blend.worstDD)}，有 {old.wonYears} 年同時勝過兩項基準，未達升級門檻。</p>
    <div className="as-scroll"><table className="as-table"><thead><tr><th>評分方式</th><th>2023</th><th>2024</th><th>2025</th><th>2026 重播報酬</th></tr></thead><tbody><tr><th>雙因子排名</th>{experiment.folds.map(f=><td key={f.year}>{bps(f.byFee[fee].blend.utility)}</td>)}<td>{percent(experiment.observed2026.byFee[fee].blend.change)}</td></tr></tbody></table></div>
   </details>
  </div>
  <div className="panel as-report">
   <h3 className="as-title"><Layers3 size={18}/>2026 年歷史重播</h3>
   <p>1 月 2 日起新增計畫，11 月 24 日後只結算至 12 月 18 日。這段歷史資料先前已看過，未用於本輪升級判斷。費率改變時，股數及損益都重新計算。</p>
   <div className="as-scroll"><table className="as-table"><thead><tr><th>每邊 {fee==='10'?'0.10%':'0.20%'}</th><th>累計報酬</th><th>最大回撤</th><th>勝率</th><th>結案</th></tr></thead><tbody>
    {keys.map(k=><tr key={k}><th>{names[k]}</th><td className={positive(observed[k].change)}>{percent(observed[k].change)}</td><td>{stat(observed[k].maxDD)}</td><td>{stat(observed[k].win)}</td><td>{observed[k].closed} 筆</td></tr>)}
   </tbody></table></div>
   <ResearchCurve fee={fee}/>
   <details><summary>如何解讀這段重播？</summary>
   <p>穩定性篩選在 2026 年重播期間的報酬低於原始 Ridge，最大回撤也較大。訓練資料改變時仍給出正分，不保證交易獲利。交易稅負、實際滑價及市場衝擊也未完整納入。</p>
   <p>另一項分析採每邊 0.10% 的原始 Ridge 與動能基準，以連續 20 個交易日為一組配對重抽 10,000 次。兩者累計報酬差中間 95% 落在 −12.71 至 +15.87 個百分點。這項分析只涵蓋原本的兩個基準。</p></details>
  </div>
  <div className="as-buttons"><a className="secondary-button" href="./cases.html" target="_blank" rel="noopener noreferrer"><BookOpen size={16}/>互動工程案例</a><a className="secondary-button" href="#research">查看模擬投組</a></div>
 </section>
}
