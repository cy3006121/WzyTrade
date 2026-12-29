'use client';

import { useState } from 'react';
import { ChartNoAxesCombined, Clock3, ShieldCheck } from 'lucide-react';
import { Modal, SectionHeading } from './interface';
import { currency, percent } from '@/lib/market';
import {CapitalControls,type Settings} from './position-tools';
import {PaperHistory,type PaperKey} from './desk-events';
import {analyzeStock,project,BASE,validCapital} from '@/lib/desk-ux';
import report from '@/backend/v2/report.json';

const regimes = {TREND:'趨勢向上', MIXED:'多空交錯', CAUTION:'保守配置', PAUSE:'暫停新增'};
const reasons: Record<string,string> = {
  score:'評分未達標',existing:'已有計畫',sector:'產業集中',correlation:'高度相關',
  distance:'止損距離超過 10%',budget:'超出預算',slots:'名額已滿',
};
const events: Record<string,string> = {
  ENTRY:'進場',TP1_HALF:'達第一目標，賣出一半',TP2:'達第二目標，全數賣出',STOP:'觸及止損',
  EXPIRED_15D:'15 日到期',CANCELLED:'未進場作廢',
};
export type PaperOrder = {
  ticker:string; sector:string; signal:string; rank:number; phase:'PENDING'|'ACTIVE';
  entry:number|null; entryDay:string|null; firstDay:string|null; remaining:number; qty:number;
  low:number; high:number; stop:number; tp1:number; tp2:number; close:number;
};
export type ResearchSession = {
  session_date:string; model_version:string;
  summary:{
    regime:{mode:keyof typeof regimes; breadth:number; limit:number; risk:number; spy:number; ma50:number; vol:number; r5:number};
    account:{equity:number; free:number; reserved:number; risk:number; exposure:number; change:number;
      held:number; pending:number; closed:number; cancelled:number; win:number|null; maxDD:number; days:number};
    orders:PaperOrder[]; selected:number; covered:number; missing:string[]; eligible:number;
    events:{ticker:string; signal:string; day:string; type:string; qty:number; price:number|null; net:number|null}[];
    skipped:Record<string,number>; considered:number; sessions:number;
  };
};
const tone=(v:number)=>v>0?'v2-pos':v<0?'v2-neg':'';
const fmt=(v:number)=>v.toLocaleString('en-US',{maximumFractionDigits:4});
const comparisons=['模擬投組','20 日動能','短線計畫評分','大盤（SPY）'];
function ReplayChart(){
  const data=report.curve;
  const [column,compare]=useState(2),[idx,inspect]=useState(data.length-1);
  const prices=data.flatMap(d=>[Number(d[1]),Number(d[column])]);
  const min=Math.floor(Math.min(...prices))-1,max=Math.ceil(Math.max(...prices))+1;
  const x=(i:number)=>i*600/(data.length-1), y=(v:number)=>150*(max-v)/(max-min)+7;
  const value=(c:number)=>Number(data[idx][c]);
  const line=(c:number)=>data.map((p,i)=>x(i).toFixed(2)+','+y(Number(p[c])).toFixed(2)).join(' ');
  return <div className="v2-chart">
    <div className="v2-flex"><h3>累計報酬</h3>
      <div className="v2-controls" role="group" aria-label="選擇比較基準">
        {[2,3,4].map(c=><button key={c} aria-pressed={column===c} onClick={()=>compare(c)}>{comparisons[c-1]}</button>)}
      </div>
    </div>
    <div className="v2-values"><time>{data[idx][0]}</time><span>{comparisons[0]} <b>{percent(value(1))}</b></span>
      <span>{comparisons[column-1]} <b>{percent(value(column))}</b></span></div>
    <svg viewBox="0 0 600 164" preserveAspectRatio="none" role="img" aria-label="2026 年每日模擬累計報酬對照，使用下方日期滑桿查詢"
      onPointerMove={e=>{if(e.pointerType==='mouse'){
        const r=e.currentTarget.getBoundingClientRect();
        inspect(Math.max(0,Math.min(data.length-1,Math.round((e.clientX-r.left)*(data.length-1)/r.width))));
      }}}>
      {[max,max/2,0,min/2,min].map(v=><line key={v} x1="0" x2="600" y1={y(v)} y2={y(v)} stroke={v?'#232f40':'#56667e'} strokeDasharray={v?'':'5 4'} />)}
      <line x1={x(idx)} x2={x(idx)} y1="0" y2="164" stroke="#50627c"/>
      {[column,1].map(c=><g key={c} style={{color:c===1?'#42ddab':'#a1b5e4'}}>
        <polyline points={line(c)} stroke="currentColor" strokeWidth={c===1?2:1.4} fill="none" vectorEffect="non-scaling-stroke" />
        <circle cx={x(idx)} cy={y(value(c))} r="4" fill="currentColor" stroke="#0c111e" strokeWidth="1.5"/>
      </g>)}
    </svg>
    <input type="range" min={0} max={data.length-1} value={idx} onChange={e=>inspect(Number(e.target.value))}
      aria-label="回測日期" aria-valuetext={String(data[idx][0])+'，'+comparisons[0]+percent(value(1))+'，'+comparisons[column-1]+percent(value(column))}/>
    <div className="v2-flex"><span>{report.test.start}</span><span>拖曳查看每日報酬</span><span>{report.test.end}</span></div>
  </div>;
}

function Report({close}:{close:()=>void}){
  const m=report.metrics;
  return <Modal title="歷史回測" label="模擬投組" wide onClose={close}>
    <div className="v2-report">
      <p>用 10 萬美元回測 2026 年的行情。這段資料曾用來評估短線計畫，結果可能偏樂觀。本頁的模擬情境另計。</p>
      <ReplayChart/>
      <h3>不同選股方式的表現</h3>
      <div className="v2-comparison">
        <table>
          <thead><tr><th>評分方式</th><th>報酬</th><th>最大回撤</th><th>夏普比率</th><th>結案</th></tr></thead>
          <tbody>{([[comparisons[0],m.candidate],[comparisons[1],m.momentum],[comparisons[2],m.legacy],['模擬投組（雙倍成本）',m.highCost]] as const).map(([k,v])=>
            <tr key={k}><th>{k}</th><td className={tone(v.change)}>{percent(v.change)}</td><td>{v.maxDD.toFixed(2)}%</td>
              <td>{v.sharpe.toFixed(2)}</td><td>{v.closed}</td></tr>)}</tbody>
        </table>
      </div>
      <p>三組都依模擬投組的規則進出場，買賣各計 0.10% 成本。雙倍成本組改用 0.20% 重算股數。大盤以追蹤標普 500 指數的 SPY 股價漲跌為準。</p>
      <p>模擬投組共建立 {m.candidate.signals} 筆計畫，{m.candidate.cancelled} 筆未進場。已結案勝率 {m.candidate.win}%，平均單筆 {percent(m.candidate.avg)}，報酬最低的 5% 分界值為 {percent(m.candidate.p05)}，平均持股比重 {m.candidate.avgExposure}%。</p>
      <details><summary>訓練方式與逐年驗證</summary>
        <p>使用 41 個指標預測扣除費用後、相對於計畫風險的報酬。每年只用前一年底前已結算的資料訓練，預留最多 17 個交易日確認結果。依 2023 至 2025 年各年「報酬減最大回撤」的平均值，選出嶺迴歸模型。</p>
        <div className="v2-comparison"><table><thead><tr><th>年份</th><th>嶺迴歸</th><th>梯度提升樹</th><th>20 日動能</th></tr></thead>
          <tbody>{report.validation.map(f=><tr key={f.year}><th>{f.year}</th>
            {[f.ridge,f.hist,f.momentum].map((v,i)=><td key={i}>{percent(v.change)}</td>)}</tr>)}</tbody></table></div>
        <p>表內為各年獨立報酬。最終使用截至 {report.test.through} 的 {fmt(report.test.fitRows)} 筆樣本訓練。2026 年最後建立計畫日為 {report.test.lastSignal}，結算至 {report.test.end}。夏普比率採每日淨值報酬、無風險利率設為零，以 252 日年化。</p>
      </details>
      <p>只回測目前追蹤的股票，可能漏掉過去已下市的股票。每日行情無法還原盤中成交順序，模擬未含股息、稅負與市場衝擊。歷史結果無法保證未來報酬。</p>
    </div>
  </Modal>;
}

const money=(n:number)=>(n>=0?'+':'−')+currency(Math.abs(n));
type Inspect=(key:PaperKey)=>void;
function OrderLine({line,custom,inspect,day}:{line:ReturnType<typeof project>['orders'][number];custom:boolean;inspect:Inspect;day:string}){
  const p=line.item;
  const pending=p.phase==='PENDING';
  return <li className="v2-order">
    <div><strong>{p.ticker}</strong><span>{p.sector} · 第 {p.rank} 名</span>
      <button className="ux-detail" onClick={()=>inspect({ticker:p.ticker,signal:p.signal,through:day})}>查看紀錄</button></div>
    <div><span>{custom?'換算約':'模擬'} {fmt(line.shares)} 股</span><b>{pending?'等待進場':p.firstDay?'已減半':'持有中'} · 剩 {p.remaining} 日</b></div>
    <div><span>{pending?'買入區間':'進場價'} · {p.signal.slice(5)} 計畫</span>
      <b>{p.entry==null?currency(p.low)+' – '+currency(p.high):currency(p.entry)}</b></div>
    <div><span>第一目標 / 第二目標</span><b className="v2-pos">{p.firstDay?'已達成':currency(p.tp1)} / {currency(p.tp2)}</b></div>
    <div><span>{p.firstDay===day?'次日起止損':p.firstDay?'上移止損':'止損'}</span><b className="v2-neg">{currency(p.stop)}</b></div>
    <div className="ux-allocation">
      <span>{pending?'預計配置':'剩餘成本'} <b>{currency(line.allocation)}</b></span>
      <span>預估風險 <b>{currency(line.risk)}</b></span>
      {custom&&<span>基準 {fmt(p.qty)} 股</span>}
      <button type="button" className="ux-detail" onClick={()=>analyzeStock(p.ticker)}>分析 {p.ticker}</button>
    </div>
  </li>;
}
function Snapshot({row,capital,custom,inspect}:{row:ResearchSession;capital:number;custom:boolean;inspect:Inspect}){
  const values=project(row,capital);
  const {regime:r,account:a,orders,skipped,events:log}=row.summary;
  const rejected=Object.entries(skipped).map(([k,n])=>(reasons[k]||'其他原因')+' '+n+' 檔');
  const details=[
    [r.spy<r.ma50,'大盤低於 50 日均線'],[r.vol>=1.8,'20 日波動率偏高'],
    [r.breadth<40,'站上 50 日均線的股票少於四成'],[r.r5<=-6,'大盤 5 日跌幅達 6%'],
  ].filter(x=>x[0]).map(x=>x[1]).join('，');
  return <>
    <div className="v2-stats">
      <div className="v2-regime">
        <span>市況 · {row.session_date}</span>
        <strong>{regimes[r.mode]}</strong>
        <div className="v2-capacity"><i>{[0,1,2].map(i=><em key={i} data-on={i<r.limit}/>)}</i>新增 {row.summary.selected} / {r.limit} 檔</div>
      </div>
      <div><span>{custom?'換算淨值':'模擬淨值'}（美元）</span><strong>{currency(values.equity)}</strong><span>累計 <b className={tone(a.change)}>{percent(a.change)}</b></span></div>
      <div><span>計畫總風險</span><strong>{a.risk.toFixed(2)}%</strong><span>單筆上限 {(r.risk*100).toFixed(2)}%</span></div>
      <div><span>投組檔數</span><strong>{a.pending+a.held} / 8</strong><span>待進場 {a.pending} · 持有 {a.held}</span></div>
    </div>
    <dl className="ux-balances">
      <div><dt>可用現金</dt><dd>{currency(values.free)}</dd></div>
      <div><dt>待進場預留</dt><dd>{currency(values.reserved)}</dd></div>
      <div><dt>預估風險金額</dt><dd>{currency(values.risk)}</dd></div>
      <div><dt>累計損益</dt><dd className={tone(values.pnl)}>{money(values.pnl)}</dd></div>
    </dl>
    <div className="v2-decision">
      <ShieldCheck size={18}/><div>
        <p>{details?details+'。':''}{r.limit?'當日最多新增 '+r.limit+' 檔。':'當日只結算既有部位。'}</p>
        <span>已檢查 {row.summary.covered} / {row.summary.covered+row.summary.missing.length} 檔 · {r.breadth}% 站上 50 日均線 · 大盤 20 日波動率 {r.vol}%</span>
      </div>
    </div>
    {orders.length?<ul>{values.orders.map(line=><OrderLine key={line.item.ticker} line={line} day={row.session_date} custom={custom} inspect={inspect}/>)}</ul>:
      <p className="v2-empty">當日沒有持股或待進場的股票，模擬資金全數保留。</p>}
    <details className="v2-more"><summary>查看資金、選股與成交明細</summary>
      <div className="v2-log">
        <p>已觀察 {a.days} 個交易日，預留 {currency(values.reserved)}，可用 {currency(values.free)}，持股占淨值 {a.exposure}%。</p>
        <p>已結案 {a.closed} 筆，未成交作廢 {a.cancelled} 筆，勝率 {a.win==null?'尚無資料':a.win+'%'}，最大回撤 {a.maxDD}%。</p>
        <p>符合基本條件 {row.summary.eligible} 檔，前四分之一共 {row.summary.considered} 檔。{row.summary.missing.length?'缺資料的代號有 '+row.summary.missing.join('、')+'。':''}</p>
        {rejected.length>0&&<p>略過的原因包括{rejected.join('、')}。</p>}
        <p>待進場金額按買入上限計算，持股成本按剩餘股數乘進場價計算。風險試算已計入買賣費用及調高的止損價。以下成交股數按 10 萬美元的模擬本金列出。</p>
        {log.length?log.map((e,i)=><p key={i}>{e.day} · {e.ticker} · {events[e.type]||'模擬紀錄'}
          {e.price!=null?' · '+fmt(e.qty)+' 股 × '+currency(e.price):''}{e.net!=null?' · 整筆淨報酬 '+percent(e.net):''}
          {e.signal&&<button className="ux-detail" onClick={()=>inspect({ticker:e.ticker,signal:e.signal,through:row.session_date})}>查看前後紀錄</button>}</p>):
          <p>本次沒有成交或作廢事件。</p>}
        {row.summary.sessions>1&&<p>本次共處理 {row.summary.sessions} 個交易日，中間日期只結算舊計畫。</p>}
      </div>
    </details>
  </>;
}

export function Research({sessions,latest,loaded,settings,dates}:{sessions?:ResearchSession[]|null;latest?:string;loaded:boolean;settings:Settings;dates:string[]}){
  const [paper,inspect]=useState<PaperKey|null>(null);
  const {custom,capital}=settings.p;
  const [open,show]=useState(false),[date,select]=useState('');
  const current=sessions?.[0],row=sessions?.find(d=>d.session_date===date)||current;
  return <section id="research" className="page-section">
    <SectionHeading english="分批賣出" title="模擬投組"
      action={<button className="secondary-button" onClick={()=>show(true)}><ChartNoAxesCombined size={17}/>歷史回測</button>}/>
    <p className="flow-intro">達第一目標時模擬賣出一半，與<a href="#signals/sim">模擬短線計畫</a>和<a href="#portfolio/sim">模擬持股</a>分開計算。這裡不會下單。</p>
    <div className="v2-box">
      <div className="v2-flex v2-top">
        <span><Clock3 size={16}/>模擬日線回放</span>
        {current&&sessions&&sessions.length>1?<label>紀錄日期
          <select aria-label="模擬紀錄日期" value={row?.session_date===current.session_date?'':row?.session_date} onChange={e=>select(e.target.value)}>
            {sessions.map((d,i)=><option key={d.session_date} value={i?d.session_date:''}>{d.session_date}{i?'':' 最新'}</option>)}
          </select></label>:<span>基準本金 $100,000</span>}
      </div>
      <CapitalControls settings={settings}/>
      {current&&latest&&latest>current.session_date&&<p role="status" className="v2-empty">模擬投組尚未更新至 {latest}，最近一次更新為 {current.session_date}。</p>}
      {row?custom&&!validCapital(capital)?<p className="v2-empty">請輸入有效的自訂資金再查看換算。</p>:
        <Snapshot key={row.session_date} row={row} inspect={inspect} custom={custom} capital={custom?Number(capital):BASE}/>:<p className="v2-empty">
        {!loaded?'正在讀取模擬投組…':!sessions?'暫時無法讀取模擬投組，請稍後重試。':'完成第一次盤後計算後，這裡會列出模擬持股與損益。'}</p>}
      <details className="v2-more"><summary>如何決定買賣時機與股數？</summary>
        <div className="v2-log">
          <p>根據大盤（SPY）趨勢、波動及站上 50 日均價的股票占比，每日最多新增 0 至 3 檔。單筆風險上限依市況為 0%、0.25%、0.35% 或 0.50%。只考慮排名前四分之一、評分為正的股票。</p>
          <p>包含待進場最多 8 檔，單檔配置上限 15%，同一產業最多 2 檔。與既有計畫近 40 日報酬相關係數達 0.80 就略過。新增時合計預算風險上限 3%，跳空可能讓實際虧損超過預算。</p>
          <p>計畫發布後最多等 3 個交易日，開盤低於買入下限則當天跳過。其餘情況若跌至買入上限，以開盤價與上限較低者成交。即使跌穿整個區間也會計入，盤中進場當天用收盤價確認是否達到目標。</p>
          <p>止損按支撐與波幅設定。已持有時先處理開盤已達的目標，其他先後不明的情況優先止損。跳空跌破止損依開盤價計算。第一目標賣一半，下一交易日起止損價調到進場價，第二目標全數賣出。</p>
          <p>進場日為第 1 日，最遲第 15 個交易日收盤結清。買賣各計 0.10% 成本。每日按相同權重重新評分，未納入財報和新聞。</p>
        </div>
      </details>
    </div>
    {paper&&sessions?.length?<PaperHistory item={paper} sessions={sessions} dates={dates} close={()=>inspect(null)}/>:null}
    {open&&<Report close={()=>show(false)}/>}
  </section>;
}
