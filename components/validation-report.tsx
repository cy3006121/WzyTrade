'use client';

import {useMemo,useState} from 'react';
import {Activity,ChartNoAxesCombined} from 'lucide-react';
import study from '@/research/lifecycle/study.json';
import {closeUrl} from '@/lib/live-feed';
import {earliestExit,gateReasons,sameRelease,type Task} from '@/lib/performance-gate';
import type {Period} from '@/lib/horizon-data';
import type {Official} from './use-official';

const n=(v:number|null,digits=2)=>v===null?'—':v.toFixed(digits);
const pct=(v:number|null)=>v===null?'—':n(v)+'%';
const terms={short:'短期',medium:'中期',long:'長期'};
const costs={standard:'標準成本',double:'雙倍成本',slippage:'加計滑價'};
const drivers={KEEP_BASELINE:'保留原版',ROLLBACK:'已恢復原版',PROMOTE:'通過升級',CONTINUE:'持續採用'};
const states={pending:'待累積',stable:'穩定',watch:'觀察中'};

function Comparison({a,b,labels}:{a:number;b:number;labels:string[]}){
  const lo=Math.min(0,a,b),hi=Math.max(0,a,b),span=hi-lo||1;
  const origin=100*(-lo)/span;
  return <div className="wi-compare">{[a,b].map((v,i)=><div key={i}>
    <span>{labels[i]}</span>
    <span className="wi-base"><i style={{left:origin+'%'}}/><b style={{left:100*(Math.min(v,0)-lo)/span+'%',width:100*Math.abs(v)/span+'%'}}/></span>
    <strong className={v<0?'wi-down':''}>{pct(v)}</strong>
  </div>)}</div>;
}

export function ValidationReport({feed,period}:{feed:Official;period:Period}){
  const [when,setWhen]=useState<'week'|'month'>('week');
  const [selected,pick]=useState('');
  const [cost,setCost]=useState<keyof typeof costs>('standard');
  const [task,setTask]=useState<Task>('equity');
  const {data:report,phase,retry}=feed.performance;
  const archive=report?.archive?.[when]??[];
  const w=archive.find(r=>r.to===selected)??report?.windows[when],a=w?.periods[period];
  const decision=report?.decisions[period],live=decision?.[task];
  const hist=study.periods[period].records[task],bench=hist.portfolios[cost],base=bench.base,b=bench.candidate;
  const ids=task==='equity'?['H1','H4']:['P1','S4'];
  const first=report?.first;
  const dates=useMemo(()=>first?[earliestExit(first,period,1),earliestExit(first,period,8)]:[],[period,first]);
  const ready=sameRelease(feed.model.data,report)&&phase==='verified';
  return <>
    <article className="panel pf-card wi-card wi-report">
      <div className="wi-row"><h3><Activity size={18}/> {terms[period]}績效摘要</h3>
        <div className="wi-toggle" role="group" aria-label="績效報告期間">
          <button type="button" aria-pressed={when==='week'} onClick={()=>{pick('');setWhen('week')}}>週報</button>
          <button type="button" aria-pressed={when==='month'} onClick={()=>{pick('');setWhen('month')}}>月報</button>
        </div></div>
      {report&&w&&a&&decision?<>
        {archive.length>0&&<label className="wi-select">查閱期間
          <select value={w===report.windows[when]?'':w.to} onChange={e=>pick(e.target.value)}>
            <option value="">最新一期 · 截至 {report.asOf}</option>
            {archive.map(item=><option key={item.to} value={item.to}>{item.from} 至 {item.to}</option>)}
          </select>
        </label>}
        <p>{w.from} 至 {w.to} · {w.sessions} 個觀察日 · {w.final?'本期結束':'累積中'} · 最新模型涵蓋 {decision.count} / 617 檔</p>
        {!ready&&<p className="pf-note">此報告尚未與最新發布核對成功，僅供查閱。</p>}
        <dl className="wi-tiles">
          <div><dt>個股到期樣本</dt><dd>{a.n.toLocaleString()} 筆</dd></div>
          <div><dt>方向命中率</dt><dd>{pct(a.hit)}</dd></div>
          <div><dt>每日排序相關 IC</dt><dd>{n(a.ic,4)}</dd></div>
          <div><dt>平均絕對誤差</dt><dd>{n(a.mae,3)}</dd></div>
          <div><dt>到期波段組合</dt><dd>{a.cohorts} 組</dd></div>
          <div><dt>每組平均淨報酬</dt><dd>{pct(a.meanPlanNet)}</dd></div>
          <div><dt>同期 SPY 平均</dt><dd>{pct(a.meanSpyNet)}</dd></div>
          <div><dt>模型成交 / 計畫</dt><dd>{a.filled} / {a.planned}</dd></div>
        </dl>
        <p>{!a.n&&!a.cohorts?'尚無可核對的到期結果，空白不代表零報酬。':''}個股缺價 {a.missing} 筆 · 波段未核對 {a.unverified} 組。僅計入已收集的首發 H1 與 P1 規則驗算，重疊批次不相加。未使用個人帳本。</p>
      </>:<p>{phase==='loading'?'正在核對週月報告…':'目前無法核對週月報告，歷史研究仍可查閱。'}</p>}
      {phase==='unavailable'&&<button type="button" className="wi-button" onClick={retry}>重讀績效報告</button>}
    </article>
    <article className="panel pf-card wi-card wi-report">
      <div className="wi-row"><h3><ChartNoAxesCombined size={18}/> 原版與候選模型</h3>
        <div className="wi-toggle" role="group" aria-label="比較任務">
          <button type="button" aria-pressed={task==='equity'} onClick={()=>setTask('equity')}>個股</button>
          <button type="button" aria-pressed={task==='swing'} onClick={()=>setTask('swing')}>波段</button>
        </div></div>
      <p className="pf-note">{terms[period]} {ids[0]} → {ids[1]} · {hist.historicalPass?'歷史驗證通過':'歷史驗證未通過'} · {ready&&live?drivers[live.action]:'使用原版'}。
        {hist.historicalPass?'仍須核對首發前瞻與營運品質。':'此候選未取得正式升級資格。'}</p>
      <h4>歷史滾動回測</h4>
      <p>{base.from} 至 {base.to} · {base.rounds} 輪不重疊持有 · 已看過的歷史區間，受固定名單與存活者偏差影響。</p>
      <div className="wi-toggle" role="group" aria-label="交易成本">
        {(Object.keys(costs) as (keyof typeof costs)[]).map(k=>
          <button type="button" key={k} aria-pressed={k===cost} onClick={()=>setCost(k)}>{costs[k]}</button>)}
      </div>
      <p>{cost==='standard'?'單邊 0.10%':cost==='double'?'單邊 0.20%':'單邊 0.10% ＋ 0.20% 滑價'} · 累積淨報酬</p>
      <Comparison a={base.netPct} b={b.netPct} labels={ids}/>
      <p>最大回撤幅度</p>
      <Comparison a={base.maxDrawdownPct} b={b.maxDrawdownPct} labels={ids}/>
      <p>{ids[0]} 成交 {base.trades} 筆 · {ids[1]} 成交 {b.trades} 筆。{!b.trades?'候選全程未成交，零報酬來自保留現金。':''}
        {base.rounds<8?'完成輪數低於升級要求的八輪。':''}</p>
      {!!hist.vetoes.length&&<details className="wi-gate"><summary>保留原版的歷史依據</summary>
        <ul>{gateReasons(hist.vetoes).map(value=><li key={value}>{value}</li>)}</ul>
      </details>}
      <details><summary>滾動樣本、成本與排名證據</summary>
        <p>共同到期樣本 {hist.all.n.toLocaleString()} 筆，未到期 {hist.all.pending} 筆，缺價 {hist.all.missing} 筆。IC 由 {n(hist.all.baseIC,4)} 至 {n(hist.all.candidateIC,4)}，六項比較校正後改善下界 {n(hist.all.icChange?.simultaneousLower??null,4)}。</p>
        <div className="pf-scroll"><table><thead><tr><th>單邊費用</th><th>{ids[0]} 淨報酬</th><th>{ids[1]} 淨報酬</th><th>{ids[0]} Sharpe</th><th>{ids[1]} Sharpe</th></tr></thead><tbody>
          {(Object.keys(costs) as (keyof typeof costs)[]).map(k=>{const v=hist.portfolios[k];return <tr key={k}><th>{costs[k]}</th><td>{pct(v.base.netPct)}</td><td>{pct(v.candidate.netPct)}</td><td>{n(v.base.sharpe)}</td><td>{n(v.candidate.sharpe)}</td></tr>})}
        </tbody></table></div>
      </details>
      <h4>首發前瞻驗證</h4>
      {report&&decision&&live?<><p>自 {report.first} 起符合發出條件 · 截至 {report.asOf} 已完成 {live.rounds} 輪 · 配對 {live.metrics.n.toLocaleString()} 筆 · 漂移{states[live.drift]}。</p>
        {live.rounds<8&&<p>{!live.rounds&&dates[0]?'首輪最早於 '+dates[0]+' 到期。':''}
          {dates[1]?'八輪最早於 '+dates[1]+' 完成。':'八輪所需時間超出現有交易日曆。'}
          依目前日曆及首日成功發出推算，仍須核對實際結果。</p>}
        {live.vetoes.length>0&&<details className="wi-gate"><summary>目前尚未通過的檢查</summary>
          <ul>{gateReasons(live.vetoes).map(value=><li key={value}>{value}</li>)}</ul>
        </details>}
        {report.receipt&&report.issuedAt&&<p>最新首發時間 {new Date(report.issuedAt).toLocaleString('zh-TW',{timeZone:'Asia/Taipei',hour12:false})}（臺北） · <a href={new URL('receipts/'+report.version+'/'+report.asOf+'.json',closeUrl).href} target="_blank" rel="noreferrer">檢視公開驗證紀錄</a></p>}
        {live.outcome?<><p>首發前瞻累積淨報酬 · 標準成本</p>
          <Comparison a={live.outcome.base.net} b={live.outcome.candidate.net} labels={ids}/>
          <p>首發前瞻最大回撤幅度</p>
          <Comparison a={live.outcome.base.drawdown} b={live.outcome.candidate.drawdown} labels={ids}/>
          <p>{ids[0]} 成交 {live.outcome.base.trades} 筆，Sharpe {n(live.outcome.base.sharpe)}。{ids[1]} 成交 {live.outcome.candidate.trades} 筆，Sharpe {n(live.outcome.candidate.sharpe)}。</p>
        </>:<p>尚無完整獨立輪次，等待真實到期結果。</p>}
        {decision.training&&<p>最近一次訓練 {decision.training.asOf}，標籤截至 {decision.training.through}，{decision.training.n.toLocaleString()} 筆。</p>}
        {live.metrics.n>0&&<p>原版及候選排名 IC 分別為 {n(live.metrics.baseIC,4)} 與 {n(live.metrics.candidateIC,4)}，樹模型對照 {n(live.metrics.treeIC,4)}。未配對 {live.metrics.missing} 筆。</p>}
        {live.control&&<details><summary>T3 樹模型對照 · 僅供觀察</summary>
          <p>獨立對照不參與升級決策。{live.control.missing?'部分輪次缺少可核對行情，路徑已停止累計。':''}</p>
          {live.control.paths.standard&&<div className="pf-scroll"><table><thead><tr><th>成本</th><th>輪次</th><th>累積淨報酬</th><th>最大回撤</th><th>成交</th></tr></thead>
            <tbody>{(Object.keys(costs) as (keyof typeof costs)[]).map(k=>{const x=live.control!.paths[k]!;
              return <tr key={k}><th>{costs[k]}</th><td>{x.rounds}</td><td>{pct(x.net)}</td><td>{pct(x.drawdown)}</td><td>{x.trades}</td></tr>})}</tbody>
          </table></div>}
        </details>}
        <p>升級須同時通過歷史驗證、獨立前瞻、三種成本與同日行情驗收。資料異常或出現漂移時保留或恢復原版。</p>
      </>:<p>暫無可核對的前瞻判定。</p>}
    </article>
  </>;
}
