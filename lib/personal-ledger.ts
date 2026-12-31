import {shareRatio,type Basis} from './analysis-tools';
import scope from './watch-scope.json';

export type Trade={
  id:number; ticker:string; date:string; side:'buy'|'sell'; quantity:number; price:number; fee:number; plan?:string;
};
type Position={
  ticker:string; quantity:number; cost:number; realized:number; reference:number|null;
  marketValue:number|null; unrealized:number|null; ratio:number;
};
export type Holding=Position | {ticker:string; paused:'basis'|'short'|'future'|'overflow'};

const symbols=new Set(scope.symbols);
export const ledgerKey='wzy:personal:trades:v1';
export const sessionDates=(series:Basis)=>series.sessions??scope.dates;

function validDay(value:string) {
  if(typeof value!=='string'||!/^\d{4}-\d\d-\d\d$/.test(value))return false;
  const date=new Date(value);
  return date.getUTCDay()>0&&date.getUTCDay()<6&&date.toISOString().slice(0,10)===value;
}
export function validTrade(row:Trade) {
  if(row?.plan!==undefined){
    if(typeof row.plan!=='string')return false;
    const [symbol,horizon,day,...rest]=row.plan.split('/');
    if(rest.length||symbol!==row.ticker||!['short','medium','long'].includes(horizon)||!validDay(day)||day>=row.date)return false;
  }
  return row&&Number.isSafeInteger(row.id)&&row.id>0&&symbols.has(row.ticker)&&validDay(row.date)&&
    ['buy','sell'].includes(row.side)&&[row.quantity,row.price,row.fee].every(x=>Number.isFinite(x)&&x<=1e12)&&
    row.quantity>=1e-8&&row.price>0&&row.fee>=0&&row.quantity*row.price+row.fee<=Number.MAX_SAFE_INTEGER;
}

// Corrupted data must not be replaced by an empty ledger on the next edit.
export function readLedger(raw:string|null):Trade[]|null {
  if(raw===null)return [];
  try{
    const rows=JSON.parse(raw);
    if(Array.isArray(rows)&&rows.every(validTrade)&&new Set(rows.map(t=>t.id)).size===rows.length)return rows;
  }catch{}
  return null;
}

export function chronological(rows:Trade[]){
  return [...rows].sort((a,b)=>a.date.localeCompare(b.date)||a.id-b.id);
}

// Bring the open position onto each execution day's share basis before
// applying the next fill. Splits change share counts, never total cost.
// Realized P/L uses moving-average cost; a buy fee increases cost, a sell
// fee reduces proceeds. No borrowing or synthetic fills.
function position(ticker:string,rows:Trade[],basis:Basis,reference:number|null):Holding {
  let quantity=0,cost=0,realized=0,ratio=1;
  let previous=rows[0].date;
  function adjust(date:string) {
    if(quantity>0){
      const factor=shareRatio(basis,ticker,previous,date);
      if(factor===null)return false;
      quantity*=factor;
      ratio*=factor;
    }
    previous=date;
    return true;
  }
  for(const row of rows){
    if(row.date>basis.asOf)return {ticker,paused:'future'};
    if(!adjust(row.date))return {ticker,paused:'basis'};
    if(row.side==='buy'){
      if(!quantity)ratio=1;
      quantity+=row.quantity;
      cost+=row.quantity*row.price+row.fee;
    }else{
      // Only absorb machine rounding at the boundary of a full exit.
      const all=Math.abs(quantity-row.quantity)<=Number.EPSILON*Math.max(quantity,row.quantity)*16;
      if(!quantity||(!all&&row.quantity>quantity))return {ticker,paused:'short'};
      const sold=all?cost:cost*(row.quantity/quantity);
      realized+=row.quantity*row.price-row.fee-sold;
      cost-=sold;
      quantity=all?0:quantity-row.quantity;
    }
    if(![quantity,cost,realized].every(x=>Math.abs(x)<=Number.MAX_SAFE_INTEGER))
      return {ticker,paused:'overflow'};
  }
  if(!adjust(basis.asOf))return {ticker,paused:'basis'};
  if(reference===null||!Number.isFinite(reference)||reference<=0)reference=null;
  const marketValue=!quantity?0:reference===null?null:reference*quantity;
  if(Math.abs(marketValue??0)>Number.MAX_SAFE_INTEGER||!(quantity<=Number.MAX_SAFE_INTEGER))
    return {ticker,paused:'overflow'};
  return {ticker,quantity,cost,realized,ratio,marketValue,reference,
    unrealized:marketValue===null?null:marketValue-cost};
}

export function account(rows:Trade[],basis:Basis,quote:(ticker:string)=>number|null) {
  const trades=new Map<string,Trade[]>();
  for(const row of chronological(rows)){
    if(!trades.has(row.ticker))trades.set(row.ticker,[]);
    trades.get(row.ticker)!.push(row);
  }
  const holdings=Array.from(trades,([ticker,list])=>position(ticker,list,basis,quote(ticker)));
  const total=(field:'marketValue'|'realized'|'unrealized'|'cost')=>{
    let sum=0;
    for(const h of holdings){
      if('paused' in h||h[field]===null)return null;
      sum+=h[field];
    }
    return Math.abs(sum)<=Number.MAX_SAFE_INTEGER?sum:null;
  };
  return {holdings,marketValue:total('marketValue'),cost:total('cost'),
    realized:total('realized'),unrealized:total('unrealized')};
}

export const pauses={
  short:'賣出股數超過當時持股。請先修正買賣紀錄。',
  future:'交易日期晚於最新模型資料，暫停估值。',
  basis:'跨日拆併股資料不足，暫停股數與損益計算。',
  overflow:'超出可計算範圍，請確認成交數字。'
};

export function validateChange(before:Trade[],after:Trade[],basis:Basis,id:number) {
  const old=before.find(t=>t.id===id);
  const next=after.find(t=>t.id===id);
  if(next&&(!validTrade(next)||!sessionDates(basis).includes(next.date)))
    return '請確認成交數字並選擇可查的交易日，關聯成交須晚於計畫建立日。';
  for(const plan of new Set([old?.plan,next?.plan])){
    if(!plan)continue;
    const matches=after.filter(t=>t.plan===plan);
    const [h]=account(matches,basis,()=>null).holdings;
    if(h&&'paused' in h)return '關聯計畫 · '+pauses[h.paused];
  }
  const affected=after.filter(t=>t.ticker===old?.ticker||t.ticker===next?.ticker);
  const {holdings}=account(affected,basis,()=>null);
  for(const item of holdings){
    if(!('paused' in item))continue;
    if(item.paused==='basis'&&!affected.some(t=>t.ticker===item.ticker&&t.side==='sell'))continue;
    return item.ticker+' · '+pauses[item.paused];
  }
  return null;
}
