"use client";

import { useState } from "react";
import {
  ArrowDownRight,
  ArrowUpRight,
  Cpu,
  Grid2X2,
  LayoutGrid,
  ListOrdered,
  Newspaper,
} from "lucide-react";
import {
  marketIndices,
  marketSectors,
  percent,
  points,
  recaps,
  signed,
  type IndexQuote,
  type RecapDate,
} from "@/lib/market";
import { DatePicker, SectionHeading } from "./interface";
import { Sparkline } from "./charts";

function Indices({
  date,
  inspect,
}: {
  date: RecapDate;
  inspect: (quote: IndexQuote) => void;
}) {
  return (
    <div className="index-grid" aria-label="五大指數收盤行情">
      {marketIndices(date).map((quote) => {
        const up = quote.change >= 0;
        return (
          <button
            key={quote.symbol}
            className={"index-card " + (up ? "up-card" : "down-card")}
            onClick={() => inspect(quote)}
            aria-label={"查看 " + quote.name + " 分時走勢"}
          >
            <div className="index-content">
              <div className="index-heading">
                <b>{quote.name}</b>
                <span>{quote.symbol}</span>
              </div>
              <div className="index-price">{points(quote.close)}</div>
              <div className={"index-move " + (up ? "gain" : "loss")}>
                <span>
                  {up ? (
                    <ArrowUpRight size={13} />
                  ) : (
                    <ArrowDownRight size={13} />
                  )}{" "}
                  {percent(quote.pct)}
                </span>
                <small>{signed(quote.change)}</small>
              </div>
            </div>
            <Sparkline values={quote.values} rising={up} />
          </button>
        );
      })}
    </div>
  );
}
function Briefing({ date }: { date: RecapDate }) {
  return (
    <article className="panel briefing">
      <div className="panel-heading">
        <div className="panel-title">
          <Newspaper size={17} />
          <h3>盤後 3 分鐘焦點</h3>
        </div>
        <span className="panel-tag">3 則焦點</span>
      </div>
      <ul className="brief-list">
        {recaps[date].map((item, i) => (
          <li key={item.title}>
            <span className={"brief-tag tag-" + i}>{item.category}</span>
            <div>
              <h4>{item.title}</h4>
              <p>{item.text}</p>
            </div>
          </li>
        ))}
      </ul>
    </article>
  );
}
function tileColor(pct: number) {
  if (pct > 1.5) return "#0e805e";
  if (pct > 1.0) return "#146c53";
  if (pct > 0.78) return "#19614c";
  if (pct > 0.5) return "#205c4c";
  if (pct > 0.28) return "#245343";
  if (pct >= 0) return "#2b493d";
  if (pct < -0.85) return "#883f43";
  if (pct < -0.5) return "#754046";
  if (pct < -0.27) return "#633c43";
  return "#553b42";
}
function Heatmap({ date }: { date: RecapDate }) {
  const [mode, setMode] = useState<"map" | "list">("map");
  const [selection, setSelection] = useState<string | null>(null);
  const sectors = marketSectors(date);
  const ranked = [...sectors].sort((a, b) => b.pct - a.pct);
  const active = sectors.find((s) => s.key === selection);
  const choose = (key: string) => setSelection(selection === key ? null : key);
  return (
    <article className="panel heatmap-panel">
      <div className="panel-heading">
        <div className="panel-title">
          <Grid2X2 size={17} />
          <h3>11 大板塊熱力圖</h3>
        </div>
        <div className="view-switch" role="group" aria-label="板塊視圖">
          <button
            title="熱力圖"
            aria-label="顯示熱力圖"
            aria-pressed={mode === "map"}
            onClick={() => setMode("map")}
          >
            <LayoutGrid size={14} />
          </button>
          <button
            title="漲跌幅排行"
            aria-label="顯示板塊排行"
            aria-pressed={mode === "list"}
            onClick={() => setMode("list")}
          >
            <ListOrdered size={15} />
          </button>
        </div>
      </div>
      {mode === "map" ? (
        <div className="sector-map">
          {sectors.map((s) => (
            <button
              key={s.key}
              style={{ gridArea: s.key, backgroundColor: tileColor(s.pct) }}
              className={
                "sector-tile tile-" +
                s.key +
                (selection === s.key ? " chosen" : "")
              }
              aria-pressed={selection === s.key}
              aria-label={s.name + "，" + s.etf + "，" + percent(s.pct)}
              onClick={() => choose(s.key)}
              title={s.etf + " · " + s.name + " " + percent(s.pct)}
            >
              {s.key === "tech" && (
                <>
                  <small className="tech-symbol">
                    <Cpu size={15} />
                    XLK
                  </small>
                  <Cpu
                    className="tech-watermark"
                    size={78}
                    strokeWidth={0.85}
                  />
                </>
              )}
              <span className="tile-text">
                <span>{s.name}</span>
                <b>{percent(s.pct)}</b>
              </span>
            </button>
          ))}
        </div>
      ) : (
        <div className="sector-ranking">
          {ranked.map((s, i) => (
            <button
              key={s.key}
              onClick={() => choose(s.key)}
              aria-pressed={selection === s.key}
              className={selection === s.key ? "chosen" : ""}
            >
              <span className="rank-num">{String(i + 1).padStart(2, "0")}</span>
              <span>{s.name}</span>
              <i>
                <em
                  style={{
                    width:
                      (Math.abs(s.pct) /
                        Math.max(...sectors.map((sc) => Math.abs(sc.pct)))) *
                        100 +
                      "%",
                    background: s.pct >= 0 ? "#10b981" : "#ef4444",
                  }}
                />
              </i>
              <b className={s.pct >= 0 ? "gain" : "loss"}>{percent(s.pct)}</b>
            </button>
          ))}
        </div>
      )}
      <div className="heatmap-footer">
        <span aria-live="polite">
          {active
            ? active.etf +
              " · " +
              active.name +
              " " +
              percent(active.pct) +
              " · 第 " +
              (ranked.findIndex((s) => s.key === active.key) + 1) +
              " 名"
            : "單日漲跌幅"}
        </span>
        <div className="heat-legend">
          <span>弱</span>
          <i />
          <span>強</span>
        </div>
      </div>
    </article>
  );
}
export function MarketOverview({
  date,
  change,
  inspect,
}: {
  date: RecapDate;
  change: (d: RecapDate) => void;
  inspect: (q: IndexQuote) => void;
}) {
  return (
    <section id="overview" aria-label="每日盤後覆盤">
      <SectionHeading
        main
        english="美股盤後覆盤"
        title="市場概況"
        action={<DatePicker date={date} change={change} />}
      />
      <Indices date={date} inspect={inspect} />
      <div className="recap-panels">
        <Briefing date={date} />
        <Heatmap key={date} date={date} />
      </div>
    </section>
  );
}
