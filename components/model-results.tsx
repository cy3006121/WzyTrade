'use client';
import { useState } from 'react';
import { BrainCircuit, ChartNoAxesCombined, ChevronRight } from 'lucide-react';
import { Modal } from './interface';
import { percent, type Bar } from '@/lib/market';

export type Snapshot = {
  asOf: string; rank: number; eligible: number; close: number; atr: number;
  rsi: number; volumeRatio: number; bars: Bar[];
};
type Metrics = {
  plans: number; trades: number; cancelled: number; winPct: number;
  avgPct: number; p05Pct: number;
};
type Comparison = {model: Metrics; stress: Metrics};
export type Selection = {
  session_date: string; model_version: string; selected: number;
  summary: {
    covered: number; universe: number; eligible: number; considered: number;
    blocked: number; source: string; missing: string[];
    model: {
      algorithm: string; lookback: number; features: number; costPct: number;
      fit: {rows: number; start: string; through: string};
      test: {start: string; lastSignal: string; through: string; sessions: number};
      holdout: Comparison; momentum20: Comparison;
    };
  };
};
export function ModelResults({run, latest}: {run: Selection; latest?: string}) {
  const [show, setShow] = useState(false);
  const s = run.summary, m = s.model, test = m.test, h = m.holdout.model;
  const name = m.algorithm === 'ridge' ? '嶺迴歸' : '梯度提升樹';
  const comparisons: [string, Metrics][] = [
    [name, h], [name + ' · 保守', m.holdout.stress],
    ['20 日動能', m.momentum20.model], ['動能 · 保守', m.momentum20.stress],
  ];
  return (
    <>
      <div className="model-strip">
        <div className="model-title"><BrainCircuit size={18} />盤後選股</div>
        <div className="model-counts">
          <span>資料完整 <b>{s.covered}/{s.universe}</b></span>
          <span>符合條件 <b>{s.eligible}</b></span>
          <span>入選 <b>{run.selected}</b> 檔</span>
          <span>每產業最多 1 檔</span>
        </div>
        <button type="button" onClick={()=>setShow(true)} aria-haspopup="dialog">
          <ChartNoAxesCombined size={15} />選股方法與回測<ChevronRight size={14}/>
        </button>
      </div>
      {latest && latest > run.session_date && (
        <p className="model-warning" role="status">最新交易日尚無選股結果。下方保留 {run.session_date} 的計畫與原始價位。</p>
      )}
      {show && (
        <Modal wide title="每日選股與歷史回測" label="短線計畫" onClose={()=>setShow(false)}>
          <div className="model-rules model-report">
            <h3>每天如何選股</h3>
            <p>美股收盤後，從固定的 {s.universe} 檔美股取最近 {m.lookback} 個交易日的日線。用 {m.features} 個價量、波動與相對 SPY 強弱指標，預估相對同日股票的風險調整報酬。分數只用來排名，不能當成上漲機率。</p>
            <p>本次 {s.eligible} 檔通過股價、流動性與波動篩選。取前 25% 共 {s.considered} 檔，排除 {s.blocked} 檔已有計畫的股票，同產業只留 1 檔，最多發布 3 檔。若 SPY 缺資料或完整個股少於 90%，暫停發布。</p>
            {s.missing.length>0 && <p>缺少資料的股票有 {s.missing.join('、')}。</p>}
            <h3>保留測試 · {test.sessions} 個交易日</h3>
            <p>訊號日從 {test.start} 到 {test.lastSignal}，結算至 {test.through}。{name} 共產生 {h.plans} 筆計畫，其中 {h.cancelled} 筆未進場。下表只統計模擬成交，每筆扣除來回 {m.costPct.toFixed(2)}% 成本。</p>
            <div className="model-table">
              <table aria-label="模型與動能策略的模擬成交比較">
                <thead><tr><th>策略</th><th>成交</th><th>勝率</th><th>單筆平均</th><th>第 5 百分位</th></tr></thead>
                <tbody>{comparisons.map(([label,x])=>(
                  <tr key={label}><th scope="row">{label}</th><td>{x.trades}</td>
                    <td>{x.winPct.toFixed(2)}%</td>
                    <td className={x.avgPct >= 0 ? 'gain' : 'loss'}>{percent(x.avgPct)}</td>
                    <td>{percent(x.p05Pct)}</td></tr>
                ))}</tbody>
              </table>
            </div>
            <p>第 5 百分位表示約每 100 筆有 5 筆的報酬落在該值以下。這組測試中，模型的平均報酬比 20 日動能高，但虧損較重的交易也跌得更深。</p>
            <p>一般情境依網站的 3 日進場、15 日結算規則。保守情境計入觸價後跌破買入區間的交易，盤中進場當天用收盤確認止盈，跳空跌破止損以較差的開盤價結算。動能組按過去 20 日漲幅排序，其他規則相同。</p>
            <h3>讀懂卡片</h3>
            <p>右側排名以所有符合條件的股票計算。卡片按入選順序排列。加減分項目列出影響評分的指標，無法保證後續漲跌。股價劇烈回落也可能提高分數。模型未納入財報與新聞。</p>
            <p>以訊號日收盤價為基準，用 14 日平均真實波幅（ATR）設定買入區間 −0.9 至 +0.1 ATR、止損 −2 ATR，以及兩段止盈 +1.8 和 +3 ATR。預估漲跌幅與風險報酬比按買入區間中點計算，風險報酬比採用第一目標。</p>
            <h3>資料與限制</h3>
            <p>展示卡片使用{s.source}。歷史回測另以 2020–2024 年資料訓練、2025 年比較模型，最終用截至 {m.fit.through} 的 {m.fit.rows.toLocaleString('en-US')} 筆樣本擬合。展示期間的行情與模型權重固定。</p>
            <p>股票池按目前名單回推，可能有倖存者偏差。交易會重疊，未模擬資金配置或稅負。單筆報酬無法直接當作投資組合報酬。歷史模擬與上線後的追蹤統計分開，未來可能虧損。</p>
          </div>
        </Modal>
      )}
    </>
  );
}
export function Indicators({snap}:{snap: Snapshot}) {
  return <div className="snapshot-metrics">
    <span>14 日強弱<b>{snap.rsi.toFixed(1)}</b></span>
    <span>量比<b>{snap.volumeRatio.toFixed(2)}×</b></span>
    <span>波幅占股價<b>{(snap.atr/snap.close*100).toFixed(1)}%</b></span>
  </div>;
}
