'use client';
import {useState} from 'react';
import archive from '@/lib/market-trends.json';
import type {Official} from './use-official';
import {marketTime,type Market} from '@/lib/live-feed';
import './market-trends.css';

const pct=(value:number)=>(value>0?'+':'')+value.toFixed(2)+'%';
const tone=(value:number)=>value>0?'positive':value<0?'negative':'';
type Series=typeof archive.series[number];

function relative(row:Series,days:number) {
  const points=row.values.slice(-days-1);
  return points.map(value=>100*(value/points[0]-1));
}

function TrendChart({row,days,dates,spy}:{row:Series;days:number;dates:string[];spy:Series}) {
  const [cursor,move]=useState<number|null>(null);
  const labels=dates.slice(-days-1), selected=relative(row,days), market=relative(spy,days);
  const index=cursor??days;
  const minimum=Math.floor(Math.min(...selected,...market));
  const maximum=Math.max(minimum+1,Math.ceil(Math.max(...selected,...market)));
  const x=(i:number)=>i/days*100;
  const y=(value:number)=>(maximum-value)/(maximum-minimum)*100;
  const path=(values:number[])=>values.map((v,i)=>x(i)+','+y(v)).join(' ');
  return <div className="wm-trend-chart">
    <div className="wm-legend" aria-live="polite">
      <span className="wm-selected">{row.name} <b>{pct(selected[index])}</b></span>
      <span>SPY <b>{pct(market[index])}</b></span>
      <time>{labels[index]}</time>
    </div>
    <div className="wm-plot">
      {[maximum,(maximum+minimum)/2,minimum].map(v=>
        <div key={v} className="wm-gridline" style={{top:y(v)+'%'}}><span>{v}%</span></div>)}
      <svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
        <line x1="0" x2="100" y1={y(0)} y2={y(0)} stroke="#66768c" strokeDasharray="4 5"/>
        <polyline points={path(market)} stroke="#85b5ff"/>
        <polyline points={path(selected)} stroke="var(--gold)"/>
      </svg>
      <i className="wm-cursor" style={{left:x(index)+'%'}}/>
      {[selected,market].map((values,i)=><i key={i} className="wm-dot"
        style={{left:x(index)+'%',top:y(values[index])+'%',background:i?'#85b5ff':'var(--gold)'}}/>)}
      <input type="range" min="0" max={days} value={index} aria-label="查詢歷史交易日"
        aria-valuetext={labels[index]+' '+row.name+' '+pct(selected[index])+' SPY '+pct(market[index])}
        onChange={e=>move(e.currentTarget.valueAsNumber)}
        onPointerMove={e=>{
          if(e.pointerType!=='mouse')return;
          const rect=e.currentTarget.getBoundingClientRect();
          move(Math.round(Math.max(0,Math.min(1,(e.clientX-rect.left)/rect.width))*days));
        }}
        onPointerLeave={e=>{if(e.pointerType==='mouse')move(null)}}
        onBlur={()=>move(null)}/>
    </div>
    <div className="wm-time-axis">
      {[0,Math.floor(days/2),days].map(i=><span key={i}>{labels[i].slice(5).replace('-','/')}</span>)}
    </div>
  </div>;
}

export function MarketTrends({model,market,lean}:{model:Official['model'];market:Market|null;lean?:Official['trend']}){
  const [days,change]=useState(20);
  const [symbol,select]=useState('all');
  const publication=lean?.data&&(!model.data||lean.data.asOf>model.data.asOf||
    lean.data.asOf===model.data.asOf&&(lean.data.revision??0)>(model.data.revision??0))?lean:model;
  const current=publication.data?.trends;
  const {dates,series}=current??archive;
  const [spy,pool,...sectors]=series;
  const row=series.find(r=>r.id===symbol)??pool;
  const gain=(s:Series)=>relative(s,days)[days];
  const [historic,switchOrder]=useState(false);
  const today=market&&!historic;
  const order=(s:Series)=>today ? market.groups[s.id].changePct??-Infinity : gain(s);
  const sorted=sectors.slice().sort((a,b)=>order(b)-order(a));
  const active=market?.groups[row.id];
  return <div className="wm-trends">
    <div className="wm-archive">
      <span>歷史走勢 · 截至 {dates.at(-1)} 美東收盤
        {publication.phase==='unavailable'&&' · 連線失敗，保留既有走勢'}
        {publication.data&&!current&&' · 最新一期資料不足'}
      </span>
      <div className="wm-range" role="group" aria-label="走勢期間">
        {[5,20,63].map(d=><button type="button" key={d} aria-pressed={days===d} onClick={()=>change(d)}>{d} 日</button>)}
      </div>
    </div>
    <div className="wm-comparison">
      <div className="wm-compare-main">
        <div className="wm-compare-head">
          <h4>{row.name} <small>等權 · {row.count} / {row.total} 檔</small></h4>
          <button type="button" aria-pressed={row===pool} onClick={()=>select(pool.id)}>全股票池</button>
        </div>
        {active&&market&&<p className="wm-session">
          {market.asOf} · {active.count}/{active.total} 檔 · 較前收
          {active.changePct!==null?<b className={tone(active.changePct)}> {pct(active.changePct)}</b>:' 暫缺'}
          {active.at&&' · 最早 '+marketTime(active.at)+' ET'}
        </p>}
        <TrendChart key={row.id+days+dates.at(-1)} row={row} days={days} dates={dates} spy={spy}/>
        <p>拖曳圖表可查每日累積漲跌。選取產業可與標普 500 ETF（SPY）比較。</p>
      </div>
      <div className="wm-industry">
        <h4>11 大產業 <small>{today?market.asOf+' 較前收':'近 '+days+' 個交易日漲跌'}</small></h4>
        {market&&<div className="wm-range" role="group" aria-label="產業漲跌期間">
          <button type="button" aria-pressed={!historic} onClick={()=>switchOrder(false)}>單日</button>
          <button type="button" aria-pressed={historic} onClick={()=>switchOrder(true)}>近 {days} 日</button>
        </div>}
        <div className="wm-sectors" role="group" aria-label="選擇產業比較">
          {sorted.map(sector=>{
            const value=order(sector);
            return <button type="button" key={sector.id} aria-pressed={sector===row}
              onClick={()=>select(sector.id)}>{sector.name}
              {Number.isFinite(value)?<b className={tone(value)}>{pct(value)}</b>:<small>暫缺</small>}</button>
          })}
        </div>
      </div>
    </div>
    <p className="wm-method">{current?publication.data?.source:'Yahoo Finance'} 歷史日線 · 取股票池內近 63 日行情完整的 {pool.count} 檔，每日等權計算，未含股息。
      {current&&'個股補發時沿用原指數成分，歷史走勢檔數可能少於最新行情。'}
      {market&&'單日漲跌只統計有當日報價和前收的股票，可能延遲。'}產業走勢與 ETF 報價分開顯示。</p>
  </div>;
}
