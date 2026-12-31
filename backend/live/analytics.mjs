import {symbols} from '../../research/horizons/live.mjs';
import {validOHLCV,firstSession} from '../../research/horizons/bar-policy.mjs';
import {inspect} from './publish.mjs';

// Only indices (base 100, rounded to 0.1) and trailing relative volume
// are exposed. No dollar prices, absolute volume, endpoint or raw payload.
export function normalized(window){
  const start=window.find(b=>b)?.close;
  if(!start||!window.at(-1))return null;
  const index=x=>Math.round(1000*x/start);
  const out=[];
  for(let i=0;i<window.length;i++){
    const b=window[i];
    if(!b){out.push(null);continue}
    const past=i>=10?window.slice(i-10,i):[];
    const mean=past.length&&past.every(x=>x)?past.reduce((v,x)=>v+x.volume,0)/10:0;
    const bar=[index(b.open),index(b.high),index(b.low),index(b.close)];
    if(bar.some(v=>!Number.isSafeInteger(v)||v<=0))return null;
    out.push([...bar,mean?Math.round(b.volume/mean*10):null]);
  }
  return out;
}

export function centered(window){
  if(window.length!==64||window.some(b=>!b))return null;
  const x=new Float64Array(63);
  let sum=0;
  for(let i=0;i<63;i++){
    x[i]=window[i+1].close/window[i].close-1;
    sum+=x[i];
  }
  const mean=sum/63;
  let squares=0;
  for(let i=0;i<63;i++){x[i]-=mean;squares+=x[i]*x[i]}
  if(!Number.isFinite(squares)||squares<=1e-24)return null;
  const length=Math.sqrt(squares);
  for(let i=0;i<63;i++)x[i]/=length;
  return {x,vol:Math.round(Math.sqrt(squares*252/62)*1e6)/1e4};
}

// Lower triangle, excluding the unit diagonal. An absent instrument does
// not become a zero correlation. All pairs use exactly the same 63 returns.
export function correlations(series){
  const values=[];
  for(let i=1;i<series.length;i++){
    const a=series[i].x;
    for(let j=0;j<i;j++){
      const b=series[j].x;
      let n=0;
      for(let k=0;k<63;k++)n+=a[k]*b[k];
      values.push(Math.round(Math.max(-1,Math.min(n,1))*1e4));
    }
  }
  return values;
}

export function metrics(doc,histories,parent=null){
  const dates=doc.sessions.slice(-64);
  if(dates.length!==64||dates.at(-1)!==doc.asOf||dates.some((d,i)=>i>0&&dates[i-1]>=d))throw Error('Bad analytics dates');
  const shared={schema:1,asOf:doc.asOf,revision:doc.revision,input:doc.version.inputSha256,
    from:dates[0],sessions:64,source:'Yahoo Finance'};
  const backups=[...(doc.amendment?.stockAnalysis??[]),...(doc.amendment?.nasdaq??[])];
  const rows={},names=[],series=[],factors={};
  for(const ticker of symbols){
    if(parent&&!histories[ticker]){
      if(parent.rows[ticker])rows[ticker]=parent.rows[ticker];
      const z=parent.factors[ticker];
      if(z){
        if(z.x.length!==63||!z.x.every(Number.isFinite)||!(z.vol>0))throw Error('Invalid previous risk');
        names.push(ticker);series.push(z);
      }
      continue;
    }
    const bars=histories[ticker];
    if(!bars?.length||bars.at(-1).date!==doc.asOf)continue;
    const prior=doc.horizons.short.rows[ticker]?.[0].plan?.buyHigh;
    if(prior!=null&&Math.abs(prior-bars.at(-1).close)>.005001)continue;
    const data=new Map();
    const since=firstSession(ticker);
    for(const b of bars.slice(-64)){
      if(b.date<since||b.date<dates[0])continue;
      if(!validOHLCV(b)||data.has(b.date))throw Error('Invalid history');
      data.set(b.date,b);
    }
    const aligned=dates.map(d=>data.get(d)??null);
    const chart=normalized(aligned);
    if(chart)rows[ticker]=chart;
    const z=centered(aligned);
    if(z&&z.vol>0){names.push(ticker);series.push(z)}
  }
  if(names.length<556||Object.keys(rows).length<556)throw Error('Insufficient history');
  if(Object.values(doc.issues??{}).some(code=>code!=='SHORT_HISTORY')){
    for(const [i,t] of names.entries())factors[t]={vol:series[i].vol,x:Array.from(series[i].x)};
  }
  return {charts:{...shared,dates,rows,backups},risk:{...shared,names,backups,vol:series.map(s=>s.vol),pairs:correlations(series)},factors};
}

export async function publishMetrics(store,doc,histories,vault=null,repair=false){
  const current=await Promise.all(['charts.json','risk.json'].map(path=>store.read(path)));
  const path='models/latest-risk.json';
  let parent=null;
  if(repair){
    const factors=await vault.read(path);
    const [charts,risk]=current;
    if(!charts||!risk||!factors||[charts,risk,factors].some(v=>v.asOf!==doc.asOf||
      v.revision!==doc.amendment?.parent||v.input!==charts.input))throw Error('Missing earlier factors');
    parent={rows:charts.rows,factors:factors.values};
  }
  const {charts,risk,factors}=metrics(doc,histories,parent);
  const files=[['charts.json',charts],['risk.json',risk]];
  for(const [i,[,value]] of files.entries()){
    const prev=current[i];
    if(prev?.asOf>doc.asOf||prev?.asOf===doc.asOf&&(prev.revision>doc.revision||
       prev.revision===doc.revision&&prev.input!==value.input))throw Error('Stale session');
    if(new TextEncoder().encode(JSON.stringify(value)).length>1990000)throw Error('Oversized analytics');
  }
  // A repeat with fewer symbols must not truncate the last valid cohort.
  if(current[0]?.asOf===doc.asOf&&Object.keys(current[0].rows).some(t=>!charts.rows[t])||
     current[1]?.asOf===doc.asOf&&current[1].names.some(t=>!risk.names.includes(t)))throw Error('Insufficient history');
  // One private, replaceable cohort of centered unit vectors only for
  // same-day amendments. Do not keep raw candles or daily returns.
  if(vault)await vault.write(path,{asOf:doc.asOf,revision:doc.revision,input:charts.input,values:factors});
  await Promise.all(files.map(([path,value])=>store.write(path,value)));
  return {asOf:doc.asOf,revision:doc.revision,charts:Object.keys(charts.rows).length,
    complete:risk.names.length,coefficients:risk.pairs.length};
}

// Manual recovery reads a bounded queue. It never repairs predictions or
// modifies the first release, clock, settlement or study input.
export async function recoverMetrics(store,rows,read,now){
  const doc=await store.read('close.json');
  const session=rows.find(r=>r.session_date===doc?.asOf);
  const next=rows.find(r=>r.session_date>doc?.asOf);
  if(!session||!next||Date.parse(session.closes_at)!==Date.parse(doc.closeAt)||
     now<Date.parse(doc.closeAt)+6*3600000||now>=Date.parse(next.opens_at)-900000)throw Error('Outside release window');
  const days=new Set(doc.sessions.slice(-64));
  const histories={},seen=new Set();
  for(let offset=0;offset<symbols.length;offset+=60){
    const batches=await Promise.all([0,20,40].map(n=>n+offset).filter(i=>i<symbols.length).map(i=>read(doc.asOf,i)));
    for(const batch of batches)for(const {ticker,payload} of batch){
      if(seen.has(ticker)||!symbols.includes(ticker))throw Error('Unexpected input');
      seen.add(ticker);
      const {bars,issue,events}=inspect(ticker,payload,days,Date.parse(doc.closeAt),now);
      if(!bars||issue&&!['GAP','SHORT_HISTORY'].includes(issue))continue;
      if(doc.splitVerified?.includes(ticker)&&JSON.stringify(events)!==JSON.stringify((doc.splits[ticker]??[]).filter(e=>days.has(e.date))))continue;
      histories[ticker]=bars;
    }
  }
  if(seen.size!==617)throw Error('Insufficient history');
  return publishMetrics(store,doc,histories);
}
