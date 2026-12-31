import study from '../research/lifecycle/study.json';
import listings from './listings.json';
import {clock,isSession,sessionTimes} from './session-clock';
import {knownVersion,type Publication} from './live-feed';
import type {Period,Forecast} from './horizon-data';
import type {Health} from './live-support';

export const periods:Period[]=['short','medium','long'];
const tasks=['equity','swing'] as const;
export type Task=(typeof tasks)[number];
type Counters={
  n:number;mae:number|null;zero:number|null;hit:number|null;ic:number|null;
  missing:number;unverified:number;cohorts:number;meanPlanNet:number|null;meanSpyNet:number|null;filled:number;planned:number;
};
type Window={from:string;to:string;name:string;sessions:number;final:boolean;periods:Record<Period,Counters>};
type Path={net:number;drawdown:number;sharpe:number|null;trades:number};
type Decision={
  action:'KEEP_BASELINE'|'PROMOTE'|'CONTINUE'|'ROLLBACK';drift:'stable'|'watch'|'pending';rounds:number;
  control?:{missing:number;paths:Partial<Record<'standard'|'double'|'slippage',Path&{rounds:number}>>}|null;
  active:boolean;vetoes:string[];band:number|null;outcome:Record<'base'|'candidate',Path>|null;
  metrics:{n:number;sessions:number;missing:number;candidateIC:number|null;baseIC:number|null;hit:number|null;
    treeIC:number|null;treeMAE:number|null;treeHit:number|null;candidateMAE:number|null};
};
type Active={model:string;through:string;band:number;intercept:number;fingerprint:string;selected:string[];
  values:Record<string,[number,string,[number,number][]?]>};
type ByPeriod=Record<Task,Decision>&{count:number;closed:number;waiting:number;training:{asOf:string;through:string;n:number}|null};
export type StudyReport={
  schema:1;version:string;asOf:string;revision:number;input:string;protocol:string;weights:string;
  first:string;issuedAt:string|null;checkedAt:string;receipt:string|null;regime:string|null;
  monitor:{pass:boolean;valid:number;best:number;samples:number};
  archive?:Record<'week'|'month',Window[]>;
  windows:Record<'week'|'month',Window>;decisions:Record<Period,ByPeriod>;
  active:Partial<Record<Period,Partial<Record<Task,Active>>>>;
};
const sectors=new Map(listings.map(item=>[item.ticker,item.sector]));
const hash=(v:unknown)=>typeof v==='string'&&/^[0-9a-f]{64}$/.test(v);
const count=(v:number)=>Number.isSafeInteger(v)&&v>=0;
const finite=(v:number|null)=>v===null||Number.isFinite(v);
const validPct=(v:number|null)=>v===null||Number.isFinite(v)&&v>=0&&v<=100;
const ic=(v:number|null)=>v===null||Number.isFinite(v)&&Math.abs(v)<=1.000001;
const contract=study.contract;
// Timing guidance only. Never synthesize a trading day beyond the supplied
// exchange calendar. The gate counts actual closed paths, not this estimate.
export function earliestExit(first:string,period:Period,rounds:1|8){
  if(!isSession(first))return null;
  const required={short:15,medium:63,long:252}[period]*rounds;
  let n=0;
  for(let i=1;i<=required*2+14;i++){
    const date=new Date(Date.parse(first)+i*86400000).toISOString().slice(0,10);
    if(isSession(date)&&++n===required)return date;
  }
  return null;
}

const reasons:Record<string,string>={
  HISTORY:'歷史驗證未通過',IC_NONPOSITIVE:'平均排名相關未達正值',
  IC_UNCERTAIN:'排名改善的校正下界尚未高於零或樣本不足',YEAR_IC:'至少一年排名落後或無法核對',
  MAE:'預測誤差未同時優於原版和零基準',MAE_UNCERTAIN:'誤差改善缺乏足夠證據',
  TOO_FEW_ROUNDS:'未滿八輪',RETURN:'淨報酬未同時高於零和原版',DRAWDOWN:'最大回撤高於原版',
  SHARPE:'標準成本 Sharpe 尚未改善',INCOMPLETE:'部分樣本或路徑無法完整核對',
  IDENTITY:'首發身分尚未核對',CURRENT_FIT:'當日預測尚未發出',LIVE_CHECKS:'缺少同日連續行情驗證',
  FRESH_INPUTS:'資料版本或涵蓋未符合要求',CONTINUITY:'前瞻日期中斷',
  DRIFT_pending:'漂移樣本待累積',DRIFT_watch:'最近二十批出現漂移警訊',
  INVALID_EVIDENCE:'配對證據未通過檢查',NEW_REVISION:'資料已補發'
};
export function gateReasons(codes:readonly string[]){
  const costLabels:Record<string,string>={standard:'標準成本',double:'雙倍成本',slippage:'加計滑價'};
  const groups=new Map<string,string[]>();
  for(const code of codes){
    const [key,reason]=code.split(':');
    const tag=reason??key;
    const label=Object.hasOwn(reasons,tag)?reasons[tag]:'尚有未通過的檢查';
    const cost=reason&&Object.hasOwn(costLabels,key)?costLabels[key]:null;
    const entries=groups.get(label)??[];
    if(cost&&!entries.includes(cost))entries.push(cost);
    groups.set(label,entries);
  }
  return [...groups].map(([reason,entries])=>reason+(entries.length?'（'+entries.join('、')+'）':''));
}
function periodName(key:'week'|'month',day:string){
  if(key==='month')return day.slice(0,7);
  const d=new Date(day+'T00:00:00Z');
  d.setUTCDate(d.getUTCDate()-((d.getUTCDay()+6)%7));
  return d.toISOString().slice(0,10);
}
const validPath=(a:Path)=>Number.isFinite(a.net)&&Number.isFinite(a.drawdown)&&validPct(a.drawdown)&&finite(a.sharpe)&&count(a.trades);

export function parsePerformance(value:unknown,now=Date.now()){
  const doc=value as StudyReport;
  const session=sessionTimes(doc?.asOf);
  if(!session||doc.schema!==1||doc.version!==contract.version||doc.protocol!==contract.protocol||
      doc.weights!==contract.weights||!hash(doc.input)||!isSession(doc.first)||
      !count(doc.revision)||!doc.revision||!(Date.parse(doc.checkedAt)>=session.close+2700000&&Date.parse(doc.checkedAt)<=now+60000)||
      typeof doc.monitor?.pass!=='boolean'||!count(doc.monitor.best)||!count(doc.monitor.samples)||
      !doc.active||typeof doc.active!=='object'||Array.isArray(doc.active))throw Error('Report identity');
  if(doc.archive!==undefined&&(!doc.archive||!Array.isArray(doc.archive.week)||!Array.isArray(doc.archive.month)))
    throw Error('Invalid archive');
  for(const key of ['week','month'] as const){
    const archive=doc.archive?.[key]??[];
    if(doc.windows[key].to!==doc.asOf||archive.length>12)throw Error('Invalid report end');
    let next='';
    for(const w of [doc.windows[key],...archive]){
      if(!isSession(w.from)||!isSession(w.to)||w.from>w.to||(next&&(!w.final||w.to>=next))||
        !count(w.sessions)||!w.sessions||w.sessions>(key==='week'?5:23)||typeof w.final!=='boolean'||
        periodName(key,w.from)!==w.name||periodName(key,w.to)!==w.name)throw Error('Invalid period');
      next=w.from;
      for(const p of periods){
        const a=w.periods[p];
        if(![a.n,a.missing,a.unverified,a.cohorts,a.filled,a.planned].every(count)||a.cohorts>w.sessions||
           a.filled>a.planned||a.planned>10*a.cohorts||![a.mae,a.zero,a.meanPlanNet,a.meanSpyNet].every(finite)||
           !validPct(a.hit)||!ic(a.ic)||(!a.n&&[a.hit,a.mae,a.zero,a.ic].some(x=>x!==null))||
           (!a.cohorts&&(a.meanPlanNet!==null||a.meanSpyNet!==null)))throw Error('Invalid totals');
      }
    }
  }
  for(const p of periods){
    const d=doc.decisions[p];
    if(![d.count,d.closed,d.waiting].every(count)||d.count<556||d.count>617)throw Error('Invalid study');
    if(d.training&&(!isSession(d.training.asOf)||!isSession(d.training.through)||
      !(d.training.through<d.training.asOf&&d.training.asOf<=doc.asOf)||!count(d.training.n)))throw Error('Invalid training');
    for(const k of tasks){
      const v=d[k],m=v.metrics;
      if(!['KEEP_BASELINE','PROMOTE','CONTINUE','ROLLBACK'].includes(v.action)||
        v.active!==['PROMOTE','CONTINUE'].includes(v.action)||v.active!==!!doc.active[p]?.[k]||
        !['stable','watch','pending'].includes(v.drift)||!Array.isArray(v.vetoes)||v.vetoes.some(f=>typeof f!=='string')||
        ![v.rounds,m.n,m.missing,m.sessions].every(count)||!validPct(m.hit)||!validPct(m.treeHit)||
        ![m.candidateIC,m.baseIC,m.treeIC].every(ic)||![m.candidateMAE,m.treeMAE,v.band].every(finite))throw Error('Invalid decision');
      if(v.outcome)for(const side of ['base','candidate'] as const){
        if(!validPath(v.outcome[side]))throw Error('Invalid path');
      }
      if(v.control!=null){
        const {missing,paths}=v.control;
        if(!count(missing)||!paths||Array.isArray(paths))throw Error('Invalid control');
        if(Object.keys(paths).length||!missing)for(const cost of ['standard','double','slippage'] as const){
          const item=paths[cost];
          if(!item||!count(item.rounds)||!item.rounds||!validPath(item)||item.rounds!==paths.standard?.rounds)
            throw Error('Invalid control path');
        }
      }
    }
  }
  return doc;
}

export function sameRelease(doc:Publication|null,r:StudyReport|null){
  return !!doc&&!!r&&r.asOf===doc.asOf&&doc.revision===r.revision&&knownVersion(doc.version)&&
    r.weights===doc.version?.weightsSha256&&r.input===doc.version?.inputSha256;
}

const factors=['短窗報酬','長窗報酬','短窗相對 SPY','長窗相對 SPY','均線乖離','日波動率','最大回撤','相對成交量',
  '真實波幅比','與 SPY 相關性','略過五日相對動能','價格區間位置','波動比率','日內變化','隔夜變化','下行風險','成交金額',
  '追蹤誤差','同業相對強度','領先同業幅度','同業上漲比重','大盤趨勢','大盤波動','市場上漲比重','趨勢與動能','波動與下行風險','同業強度與流動性'];

function verifiedForecasts(doc:Publication,r:StudyReport,p:Period,k:Task){
  const proof=r.decisions[p][k],head=r.active[p]?.[k];
  const baseline=doc.horizons[p],history=study.periods[p].records[k];
  if(!head||!history.historicalPass||history.vetoes.length||!proof.active||proof.vetoes.length||
    proof.rounds<8||proof.drift!=='stable'||proof.metrics.sessions<20||proof.metrics.missing||
    !r.monitor.pass||r.monitor.best<2||!hash(r.receipt)||!r.issuedAt||!doc.publishedAt||
    !(Date.parse(r.issuedAt)>=Date.parse(doc.publishedAt)&&Date.parse(r.issuedAt)<=Date.parse(r.checkedAt))||
    !isSession(head.through)||head.through>=doc.asOf||head.through!==r.decisions[p].training?.through||
    !hash(head.fingerprint)||!Number.isFinite(head.intercept)||!Number.isFinite(head.band)||head.band<0||
    head.band!==proof.band||head.model!==(k==='equity'?'H4':'S4')||!Array.isArray(head.selected)||
    head.selected.length>10||new Set(head.selected).size!==head.selected.length||
    Object.keys(head.values).length!==baseline.count||baseline.count!==r.decisions[p].count)return null;
  const eligible:string[]=[];
  for(const ticker of Object.keys(baseline.rows)){
    const v=head.values[ticker];
    if(!Array.isArray(v)||!Number.isFinite(v[0])||
      !['RISK','UNCALIBRATED','NON_POSITIVE','LOW_CONVICTION','ELIGIBLE'].includes(v[1]))return null;
    if(v[1]==='ELIGIBLE'){
      if(v[0]<=head.band/4)return null;
      eligible.push(ticker);
    }
    const top=v[2];
    if(k==='equity'&&(!Array.isArray(top)||top.length!==3||new Set(top.map(x=>x[0])).size!==3||
        top.some(([i,x])=>!count(i)||!factors[i]||!Number.isFinite(x))))return null;
  }
  const bucket=new Map<string,number>(),top:string[]=[];
  for(const t of eligible.sort((a,b)=>head.values[b][0]-head.values[a][0]||a.localeCompare(b,'en'))){
    const g=sectors.get(t)!;
    const n=bucket.get(g)??0;
    if(n>=2)continue;
    bucket.set(g,n+1);top.push(t);
    if(top.length===10)break;
  }
  return JSON.stringify(top)===JSON.stringify(head.selected)?head:null;
}

// The dated H1 archive stays immutable. A successful active receipt only
// changes its own task and horizon. Never authorize from an offline cache.
export function applyDeployment(doc:Publication|null,r:StudyReport|null,health:Health|null,live:boolean,now=Date.now()){
  if(!live||!doc||!r||!sameRelease(doc,r)||doc.revision!==1||doc.asOf<r.first||
    clock(now).expected!==doc.asOf||health?.close?.asOf!==doc.asOf||health.close.status!=='ok'||
    Date.parse(health.close.checkedAt)<Date.parse(doc.publishedAt??'')||
    r.protocol!==contract.protocol||r.version!==contract.version)return doc;
  let out=doc;
  for(const p of periods){
    try{
      const equity=verifiedForecasts(doc,r,p,'equity'),swing=verifiedForecasts(doc,r,p,'swing');
      if(!equity&&!swing)continue;
      const baseline=doc.horizons[p],rows:Record<string,Forecast[]>={};
      for(const [t,list] of Object.entries(baseline.rows)){
        const f={...list[0]};
        if(equity){
          const [value,,terms]=equity.values[t];
          f.h1Prediction=f.prediction;
          f.prediction=value;f.intercept=equity.intercept;f.equityBand=equity.band;
          f.trainedThrough=equity.through;
          f.contributions=terms!.map(([i,n])=>[factors[i],n]);
          f.contributions.push(['其餘 24 項合計',value-f.contributions.reduce((s,a)=>s+a[1],f.intercept)]);
        }
        if(swing){
          const [prediction,reason]=swing.values[t];
          f.swing={prediction,reason,selected:swing.selected.includes(t),band:swing.band};
        }
        rows[t]=[f,...list.slice(1)];
      }
      out={...out,horizons:{...out.horizons,[p]:{...baseline,rows}}};
    }catch{/* An invalid or incomplete receipt leaves this period on H1/P1. */}
  }
  return out;
}
