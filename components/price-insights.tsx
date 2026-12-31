'use client';

import {useEffect,useMemo,useRef,useState} from 'react';
import {ChartCandlestick,ChevronDown,ShieldCheck} from 'lucide-react';
import {exposure,matchesModel,type Candle,type CandleTape,type ReleaseInfo} from '@/lib/portfolio-insights';
import type {Holding} from '@/lib/personal-ledger';
import {useCandles,useRisk} from './use-official';

const unit=(n:number|null)=>n===null?'—':(n/10).toFixed(1);
const pct=(n:number)=>(100*n).toFixed(1)+'%';
const levels=['開','高','低','收'];
const span=[15,32,64];
function mean(rows:(Candle|null)[],end:number,n:number){
  const part=rows.slice(Math.max(0,end-n+1),end+1);
  return part.length===n&&part.every(b=>b)?part.reduce((sum,b)=>sum+b![3],0)/n:null;
}

function CandlePlot({tape,ticker}:{tape:CandleTape;ticker:string}){
  const [range,zoom]=useState(32);
  const [at,select]=useState(63);
  const [guides,show]=useState(true);
  const [width,size]=useState(600);
  const host=useRef<HTMLDivElement>(null);
  const rows=tape.rows[ticker],start=64-range;
  useEffect(()=>{
    if(!host.current||typeof ResizeObserver==='undefined')return;
    const observer=new ResizeObserver(([box])=>size(Math.max(210,Math.round(box.contentRect.width))));
    observer.observe(host.current);
    return ()=>observer.disconnect();
  },[]);
  const items=rows.slice(start).map((b,i)=>({b,i:i+start,
    fast:guides?mean(rows,i+start,5):null,slow:guides?mean(rows,i+start,20):null}));
  const marks=items.flatMap(({b,fast,slow})=>b?[b[1],b[2],fast??b[3],slow??b[3]]:[]);
  const min=Math.min(...marks)-3,max=Math.max(...marks)+3;
  const step=(width-48)/range,w=Math.max(1,step*.63);
  const x=(i:number)=>(i-start+.5)*step;
  const y=(val:number)=>12+164*(max-val)/(max-min);
  const maxVol=Math.max(10,...items.map(({b})=>b?.[4]??0));
  const focus=items[at-start],bar=focus?.b;
  const delta=bar&&rows[at-1]?100*(bar[3]/rows[at-1]![3]-1):null;
  return <>
    <div className="wi-row">
      <div className="wi-toggle" aria-label="K 線天數" role="group">
        {span.map(n=><button key={n} type="button" aria-pressed={range===n} onClick={()=>{zoom(n);select(63)}}>{n} 日</button>)}
      </div>
      <button type="button" className="wi-button" aria-pressed={guides} onClick={()=>show(v=>!v)}>均線 5 / 20</button>
    </div>
    <div className="wi-readout">
      <b>{tape.dates[at]}</b>
      {bar?<>{levels.map((label,i)=><span key={label}>{label} <strong>{unit(bar[i])}</strong></span>)}
        <span className={delta===null?'':delta>=0?'wi-up':'wi-down'}>{delta===null?'':(delta>0?'+':'')+delta.toFixed(2)+'%'}</span>
        <span>量比 {bar[4]===null?'—':unit(bar[4])+' 倍'}</span>
      </>:<span>當日缺價，保留空白</span>}
    </div>
    <div className="wi-plot" ref={host}>
      <svg viewBox={'0 0 '+width+' 265'} aria-label={ticker+' 相對日 K 線與量比'} role="img"
        onPointerMove={e=>{const rect=e.currentTarget.getBoundingClientRect();
          select(start+Math.max(0,Math.min(range-1,Math.floor((e.clientX-rect.left)*width/rect.width/step))))}}
        onPointerDown={e=>{const rect=e.currentTarget.getBoundingClientRect();
          select(start+Math.max(0,Math.min(range-1,Math.floor((e.clientX-rect.left)*width/rect.width/step))))}}>
        {[0,.25,.5,.75,1].map(f=>{const a=min+f*(max-min);return <g key={f}>
          <line x1={0} x2={width-48} y1={y(a)} y2={y(a)} stroke="#253244"/>
          <text x={width-2} y={y(a)+4} textAnchor="end">{unit(a)}</text>
        </g>})}
        {items.map(({b,i})=>{
          if(!b)return null;
          const [o,h,l,c,v]=b,tone=c>=o?'#45d7b0':'#fa818b',volume=(v??0)/maxVol*38;
          return <g key={i}>
            <line stroke={tone} x1={x(i)} x2={x(i)} y1={y(h)} y2={y(l)} />
            <rect x={x(i)-w/2} y={y(Math.max(o,c))} width={w} height={Math.max(1,Math.abs(y(o)-y(c)))} fill={tone}/>
            <rect x={x(i)-w/2} y={230-volume} width={w} height={volume} fill={tone} opacity=".55"/>
          </g>;
        })}
        {guides&&(['fast','slow'] as const).map(k=><path key={k} d={items.map((v,j)=>{
          const n=v[k];return n===null?'':(items[j-1]?.[k]!=null?'L':'M')+x(v.i)+' '+y(n);
        }).join(' ')} fill="none" stroke={k==='fast'?'#f9b745':'#86baff'} strokeWidth="1.6"/>)}
        <line x1={x(at)} x2={x(at)} y1={0} y2={232} stroke="#cdd8eb" strokeDasharray="3 3"/>
        {bar&&<circle cx={x(at)} cy={y(bar[3])} r={3} fill="#fff"/>}
        <text x={1} y={253}>{tape.dates[start].slice(5)}</text>
        <text x={(width-48)/2} y={253} textAnchor="middle">{tape.dates[64-Math.floor(range/2)].slice(5)}</text>
        <text x={width-48} y={253} textAnchor="end">{tape.asOf.slice(5)}</text>
      </svg>
    </div>
    <input className="wi-slider" type="range" min={start} max={63} value={at} step={1} aria-label="選擇 K 線交易日"
      aria-valuetext={tape.dates[at]} onChange={e=>select(Number(e.target.value))}/>
    {guides&&<div className="wi-row wi-legend"><span>5 日均線 {unit(focus?.fast??null)}</span><span>20 日均線 {unit(focus?.slow??null)}</span></div>}
    <p>以完整 64 日資料中首筆有效收盤為 100，縮放時維持相同基期。指數四捨五入至 0.1。量比相對前 10 個完整交易日。圖上數字為指數，美元報價請見下方外部圖表。</p>
  </>;
}

export function PriceInsights({ticker,model}:{ticker:string;model?:ReleaseInfo}){
  const [open,toggle]=useState(false);
  const {data,phase,retry}=useCandles(open);
  return <details className="panel wi-card wi-chart" onToggle={e=>toggle(e.currentTarget.open)}>
    <summary><span><ChartCandlestick size={18}/> {ticker} 相對 K 線</span><span>量比與均線 <ChevronDown size={16}/></span></summary>
    {open&&<>
      {data&&<p>Yahoo Finance{data.backups?.includes(ticker)?' 與交叉核對備援日線':''} · {data.from} 至 {data.asOf} 美東收盤 · 第 {data.revision} 版
        {model&&!matchesModel(data,model)?' · 與目前模型日期或版本不同':''}{phase!=='verified'?' · 已保存的圖表':''}</p>}
      {data?.rows[ticker]?<CandlePlot tape={data} ticker={ticker} key={data.asOf+'-'+ticker}/>:phase==='loading'?
        <p role="status">正在核對圖表資料…</p>:<p>此檔暫無可核對的 K 線。可使用下方外部行情圖表。</p>}
      {phase==='unavailable'&&<button className="wi-button" type="button" onClick={retry}>重新讀取圖表</button>}
    </>}
  </details>;
}

export function RiskPanel({holdings,model}:{holdings:Holding[];model:ReleaseInfo}){
  const {asOf}=model;
  const enabled=holdings.some(h=>!('paused' in h)&&h.quantity>0);
  const {data,phase,retry}=useRisk(enabled);
  const view=useMemo(()=>exposure(holdings,data,asOf,model),[holdings,data,asOf,model]);
  if(!enabled)return null;
  if(!view)return <p className="wp-warning">尚有未確認的股數或市值，暫停計算整體曝險。</p>;
  const {own,groups,effective,volatility,pairs,missing,diversification}=view;
  return <section className="wi-card wp-card wi-exposure">
    <div className="wi-row"><h2><ShieldCheck size={18}/> 持股風險</h2><span>{asOf} · 按參考市值</span></div>
    <dl className="wi-tiles">
      <div><dt>最大部位 · {own[0].ticker}</dt><dd>{pct(own[0].weight)}</dd></div>
      <div><dt>最大產業 · {groups[0].name}</dt><dd>{pct(groups[0].weight)}</dd></div>
      <div><dt>等效持股數</dt><dd>{effective.toFixed(1)} / {own.length}</dd></div>
      <div><dt>年化波動</dt><dd>{volatility===null?'—':volatility.toFixed(2)+'%'}</dd></div>
    </dl>
    <div className="wi-bars" aria-label="產業權重">{groups.map(g=><div key={g.name}>
      <span>{g.name}</span><span className="wi-track"><i style={{width:pct(g.weight)}}/></span><b>{pct(g.weight)}</b>
    </div>)}</div>
    {own.length>1&&<details><summary>各檔權重與相關性</summary>
      <div className="wi-bars">{own.map(g=><div key={g.ticker}>
        <a href={'#analysis/'+g.ticker}>{g.ticker}</a><span className="wi-track"><i style={{width:pct(g.weight)}}/></span><b>{pct(g.weight)}</b>
      </div>)}</div>
      {!!pairs.length&&<><p>相關性最高的 {pairs.length} 組 · 越接近 +1，同向波動越明顯。</p>
        {pairs.map(r=><div className="wi-pair" key={r.a+'-'+r.b}>
          <span>{r.a} / {r.b}</span><b>{r.correlation.toFixed(3)}</b>
        </div>)}</>}
    </details>}
    {volatility!==null&&data?<p>{data.from} 至 {data.asOf}{data.backups?.length?' · 包含交叉核對的備援行情':''} · 同期 63 日報酬相關係數，按 252 日換算。{pairs[0]?'相關性最高 '+pairs[0].a+' 與 '+pairs[0].b+'（'+pairs[0].correlation.toFixed(3)+'）。':''}
      {diversification!==null?'分散比率 '+diversification.toFixed(2)+'。':''}{phase==='unavailable'?'使用同日快取。':''}</p>:
      <p role="status">{phase==='loading'?'正在計算組合相關性…':!data?'無法取得相關性資料。':data.asOf!==asOf?
        '相關性資料截至 '+data.asOf+'，與估值日期不同。':!matchesModel(data,model)?'同日資料版本尚未同步。':missing.length?'缺少完整歷史或有效變異數 · '+missing.join('、'):'無法核對變異數。'}
        暫不估算整體波動。{phase!=='loading'&&<button type="button" className="wi-button" onClick={retry}>重試</button>}</p>}
    <small>等效持股數為市值權重平方和的倒數。分散比率為加權個股波動除以整體波動。僅計已登錄的股票，未含現金與股息。過去波動不代表未來損失上限。</small>
  </section>;
}
