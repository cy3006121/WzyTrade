'use client';
import {useState} from 'react';
import {ChartNoAxesCombined,FlaskConical,Radio} from 'lucide-react';
import {ValidationReport} from './validation-report';
import {SectionHeading} from './interface';
import type {Official} from './use-official';
import type {Period} from '@/lib/horizon-data';
import data from '@/lib/performance.json';
import registry from '@/lib/model-registry.json';

const terms={short:'短期',medium:'中期',long:'長期'};
const colors={ridge:'#f5b54a',swing:'#45d7bf',spy:'#89b8ff',momentum:'#d09dfd'};
const strategies={ridge:'Ridge 固定持有',swing:'波段計畫',spy:'SPY',momentum:'20 日動能'};
type Strategy=keyof typeof strategies;
const keys=Object.keys(strategies) as Strategy[];
const metrics={equity:'淨值',drawdownPct:'月末回撤',rolling12Pct:'滾動 12 個月'};
type Metric=keyof typeof metrics;
const pct=(v:number|null)=>v===null?'—':(v>0?'+':'')+v.toFixed(2)+'%';
const num=(v:number|null,d=2)=>v===null?'—':v.toFixed(d);
const cash=(n:number)=>n.toLocaleString('en-US',{style:'currency',currency:'USD',maximumFractionDigits:0});
const tone=(v:number|null)=>v===null?'':v>0?'pf-up':v<0?'pf-down':'';
type Result=(typeof data.periods)[Period];
function Curve({report:r,active}:{report:Result;active:Strategy}){
  const [metric,setMetric]=useState<Metric>('equity');
  const n=r.months.length;
  const [position,pick]=useState(n-1);
  const display=(v:number|null)=>v===null?'—':metric==='equity'?cash(v):pct(v);
  const points=keys.flatMap(k=>r.strategies[k][metric]).filter((v):v is number=>v!==null);
  const min=Math.min(...points,0),max=Math.max(...points,0),span=max-min||1;
  const x=(i:number)=>100*i/(n-1);
  const y=(v:number)=>96-92*(v-min)/span;
  return <div className="pf-curve">
    <div className="wq-tabs" role="group" aria-label="圖表指標">
      {(Object.keys(metrics) as Metric[]).map(k=><button key={k} onClick={()=>setMetric(k)} aria-pressed={metric===k}>{metrics[k]}</button>)}
    </div>
    <div className="pf-key">{keys.map(k=><span key={k} style={{color:colors[k]}}>{strategies[k]} <b>{display(r.strategies[k][metric][position])}</b></span>)}</div>
    <div className="pf-plot">
      <svg viewBox="0 0 100 100" preserveAspectRatio="none" role="img" aria-label={metrics[metric]+'，可用下方滑桿逐月查值'}>
        {[0,.25,.5,.75,1].map(d=><line x1="0" x2="100" y1={y(min+span*d)} y2={y(min+span*d)} key={d} stroke="#2a3749" vectorEffect="non-scaling-stroke"/>)}
        {keys.map(k=><polyline key={k} fill="none" stroke={colors[k]} opacity={k===active||k==='spy'?1:.55}
          strokeWidth={k===active?3:1.8} vectorEffect="non-scaling-stroke" points={r.strategies[k][metric].map((v,i)=>v===null?'':x(i)+','+y(v)).join(' ')}/>)}
        <line x1={x(position)} x2={x(position)} y1="0" y2="100" stroke="#bacbe0" vectorEffect="non-scaling-stroke"/>
      </svg>
      <small>{display(max)}</small><small>{display(min)}</small>
    </div>
    <input type="range" min={0} max={n-1} value={position} onChange={e=>pick(+e.target.value)} aria-label="查閱績效月份"
      aria-valuetext={r.months[position]+' '+display(r.strategies[active][metric][position])}/>
    <div className="pf-axis"><span>{r.months[0]}</span><b>{r.months[position]}</b><span>{r.months[n-1]}</span></div>
  </div>;
}
function Contributions({label,items}:{label:string;items:{name:string;pnl:number}[]}){
  const max=Math.max(...items.map(v=>Math.abs(v.pnl)),1);
  return <div className="pf-bars"><h4>{label}</h4>{items.map(s=><div key={s.name}>
    <span>{s.name}</span><i><b style={{width:100*Math.abs(s.pnl)/max+'%',background:s.pnl>=0?'#398b81':'#b65c62'}}/></i>
    <strong className={tone(s.pnl)}>{cash(s.pnl)}</strong>
  </div>)}</div>;
}
function ForwardPanel({feed,period}:{feed:Official;period:Period}){
  const report=feed.forward.data,stat=report?.periods[period];
  const version=feed.model.data?.version;
  const fit=registry[period];
  return <article className="panel pf-card">
    <h3><Radio size={17}/> 上線後樣本外追蹤</h3>
    <p>只結算在次日開盤前已發布的第一版預測。持有 {fit.days} 個交易日，完整到期後才計入。缺價、逾時及尚未到期都不算零報酬。</p>
    {report&&stat?<><p>結算至 {report.asOf} · 最近 252 個結算日內 {stat.sessions} 組有效日期 · {stat.n.toLocaleString()} 筆 · 缺價 {stat.missing} 筆 · 過晚 {stat.late} 日 · 無預測 {stat.unavailable} 日</p>
      {stat.model&&<p>到期訊號版本 {stat.model} · 權重 <code>{stat.weightsSha256}</code></p>}
      <p className="pf-note">{stat.drift==='pending'?'未滿 20 個有效結算日，持續觀察':stat.drift==='watch'?'近 20 日誤差高於基準或排序轉負，需檢視':'近 20 日未觸發監控門檻'}{feed.forward.phase==='unavailable'?' · 目前使用上次讀取結果':''}</p>
      <div className="pf-scroll"><table><thead><tr><th>時段</th><th>平均絕對誤差</th><th>零超額基準</th><th>方向命中</th><th>排序 IC</th></tr></thead>
        <tbody>{[stat.recent,stat.previous,stat].map((s,i)=><tr key={i}><th>{['最近 20 日','前 20 日','全窗'][i]}</th><td>{num(s.mae,3)}</td><td>{num(s.baselineMae,3)}</td><td>{pct(s.hitRate)}</td><td>{num(s.ic,4)}</td></tr>)}</tbody></table></div></>:
      <p className="pf-note">{feed.forward.phase==='loading'?'正在核對上線紀錄…':'尚未取得正式結算檔。下方所有數據均為歷史回測。'}</p>}
    <details><summary>模型版本與可追溯紀錄</summary>
      <p>{version?'正式版本 '+version.model+' · '+version.features:'封存基準 '+fit.model+' · '+fit.features} · 訓練列數 {fit.n.toLocaleString()} · 標籤截止 {fit.trainedThrough} · 正則化 {fit.alpha}</p>
      <p>權重 SHA-256 <code>{version?.weightsSha256??data.weightsSha256}</code></p>
      {version&&<p>正式輸入 SHA-256 <code>{version.inputSha256}</code> 第 {feed.model.data?.revision} 版</p>}
      <p>回測輸入 SHA-256 <code>{data.dataSha256}</code></p>
      <p>驗證規格 SHA-256 <code>{data.protocolSha256}</code></p>
    </details>
  </article>;
}

export function Performance({feed}:{feed:Official}){
  const [period,setPeriod]=useState<Period>('short');
  const [key,choose]=useState<Strategy>('ridge');
  const r=data.periods[period],s=r.strategies[key],c=r.concentration,b=r.swing,d=r.drift;
  const measures=[
    ['累積淨報酬',pct(s.netPct)],['最大回撤',pct(-s.maxDrawdownPct)],['年化報酬',pct(s.cagrPct)],['交易筆數',s.trades.toLocaleString()],
    ['Sharpe',num(s.sharpe)],['Sortino',num(s.sortino)],['Calmar',num(s.calmar)],['資訊比率',num(s.informationRatio)],
    ['交易勝率',pct(s.winPct)],['獲利因子',num(s.profitFactor)],['每筆期望值',pct(s.expectancyPct)],['平均盈虧比',num(s.avgWinLoss)],
    ['年化換手',pct(s.turnoverPct)],['最長回撤',s.drawdownDays+' 日'],
  ];
  return <section className="pf-page">
    <SectionHeading english="模型研究" main title="模型績效" action={<a className="secondary-button" href="#validation/expanded"><FlaskConical size={16}/>原始研究</a>}/>
    <div className="wq-tabs" aria-label="績效期間" role="group">{(Object.keys(terms) as Period[]).map(k=>
      <button key={k} onClick={()=>setPeriod(k)} aria-pressed={period===k}>{terms[k]} {data.periods[k].days} 日</button>)}</div>
    <ValidationReport feed={feed} period={period}/>
    <ForwardPanel feed={feed} period={period}/>
    <article className="panel pf-card">
      <h3><ChartNoAxesCombined size={18}/> 歷史投組比較</h3>
      <p>{r.from} 至 {r.to} · 完整 {r.rounds} 輪 · 各以 10 萬美元起始，單邊成本 0.10%，未含股息。比較期間含已知的 2026 年行情。</p>
      {period==='long'&&<p className="pf-note">長期只有三輪完整持有期間，樣本有限。</p>}
      <div className="wq-tabs" aria-label="績效策略" role="group">{keys.map(k=><button key={k} onClick={()=>choose(k)} aria-pressed={key===k}>{strategies[k]}</button>)}</div>
      <div className="pf-measures">{measures.map(([label,value])=><div key={label}><small>{label}</small><strong>{value}</strong></div>)}</div>
      <Curve key={period} report={r} active={key}/>
      <p>曲線以月末或最後結算日取樣，最大回撤以每日收盤計算。首尾月份可能不完整。「—」代表尚無資料或分母為零。</p>
      <details><summary>{strategies[key]} · 每月報酬熱力圖</summary>
        <div className="pf-months">{r.months.map((m,i)=>{
          const v=s.monthlyPct[i];
          return <div key={m} style={{background:'rgba('+(v<0?'169,58,76':'14,129,99')+','+Math.min(.83,.18+Math.abs(v)/35)+')'}}>
            <small>{m}</small><strong>{pct(v)}</strong></div>})}</div>
      </details>
    </article>
    <article className="panel pf-card">
      <h3>波段計畫獨立驗算</h3>
      <p>同批 Ridge 正值前十名，次日起等候三天，訊號後第 {r.days} 日收盤到期。第一目標賣一半，第二目標出清。日內先後不明先計停損。</p>
      <div className="pf-measures">{[
        ['計畫數',b.planned],['進場',b.filled+' 筆'],['進場率',pct(b.fillPct)],['未成交到期',b.expired+' 筆'],['取消',b.canceled+' 筆'],
        ['第一目標',pct(b.tp1Pct)],['第二目標',pct(b.tp2Pct)],['停損',pct(b.stopPct)],['平均持有',num(b.avgDays,1)+' 日'],['到期出清',b.timeExit+' 筆'],
        ['跳空停損',b.gapStops+' 筆'],['同日雙觸',b.ambiguous+' 筆'],
      ].map(([k,v])=><div key={k}><small>{k}</small><strong>{v}</strong></div>)}</div>
      <p>目標及停損率以已進場筆數計算，可能重疊。實際成交次序無法從日線確認。</p>
    </article>
    <article className="panel pf-card">
      <h3>歷史預測穩定度</h3>
      <p className="pf-note">{d.state==='watch'?'歷史重播出現退化訊號，需持續觀察':d.state==='pending'?'重播尚無到期結果':'重播未觸發警示'}。警示不會自動替換模型。</p>
      <p>2023–2025 平均日排序相關 IC {num(d.validationIC,4)} · 95% 日期區塊區間 {d.icInterval?d.icInterval.map(n=>num(n,4)).join(' 至 '):'樣本區塊不足'}。2026 年為歷史重播。</p>
      <div className="pf-scroll"><table><thead><tr><th>訊號年</th><th>已到期</th><th>待結算</th><th>模型 MAE</th><th>基準</th><th>IC</th><th>方向命中</th></tr></thead>
        <tbody>{d.years.map(y=><tr key={y.year}><th>{y.year}</th><td>{y.n}</td><td>{y.pending}</td><td>{num(y.mae,3)}</td><td>{num(y.baselineMae,3)}</td><td>{num(y.meanDailyIC,4)}</td><td>{pct(y.hitRate)}</td></tr>)}</tbody></table></div>
      <p>平均絕對誤差（MAE）以百分點表示，越低越好。基準預測個股與 SPY 報酬相同。IC 衡量股票相對排序。</p>
      <details><summary>預測與實際超額報酬 · 2023–2025 十等分</summary>
        <table><thead><tr><th>由低到高</th><th>樣本</th><th>預測</th><th>實際</th></tr></thead><tbody>{d.bins.map((v,i)=>
          <tr key={i}><th>第 {i+1} 組</th><td>{v.n}</td><td>{num(v.prediction)}</td><td>{num(v.actual)}</td></tr>)}</tbody></table>
      </details>
    </article>
    <article className="panel pf-card">
      <h3>集中度與壓力測試</h3>
      <p>Ridge 最佳一輪淨報酬 {pct(c.bestRoundPct)}，其中 {c.bestTicker} 貢獻 {num(c.bestContributionPct)} 個百分點。{c.lowLiquidity} 筆交易的近 20 日平均成交額低於 2,500 萬美元。</p>
      <div className="pf-duo"><Contributions label="個股獲利貢獻前十" items={c.topStocks}/><Contributions label="產業損益貢獻" items={c.sectors}/></div>
      <details open><summary>成本、容量、集中度及起始日敏感度</summary>
        <div className="pf-scroll"><table><thead><tr><th>情境</th><th>累積報酬</th><th>最大回撤</th><th>筆數</th></tr></thead>
          <tbody>{r.stress.map(v=><tr key={v.id}><th>{v.label}</th>
            <td>{v.status==='complete'?pct(v.netPct):'缺價中止'}</td><td>{v.maxDrawdownPct===null?'—':pct(-v.maxDrawdownPct)}</td><td>{v.trades}</td></tr>)}</tbody></table></div>
      </details>
      <p>壓測用於檢查敏感度，未依績效選擇參數。固定股票名單存在倖存者偏差，成交容量為研究假設。<a href="https://github.com/cy3006121/WzyTrade/blob/main/research/performance/PROTOCOL.md" target="_blank" rel="noreferrer">研究方法 ↗</a></p>
    </article>
  </section>;
}
