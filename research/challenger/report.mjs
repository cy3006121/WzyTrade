// Derive the public tables exclusively from the reviewed aggregate files.
import {readFileSync,writeFileSync} from 'node:fs';
import {pathToFileURL} from 'node:url';
import {resolve} from 'node:path';
import {provenance,readJSON,root,hash} from './data.mjs';
import {failures} from './compare.mjs';
import {implementationDigest} from './shadow.mjs';

const f=(n,k=2)=>Number.isFinite(n)?n.toFixed(k):'—';
const pct=n=>Number.isFinite(n)?f(n)+'%':'—';
const ic=n=>f(n,4);
const ci=v=>v?v.ci95.map(ic).join(' 至 '):'資料不足';
const row=fields=>'| '+fields.join(' | ')+' |';
const pair=(r,k,format=pct)=>format(r.base[k])+' → '+format(r.candidate[k]);
const names={short:'短期',medium:'中期',long:'長期'};
const title=(k,p)=>(k==='equity'?'個股':'波段')+names[p];
const scenarios={standard:'單邊 10 bp',double:'單邊 20 bp',slippage:'10 bp ＋ 20 bp 滑價'};
const group={
  IC_NONPOSITIVE:'IC 非正',IC_UNCERTAIN:'IC 證據不足',YEAR_IC:'分年 IC 落後',
  MAE:'MAE 未勝雙基準',MAE_UNCERTAIN:'MAE 改善不確定',SHARPE:'Sharpe 未提高',
  TOO_FEW_ROUNDS:'輪次不足',DRAWDOWN:'回撤增加',RETURN:'報酬未過門檻',INCOMPLETE:'缺少完整結果'
};
export function render(){
  const data=readJSON(root+'results.json'),dev=readJSON(root+'development.json');
  if(JSON.stringify(provenance())!==JSON.stringify(data.inputs)||data.codeSha256!==implementationDigest()||
    data.developmentSha256!==hash(readFileSync(root+'development.json')))throw Error('Broken research lock');
  const rows=[];
  for(const k of ['equity','swing'])for(const [p,batch] of Object.entries(data.periods)){
    const r=batch.records[k];
    if(JSON.stringify(failures(k,r))!==JSON.stringify(r.vetoes)||r.design!==dev.periods[p].selected[k]||
       r.deployment!=='KEEP_BASELINE'||r.forward.verified||!r.vetoes.length||r.historicalPass)
      throw Error('Unexpected evaluation state');
    rows.push({k,p,r,name:title(k,p),a:r.all,s:r.portfolios.standard});
  }
  const lines=[
    '# 個股與波段模型比較報告','',
    '**本次六項候選均未通過。保留 H1 與 P1。** 合併期間為 2025 年起至 2026 年 12 月 18 日可完整結算的訊號。這是歷史時序樣本外重播，既有模型研究看過這段行情。不能當作上線後績效。','',
    '以下箭頭由原策略指向候選。個股比較 H1 與 H2，波段比較 H1 排序的 P1 與獨立估計波段損益的 S2。先核對各期配對預測，再比較每日盯市的獨立投組。','',
    '## 基準成本下的投組結果','',
    '| 任務 | 完整輪次 | 累計淨報酬 | SPY | 最大回撤 | Sharpe | 成交筆數 |',
    '|---|---:|---:|---:|---:|---:|---:|',
    ...rows.map(({name,s})=>row([name,s.base.rounds,pair(s,'netPct'),pct(s.spy.netPct),
      pair(s,'maxDrawdownPct'),pair(s,'sharpe',v=>f(v)),pair(s,'trades',String)])),'',
    '起始資產各 100,000 美元，每邊 10 個基點。SPY 也按整輪持有並付費。各期間結束日不同，報酬未年化，不宜直接跨期排名。中期僅七輪，長期僅一輪，均未達八輪最低要求。','',
    '## 樣本及到期狀態','',
    '| 期間 | 訊號日數 | 到期配對 | 未到期 | 標籤缺價 | 投組首日 | 投組末日 | 最後觀察日有效檔數 |',
    '|---|---:|---:|---:|---:|---|---|---:|',
    ...rows.filter(o=>o.k==='equity').map(({p,a,s})=>row([names[p],a.sessions,a.n,a.pending,a.missing,
      s.base.from,s.base.to,data.periods[p].latest.coverage])),'',
    '兩任務共用同一期可評估股票，表內筆數沒有重複相加。標籤缺價只計已具備特徵且已到期的預測，與原始日線的 397 個缺口口徑不同。未到期不計為零。','',
    '## 逐日排名與統計不確定性','',
    '| 任務 | 設計 | 平均 IC 原 → 新 | 差值 95% 區間 | 六項同時下界 | 2025 原 → 新 | 2026 原 → 新 |',
    '|---|---|---:|---:|---:|---:|---:|',
    ...rows.map(({name,r,a})=>{
      const both=y=>y.n?ic(y.baseIC)+' → '+ic(y.candidateIC):'未到期';
      return row([name,r.design,both(a),ci(a.icChange),ic(a.icChange?.simultaneousLower),both(r.years[2025]),both(r.years[2026])]);
    }),'',
    '按訊號年份分組，跨年到期仍屬原訊號年。IC 是同日預測與實現值的 Spearman 相關，再對日期平均。配對循環區塊重抽 10,000 次，區塊長 3、13、51 個取樣日，另以 Bonferroni 校正六項比較。長期不足四區塊，無法估計區間。','',
    '| 任務 | 原 MAE | 新 MAE | 零預測 MAE | 原方向命中 | 新方向命中 | MAE 改善 95% 區間 |',
    '|---|---:|---:|---:|---:|---:|---:|',
    ...rows.map(({name,a,k})=>row([name,ic(a.baseMAE),ic(a.candidateMAE),ic(a.zeroMAE),
      pct(a.baseDirectionPct),pct(a.directionPct),k==='equity'?ci(a.maeReduction):'不適用'])),'',
    'MAE 用百分點表示。個股目標是次日開盤至第 H 日收盤相對 SPY 的超額價格報酬。波段目標是含費用、停損、分批出場及未成交現金的預算損益。P1 原分數預估超額報酬，僅用於排名，不和費後損益直接算誤差或命中率。','',
    '## 成本及成交檢驗','',
    '| 任務 | 每邊成本 | 淨報酬 | 最大回撤 | 波段成交率 |',
    '|---|---|---:|---:|---:|',
    ...rows.flatMap(({name,r,k})=>Object.entries(r.portfolios).map(([key,x])=>row([name,
      scenarios[key],pair(x,'netPct'),pair(x,'maxDrawdownPct'),k==='swing'?pct(x.base.plan.fillPct)+' → '+pct(x.candidate.plan.fillPct):'—']))),'',
    '## 未通過原因','',
    ...rows.map(({name,r})=>'- **'+name+'**　'+[...new Set(r.vetoes.map(v=>group[v.split(':').at(-1)]))].join('、')+'。'),'',
    '每項都另需至少八輪上線前封存、事後才結算的非重疊前瞻結果。這份歷史報告沒有前瞻輪次。不得用新候選反覆試同一保留區。','',
    '真實行情來自 Yahoo Finance 的美元正規盤日線，2020-01-02 至 2026-12-18 共 1,038,842 筆，617 檔加 SPY。拆股調整，不含現金股息。固定成分名單有倖存者偏差，未取得逐日歷史成分、下市股、首次公布版本與逐筆成交順序。歷史報酬是依規則計算的回測結果，無法保證可實現。','',
    '[事前規格](PROTOCOL.md) · [開發鎖定記錄](development.json) · [逐季樣本與完整指標](results.json) · [獨立驗算](audit.py)',''
  ];
  return lines.join('\n');
}
if(process.argv[1]&&pathToFileURL(resolve(process.argv[1])).href===import.meta.url){
  writeFileSync(root+'REPORT.md',render());
}
