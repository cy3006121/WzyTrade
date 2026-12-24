"use client";

import { useId, useState, useRef, useEffect, type KeyboardEvent, type PointerEvent } from "react";
import { points, shortDate, type Bar } from "@/lib/market";
import type { TradePlan } from "@/lib/swing";
import {spread, type Marker} from "@/lib/desk-ux";

export function Sparkline({
  values,
  rising,
}: {
  values: number[];
  rising: boolean;
}) {
  const id = "spark" + useId().replace(/:/g, "");
  const min = Math.min(...values),
    span = Math.max(...values) - min || 1;
  const coords = values.map((v, i) => [
    (i / (values.length - 1)) * 236 + 1,
    35 - ((v - min) / span) * 28,
  ]);
  const path = coords
    .map(([x, y], i) => (i ? "L" : "M") + x.toFixed(2) + " " + y.toFixed(2))
    .join(" ");
  const color = rising ? "#10b981" : "#ef5359";
  const last = coords.at(-1)!;
  return (
    <svg
      className="sparkline"
      viewBox="0 0 240 44"
      preserveAspectRatio="none"
      aria-hidden="true"
    >
      <defs>
        <linearGradient id={id} x1="0" x2="0" y1="0" y2="1">
          <stop stopColor={color} stopOpacity=".22" />
          <stop offset="1" stopColor={color} stopOpacity="0" />
        </linearGradient>
      </defs>
      <path d={path + " L237 44 L1 44 Z"} fill={"url(#" + id + ")"} />
      <path
        d={path}
        fill="none"
        stroke={color}
        strokeWidth="1.65"
        strokeLinejoin="round"
        strokeLinecap="round"
        vectorEffect="non-scaling-stroke"
      />
      <circle cx={last[0]} cy={last[1]} r="2" fill={color} />
    </svg>
  );
}

function onChartKey(
  event: KeyboardEvent,
  size: number,
  selected: number,
  update: (i: number | null) => void,
) {
  if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
    event.preventDefault();
    update(
      Math.max(
        0,
        Math.min(size - 1, selected + (event.key === "ArrowLeft" ? -1 : 1)),
      ),
    );
  } else if (event.key === "Escape") update(null);
}
function nearestPoint(
  event: PointerEvent<SVGSVGElement>,
  size: number,
  plotRatio: number,
) {
  const rect = event.currentTarget.getBoundingClientRect();
  return Math.max(
    0,
    Math.min(
      size - 1,
      Math.floor(
        ((event.clientX - rect.left) / (rect.width * plotRatio)) * size,
      ),
    ),
  );
}

export function CandleChart({
  history,
  ticker,
  large = false,
  plan,
  quote,
  cost,
}: {
  history: Bar[];
  ticker: string;
  large?: boolean;
  plan?: Pick<TradePlan,'lower'|'upper'|'tp1'|'tp2'|'stop'>;
  quote?: {label:string; price:number;day:string};
  cost?: number;
}) {
  const [cursor, setCursor] = useState<number | null>(null);
  const bars = history.slice(large ? -48 : -34);
  const annotated=Boolean(large&&plan);
  const ref=useRef<HTMLDivElement>(null);
  const [measured,resize]=useState(600);
  useEffect(()=>{
    const node=ref.current;
    if(!annotated||!node)return;
    const measure=()=>resize(Math.max(212,Math.floor(node.getBoundingClientRect().width)));
    measure();
    if(typeof ResizeObserver==='undefined')return;
    const observer=new ResizeObserver(measure);
    observer.observe(node);
    return ()=>observer.disconnect();
  },[annotated]);
  const width=annotated?measured:large?700:410;
  const height=annotated?338:large?250:122;
  if(!bars.length)return <p className="live-empty">沒有可用的日 K 資料。</p>;
  const last=bars.at(-1)!;
  const here=quote||{label:'收盤',price:last.close,day:last.date};
  const levels:Marker[]=plan&&large?[
    {label:'目標二',price:plan.tp2,color:'#42deb1'},
    {label:'目標一',price:plan.tp1,color:'#42deb1'},
    {label:'上緣',price:plan.upper,color:'#ffbe50'},
    {label:'下緣',price:plan.lower,color:'#ffbe50'},
    {label:'止損',price:plan.stop,color:'#ff7c84'},
    {label:here.label,price:here.price,color:'#68c7ff'},
    ...(cost&&cost>0?[{label:'成本',price:cost,color:'#c5a9ff'}]:[])
  ]:[];
  const rail=Math.min(Math.floor(width*.49),Math.max(124,...levels.map(l=>67+points(l.price).length*8)));
  const plotW=width-(annotated?rail+12:large?62:48);
  const top=large?17:11,bottom=annotated?265:height*.73;
  const highest=Math.max(...bars.map(b=>b.high),plan?.tp2??-Infinity,...levels.map(l=>l.price));
  const lowest=Math.min(...bars.map(b=>b.low),plan?.stop??Infinity,...levels.map(l=>l.price));
  const padding = (highest - lowest) * 0.1 || 1;
  const low = lowest - padding,
    high = highest + padding;
  const y = (v: number) => bottom - ((v - low) / (high - low)) * (bottom - top);
  const step = (plotW - 9) / bars.length,
    x = (i: number) => 5 + step * (i + 0.5);
  const widestVolume = Math.max(1,...bars.map((b) => b.volume));
  const ma = bars
    .map((_, i) => {
      const end = history.length - bars.length + i + 1;
      const samples = history.slice(Math.max(0, end - 5), end);
      return (
        (i ? "L" : "M") +
        x(i).toFixed(1) +
        "," +
        y(samples.reduce((n, b) => n + b.close, 0) / samples.length).toFixed(1)
      );
    })
    .join(" ");
  const selected =
    cursor === null ? null : bars[Math.min(cursor, bars.length - 1)];
  const marks=spread(levels,y,15,bottom,27);
  const read=selected||last;
  const inspect=(e:PointerEvent<SVGSVGElement>)=>{
    const box=e.currentTarget.getBoundingClientRect();
    const px=(e.clientX-box.left)*width/box.width;
    if(px<=plotW)setCursor(Math.max(0,Math.min(bars.length-1,Math.floor((px-5)/step))));
  };
  return (
    <div
      ref={ref}
      className={"candle-plot" + (large ? " expanded-chart" : "")+(annotated?' ux-chart':'')}
      role="group"
      aria-label={ticker + " 日 K 線圖"}
    >
      {annotated&&<div className="ux-readout" aria-live="polite">
        <b>{read.date}</b><span>開 {points(read.open)}</span><span>高 {points(read.high)}</span>
        <span>低 {points(read.low)}</span><span>收 {points(read.close)}</span>
      </div>}
      {!annotated&&selected && (
        <div className="chart-readout">
          <b>{shortDate(selected.date)}</b>
          <span>開 {points(selected.open)}</span>
          <span>高 {points(selected.high)}</span>
          <span>低 {points(selected.low)}</span>
          <span>收 {points(selected.close)}</span>
        </div>
      )}
      <svg
        viewBox={"0 0 " + width + " " + height}
        preserveAspectRatio="none"
        tabIndex={0}
        role="img"
        aria-label={
          ticker +
          " 日 K 與五日均線，左右方向鍵可檢視各日價格" +
          (selected
            ? "，" + selected.date + " 收盤 " + points(selected.close)
            : "")
        }
        onPointerMove={inspect}
        onPointerDown={inspect}
        onPointerLeave={e=>{if(e.pointerType==='mouse')setCursor(null)}}
        onPointerCancel={()=>setCursor(null)}
        onBlur={() => setCursor(null)}
        onKeyDown={(e) =>
          onChartKey(e, bars.length, cursor ?? bars.length - 1, setCursor)
        }
      >
        {[0, 0.5, 1].map((f) => (
          <g key={f}>
            <line
              x1="0"
              x2={plotW}
              y1={top + f * (bottom - top)}
              y2={top + f * (bottom - top)}
              className="chart-grid"
            />
            {!annotated&&<text
              x={plotW + 6}
              y={top + f * (bottom - top) + 3}
              className="axis-text"
            >
              {(high - (high - low) * f).toFixed(large ? 2 : 1)}
            </text>}
          </g>
        ))}
        {[0.08, 0.32, 0.56, 0.8].map((f) => (
          <line
            key={f}
            x1={plotW * f}
            x2={plotW * f}
            y1="0"
            y2={height - 12}
            className="chart-grid vertical-grid"
          />
        ))}
        {plan&&<rect x={0} y={y(plan.upper)} width={plotW}
          height={Math.max(1,y(plan.lower)-y(plan.upper))} fill="#f59e0b" opacity={.16}/>}
        {bars.map((b, i) => {
          const color = b.close >= b.open ? "#10b981" : "#ec5863";
          const volumeH = (b.volume / widestVolume) * (large ? 28 : 13);
          return (
            <g key={b.date} fill={color}>
              <line
                x1={x(i)}
                x2={x(i)}
                y1={y(b.high)}
                y2={y(b.low)}
                stroke={color}
                strokeWidth={large ? 1.4 : 1.15}
              />
              <rect
                x={x(i) - step * 0.29}
                y={Math.min(y(b.open), y(b.close))}
                width={step * 0.58}
                height={Math.max(1.4, Math.abs(y(b.open) - y(b.close)))}
              />
              <rect
                x={x(i) - step * 0.29}
                y={height - 15 - volumeH}
                width={step * 0.58}
                height={volumeH}
                opacity=".34"
              />
            </g>
          );
        })}
        <path
          d={ma}
          stroke="#d3a748"
          strokeWidth={large ? 1.65 : 1.25}
          fill="none"
          strokeLinejoin="round"
        />
        {annotated?marks.map(l=><g key={l.label}>
          <line x1={0} x2={plotW} y1={l.origin} y2={l.origin} stroke={l.color} opacity={.86}
            strokeWidth={1.15} strokeDasharray={l.label===here.label?'2 2':l.label==='成本'?'8 3 2 3':'5 4'}/>
          <path d={'M'+plotW+' '+l.origin+'L'+(plotW+12)+' '+l.at} fill="none" stroke={l.color}/>
          <rect x={plotW+12} width={rail-1} y={l.at-11.5} height={23} rx={4}
            fill={l.color} fillOpacity={.11} stroke={l.color} strokeOpacity={.3}/>
          <text x={plotW+17} y={l.at+4.5} fontSize={13} fontWeight={600} fill={l.color}>{l.label}</text>
          <text x={width-6} y={l.at+4.5} fontFamily="var(--mono)" fontSize={13} textAnchor="end"
            textLength={Math.min(rail-57,points(l.price).length*8)} lengthAdjust="spacingAndGlyphs"
            fill={l.color}>{points(l.price)}</text>
        </g>):<>
        <line
          x1={x(bars.length - 1)}
          x2={plotW + 3}
          y1={y(last.close)}
          y2={y(last.close)}
          stroke="#3d9c84"
          strokeDasharray="2 2"
        />
        <rect
          x={plotW + 2}
          y={y(last.close) - 6}
          width={width - plotW - 3}
          height="13"
          rx="2"
          fill="#155047"
        />
        <text x={plotW + 6} y={y(last.close) + 3.2} className="price-text">
          {last.close.toFixed(2)}
        </text>
        </>}
        {[0, Math.floor(bars.length / 2), bars.length - 1].map((i, j) => (
          <text
            key={j}
            x={j === 0 ? 2 : j === 2 ? plotW : x(i)}
            y={height - 2}
            textAnchor={j === 0 ? "start" : j === 2 ? "end" : "middle"}
            className="axis-text"
          >
            {shortDate(bars[i].date)}
          </text>
        ))}
        {cursor !== null && (
          <line
            x1={x(cursor)}
            x2={x(cursor)}
            y1="4"
            y2={height - 13}
            stroke="#cbd5e1"
            strokeDasharray="3 3"
            opacity=".6"
          />
        )}
      </svg>
      {annotated&&plan&&<>
        <div className="ux-chart-key">
          <span>買入區間 <b>{points(plan.lower)} – {points(plan.upper)}</b></span>
          <span>止損 <b>{points(plan.stop)}</b></span><span>目標一 <b>{points(plan.tp1)}</b></span><span>目標二 <b>{points(plan.tp2)}</b></span>
          <span>{here.day} {here.label} <b>{points(here.price)}</b></span>
          {cost!=null&&<span>個人買入成本 <b>{points(cost)}</b></span>}
        </div>
        <p className="ux-note">觸碰或滑動 K 棒查看當日開高低收，也可用左右方向鍵。金色曲線為五日均線，價格單位為美元。</p>
      </>}
    </div>
  );
}

export function SessionChart({
  values,
  rising,
}: {
  values: number[];
  rising: boolean;
}) {
  const [cursor, setCursor] = useState<number | null>(null);
  const id = "session" + useId().replace(/:/g, "");
  const low = Math.min(...values),
    high = Math.max(...values);
  const x = (i: number) => 8 + (i / (values.length - 1)) * 553;
  const y = (v: number) => 180 - ((v - low) / (high - low || 1)) * 154;
  const path = values
    .map((v, i) => (i ? "L" : "M") + x(i).toFixed(1) + " " + y(v).toFixed(1))
    .join(" ");
  const color = rising ? "#10b981" : "#ef4444";
  const current = cursor ?? values.length - 1;
  const minute = Math.round(570 + (current / (values.length - 1)) * 390);
  const clock =
    Math.floor(minute / 60)
      .toString()
      .padStart(2, "0") +
    ":" +
    (minute % 60).toString().padStart(2, "0");
  return (
    <div className="session-chart">
      <div className="session-reading">
        <span>美東 {clock}</span>
        <strong>{points(values[current])}</strong>
      </div>
      <svg
        viewBox="0 0 640 212"
        preserveAspectRatio="none"
        role="img"
        tabIndex={0}
        aria-label={
          "指數分時走勢，美東 " + clock + "，" + points(values[current])
        }
        onPointerMove={(e) =>
          setCursor(nearestPoint(e, values.length, 565 / 640))
        }
        onPointerLeave={() => setCursor(null)}
        onKeyDown={(e) => onChartKey(e, values.length, current, setCursor)}
        onBlur={() => setCursor(null)}
      >
        <defs>
          <linearGradient id={id} x1="0" x2="0" y1="0" y2="1">
            <stop stopColor={color} stopOpacity=".28" />
            <stop offset="1" stopColor={color} stopOpacity=".016" />
          </linearGradient>
        </defs>
        {[0, 0.25, 0.5, 0.75, 1].map((v) => (
          <g key={v}>
            <line
              x1="8"
              x2="561"
              y1={26 + 154 * v}
              y2={26 + 154 * v}
              className="chart-grid"
            />
            <text x="572" y={30 + 154 * v} className="axis-text">
              {points(high - (high - low) * v)}
            </text>
          </g>
        ))}
        <path d={path + " L561 184 L8 184 Z"} fill={"url(#" + id + ")"} />
        <path
          d={path}
          fill="none"
          stroke={color}
          strokeWidth="2.1"
          strokeLinejoin="round"
        />
        {["09:30", "11:40", "13:50", "16:00"].map((t, i) => (
          <text
            key={t}
            x={8 + i * 184.3}
            y="206"
            textAnchor={i === 0 ? "start" : i === 3 ? "end" : "middle"}
            className="axis-text"
          >
            {t}
          </text>
        ))}
        <line
          x1={x(current)}
          x2={x(current)}
          y1="15"
          y2="184"
          stroke={color}
          strokeDasharray="3 4"
          opacity=".6"
        />
        <circle cx={x(current)} cy={y(values[current])} r="3.7" fill={color} />
      </svg>
    </div>
  );
}
