// Shared by walk-forward evaluation, live shadow accounting, and label generation.
// All prices are on one share basis. Fees are charged once per executed side.
import { validBar } from './features.mjs';
export const policy = Object.freeze({
  capital:100000, fee:0.001, risk:0.005, riskCap:0.03, stopCap:0.10,
  weightCap:0.15, slots:8, sectorSlots:2, correlation:0.80,
});
export const round = (x,n=2)=>Number(x.toFixed(n));
const cap=(x,a,b)=>Math.max(a,Math.min(b,x));
export const mean=a=>a.reduce((s,x)=>s+x,0)/a.length;
export function correlation(a,b){
  if(!a || !b || a.length!==b.length || !a.length) throw Error('RETURNS_MISSING');
  const x=mean(a),y=mean(b);
  let aa=0,bb=0,ab=0;
  for(let i=0;i<a.length;i++){
    const u=a[i]-x,v=b[i]-y;
    aa+=u*u;bb+=v*v;ab+=u*v;
  }
  return aa*bb>0 ? ab/Math.sqrt(aa*bb) : 1;
}

export function levels(bars,f) {
  const c=f.close, a=f.atr;
  const support=Math.min(...bars.slice(-10).map(b=>b.low));
  const resistance=Math.max(...bars.slice(-20).map(b=>b.high));
  const low=round(c-.9*a), high=round(c+.1*a);
  const stop=round(cap(support-.15*a,c-2*a,c-1.15*a));
  const risk=high-stop, r=cap((resistance-high)/risk,1,1.6);
  const tp1=round(high+r*risk),tp2=round(high+(r+1)*risk);
  if(!(0<stop && stop<low && low<high && high<tp1 && tp1<tp2)) throw Error('INVALID_LEVELS');
  return {low,high,stop,tp1,tp2};
}

// A day order is armed only if the open is not below the lower bound.
// Crossing straight through both the zone and the stop still produces a loss.
export function order(row,day,qty){
  const {ticker,sector,plan,rank}=row;
  return {ticker,sector,signal:day,rank,...plan,qty,left:qty,wait:0,held:0,
    phase:'PENDING',entry:null,entryDay:null,firstDay:null,paid:0,received:0};
}
export function step(p,bar,day,fee=policy.fee) {
  if(!validBar(bar) || day<=p.signal || (p.processed && day<=p.processed) ||
    !['PENDING','ACTIVE'].includes(p.phase)) throw Error('INVALID_STEP');
  p.processed=day;
  const events=[];
  let cash=0, intraday=false;
  function note(type,qty,price){
    events.push({day,ticker:p.ticker,signal:p.signal,type,qty,price});
  }
  if(p.phase==='PENDING'){
    p.wait++;
    if(bar.open<p.low || bar.low>p.high){
      if(p.wait===3){ p.phase='CANCELLED';note('CANCELLED',0,null); }
      return {cash,events};
    }
    intraday=bar.open>p.high;
    p.entry=Math.min(bar.open,p.high);
    p.entryDay=day;
    p.paid=p.entry*p.qty*(1+fee);
    cash-=p.paid;
    p.phase='ACTIVE';
    note('ENTRY',p.qty,p.entry);
  }
  p.held++;
  const stop=p.firstDay ? p.entry : p.stop;
  function sell(type,price,size=p.left){
    const amount=price*size*(1-fee);
    p.received+=amount;cash+=amount;p.left-=size;
    note(type,size,price);
    if(!p.left){
      p.phase=type;
      p.end=day;
      p.pnl=p.received-p.paid;
      p.net=100*p.pnl/p.paid;
      events.at(-1).net=p.net;
    }
  }
  function targets(high){
    if(!p.firstDay && high>=p.tp1) {
      p.firstDay=day;
      sell('TP1_HALF',p.tp1,p.qty/2);
    }
    if(p.left && high>=p.tp2) sell('TP2',p.tp2);
  }
  // An existing position's open is known first. Otherwise stop precedes
  // ambiguous targets. On a non-open fill only a closing print proves a rally.
  if(p.held>1 && bar.open>=p.tp1) targets(bar.open);
  if(p.left && bar.low<=stop) sell('STOP',Math.min(bar.open,stop));
  if(p.left) targets(intraday ? bar.close : bar.high);
  if(p.left && p.held===15) sell('EXPIRED_15D',bar.close);
  return {cash,events};
}

export function label(plan,signal,future) {
  const p=order({plan},signal,2);
  for(const b of future) {
    step(p,b,b.date);
    if(p.phase==='CANCELLED')return {net:0,filled:0};
    if(p.end)return {net:p.net,filled:1};
  }
  throw Error('OPEN_LABEL');
}

// Persisted orders are denominated on their last snapshot date. When a new
// split appears, put only pre-existing plans onto the newest Yahoo share basis.
export function rebase(p,ratio){
  if(!Number.isFinite(ratio)||ratio<=0)throw Error('SPLIT');
  for(const k of ['low','high','stop','tp1','tp2','entry']) if(p[k]!=null)p[k]/=ratio;
  p.qty*=ratio; p.left*=ratio;
}

export function fresh(capital=policy.capital){
  return {capital,cash:capital,equity:capital,peak:capital,maxDD:0,open:[],closed:0,wins:0,
    cancelled:0,entries:0,signals:0,days:0,sumNet:0,gains:0,losses:0,last:null};
}
const basis=(p)=>p.phase==='PENDING'?p.high:p.entry;
const commitment=(p,fee)=>p.phase==='PENDING'?p.qty*p.high*(1+fee):0;
const atRisk=(p,fee)=>p.left*(basis(p)*(1+fee)-(p.firstDay?p.entry:p.stop)*(1-fee));

export function settleDay(book,day,bars,fee=policy.fee) {
  if(book.last && book.last>=day)throw Error('DUPLICATE_DAY');
  for(const p of book.open) if(!validBar(bars[p.ticker]) || bars[p.ticker].date!==day)throw Error('OPEN_BAR_MISSING');
  const remaining=[],events=[];
  for(const p of book.open){
    const result=step(p,bars[p.ticker],day,fee);
    book.cash+=result.cash;events.push(...result.events);
    if(p.entryDay===day) book.entries++;
    if(p.phase==='CANCELLED')book.cancelled++;
    else if(p.end){
      book.closed++;book.sumNet+=p.net;
      if(p.pnl>0){book.wins++;book.gains+=p.pnl;}else book.losses-=p.pnl;
    }else remaining.push(p);
  }
  book.open=remaining;
  book.last=day;book.days++;
  book.equity=book.cash+remaining.reduce((s,p)=>s+(p.phase==='ACTIVE'?bars[p.ticker].close*p.left:0),0);
  if(!(book.equity>0) || book.cash < -1e-6)throw Error('INVALID_BALANCE');
  book.peak=Math.max(book.peak,book.equity);
  book.maxDD=Math.max(book.maxDD,1-book.equity/book.peak);
  return events;
}

export function allocate(book,frame,scores,{fee=policy.fee,positive=true}={}) {
  if(book.last!==frame.day || scores.length!==frame.rows.length || !scores.every(Number.isFinite))throw Error('SCORE_SHAPE');
  const rows=frame.rows.map((r,i)=>({...r,score:scores[i]}))
    .sort((a,b)=>b.score-a.score||a.ticker.localeCompare(b.ticker,'en'));
  const riskRate=frame.regime.risk;
  const selected=[],skipped={};
  const skip=k=>{skipped[k]=(skipped[k]||0)+1;};
  const sectors=new Set(), n=Math.ceil(rows.length/4);
  for(const [i,row] of rows.slice(0,n).entries()){
    const {ticker,sector,plan}=row;
    if(selected.length>=frame.regime.limit)break;
    if(book.open.length>=policy.slots){skip('slots');break}
    if(positive && row.score<=0){skip('score');continue}
    if(book.open.some(p=>p.ticker===ticker)){skip('existing');continue}
    if(sectors.has(sector)||book.open.filter(p=>p.sector===sector).length>=policy.sectorSlots){skip('sector');continue}
    if(1-plan.stop/plan.high>policy.stopCap+1e-9){skip('distance');continue}
    if(book.open.some(p=>correlation(frame.returns[ticker],frame.returns[p.ticker])>=policy.correlation)){skip('correlation');continue}
    const cash=book.cash-book.open.reduce((s,p)=>s+commitment(p,fee),0);
    const budget=book.equity*policy.riskCap-book.open.reduce((s,p)=>s+atRisk(p,fee),0);
    const maxRisk=Math.min(book.equity*riskRate,budget);
    const qty=2*Math.floor(Math.min(maxRisk/(plan.high*(1+fee)-plan.stop*(1-fee)),
      Math.min(cash,book.equity*policy.weightCap)/(plan.high*(1+fee)))/2);
    if(qty<2){skip('budget');continue}
    const p=order({...row,rank:i+1},frame.day,qty);
    p.score=round(row.score,7);
    book.open.push(p);book.signals++;sectors.add(sector);selected.push(p);
  }
  return {selected,skipped,considered:n};
}
export function account(book,fee=policy.fee){
  const held=book.open.filter(p=>p.phase==='ACTIVE').length;
  const reserved=book.open.reduce((s,p)=>s+commitment(p,fee),0);
  return {equity:round(book.equity),free:round(book.cash-reserved),reserved:round(reserved),
    exposure:round((1-book.cash/book.equity)*100),
    risk:round(book.open.reduce((s,p)=>s+atRisk(p,fee),0)/book.equity*100),
    change:round((book.equity/book.capital-1)*100),maxDD:round(book.maxDD*100),
    pending:book.open.length-held,held,closed:book.closed,wins:book.wins,
    win:book.closed?round(100*book.wins/book.closed):null,
    avg:book.closed?round(book.sumNet/book.closed):null,
    pf:book.losses?round(book.gains/book.losses):null,signals:book.signals,
    cancelled:book.cancelled,entries:book.entries,days:book.days};
}
