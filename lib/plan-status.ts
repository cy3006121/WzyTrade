import type {horizons} from './horizon-data';
import {adjustPlan,latestFor,planId,planRatio,type SavedPlan} from './analysis-tools';
import {account,chronological,sessionDates,type Trade} from './personal-ledger';

export const stages={
  pending:'待進場',expired:'進場期已過',held:'持有中',partial:'已部分賣出',closed:'已出場',review:'待核對',
};
export type Stage=keyof typeof stages;

export function planStatus(models:typeof horizons,plan:SavedPlan,rows:Trade[]|null){
  const series=models[plan.period],dates=sessionDates(series);
  const from=dates.indexOf(plan.asOf),end=dates.indexOf(series.asOf);
  const age=from>=0&&end>=from?end-from:null;
  const related=chronological((rows??[]).filter(r=>r.plan===planId(plan)));
  const latest=latestFor(models,plan);
  const ratio=planRatio(series,plan);
  const basis=ratio!==null?adjustPlan(plan,ratio).levels:null;
  const ref=latest?.close??null;
  const [holding]=account(related,series,()=>ref).holdings;
  const original=series.rows[plan.ticker]?.find(row=>row.asOf===plan.asOf);
  const mismatch=original&&(original.close!==plan.close||!original.plan||
    (Object.keys(plan.levels) as (keyof SavedPlan['levels'])[]).some(k=>original.plan?.[k]!==plan.levels[k]));
  const flagged=mismatch||plan.asOf===series.asOf&&plan.revision!==undefined&&plan.revision!==series.revision;
  let stage:Stage='review',note='成交、交易日曆或原始計畫尚待核對。';
  const late=from!==-1&&related.some(r=>r.side==='buy'&&dates.indexOf(r.date)>from+3);
  if(rows&&age!==null&&!flagged&&!holding){
    stage=age>=3?'expired':'pending';
    note=stage==='expired'?'三日進場期已結束，未連結買入紀錄。':'尚餘 '+(3-age)+' 個進場交易日。';
  }else if(rows&&holding&&!('paused' in holding)){
    if(!holding.quantity){stage='closed';note='已連結的成交全部出清。'}
    else{
      stage=related.some(r=>r.side==='sell')?'partial':'held';
      if(flagged||age===null||!basis||ref===null)note='暫停比較價位，請核對預測與交易日曆。';
      else note=age>=series.days?'已到觀察期限，仍有持股。':ref<=basis.stop?'收盤已達停損參考線。':
        ref>=basis.tp2?'收盤已達第二目標。':ref>=basis.tp1?'收盤已達第一目標。':'距觀察期結束尚餘 '+(series.days-age)+' 個交易日。';
    }
  }
  return {stage,age,note,late,related,holding:holding&&!('paused' in holding)?holding:null};
}
