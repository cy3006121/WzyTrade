import { barsAt, equities, latestDate, sessions, tickers, type Ticker } from './market'

export const bookKey = 'as15.portfolio.book.1'
export const newsKey = 'as15.portfolio.news.1'
export const maxTrades = 1000
export const availableDates = sessions.filter(d => d <= latestDate)
export const isTicker = (s: unknown): s is Ticker =>
  typeof s === 'string' && tickers.includes(s as Ticker)

export type Side = 'BUY' | 'SELL' | 'SPLIT'
export type Entry = {
  event_id: string
  traded_on: string
  ticker: Ticker
  qty: number
  side: Side
  price: number
  fee: number
  note: string
}
export type Trade = Entry & { net: number | null; balance: number }
export type BookEdit = {action:'add'; row:Entry} | {action:'void'; id:string} | {action:'reset'}

// Share amounts are stored as 10^-8 units. Dollar costs keep full precision
// throughout a sequence of partial exits and are formatted only at the edge.
const units = 100_000_000
const maxQty = 1_000_000
const scale=BigInt(units)
const toUnits=(n:number)=>BigInt(Math.round(n*units))
// Both unit price and shares have eight decimal places. Preserve their
// product (16 decimals) and round to cents only for the displayed ledger.
const cents=scale*scale/100n
const money=(n:bigint)=>Number((n+(n<0n?-cents:cents)/2n)/cents)/100

function sample(ticker:Ticker, n:number, side:Side, qty:number, note:string):Entry {
  const bar=barsAt(ticker,latestDate).at(-n)!
  return {event_id:'sample-'+n,traded_on:bar.date,ticker,side,qty,price:bar.close,fee:0.5,note}
}
export const samples:Entry[] = [
  sample('MSFT',30,'BUY',12,'範例 · 首次買入'),
  sample('AMD',22,'BUY',20,'範例 · 建立部位'),
  sample('MSFT',18,'BUY',8,'範例 · 加碼後重算均價'),
  sample('AMD',8,'SELL',5,'範例 · 部分賣出'),
  sample('MSFT',3,'SELL',4,'範例 · 降低持股比重'),
]

function scaled(n:number, upper:number) {
  return Number.isFinite(n) && n>=0 && n<=upper && Math.round(n*units)/units===n
}
function check(row:Entry) {
  if(!row || !isTicker(row.ticker)) throw Error('BAD_TICKER')
  if(!availableDates.includes(row.traded_on)) throw Error('BAD_SESSION')
  if(typeof row.event_id!=='string'||!row.event_id||row.event_id.length>80||
     !['BUY','SELL','SPLIT'].includes(row.side)||
     !scaled(row.qty,maxQty)||!row.qty||!scaled(row.price,10_000_000)||!scaled(row.fee,1_000_000)||
     (row.side==='SPLIT'?(row.qty<.001||row.qty>1000||row.price!==0||row.fee!==0):!row.price)||
     typeof row.note!=='string'||row.note.length>500) throw Error('INVALID_TRADE')
}

// Always replay the entire journal, including trades after a backdated edit.
// Stable date sorting retains the original insertion order within one session.
export function replay(rows:Entry[]) {
  if(!Array.isArray(rows)||rows.length>maxTrades) throw Error('LIMIT')
  const ids=new Set<string>()
  for(const row of rows) {
    check(row)
    if(ids.has(row.event_id)) throw Error('DUPLICATE_EVENT')
    ids.add(row.event_id)
  }
  const lots=new Map<Ticker,{units:bigint;cost:bigint}>()
  let realized=0n, fees=0n
  const history:Trade[]=[]
  for(const row of rows.slice().sort((a,b)=>a.traded_on.localeCompare(b.traded_on))) {
    const lot=lots.get(row.ticker)??{units:0n,cost:0n}
    const amount=toUnits(row.qty), gross=amount*toUnits(row.price), fee=toUnits(row.fee)*scale
    let net=null
    if(row.side==='BUY') {
      lot.units+=amount
      lot.cost+=gross+fee
    } else if(row.side==='SELL') {
      if(amount>lot.units) throw Error('INSUFFICIENT_SHARES')
      const basis=(lot.cost*amount+lot.units/2n)/lot.units
      lot.units-=amount
      lot.cost-=basis
      const gain=gross-fee-basis
      realized+=gain
      net=money(gain)
    } else {
      if(!lot.units) throw Error('INSUFFICIENT_SHARES')
      lot.units=(lot.units*amount+scale/2n)/scale
      if(lot.units<1n) throw Error('TOO_SMALL')
    }
    if(lot.units>toUnits(maxQty)) throw Error('LIMIT_QTY')
    lots.set(row.ticker,lot)
    fees+=fee
    history.push({...row,net,balance:money(realized)})
  }
  let basis=0n, unrealized=0n
  const holdings=Array.from(lots.entries()).filter(([,p])=>p.units>0).map(([t,p])=>{
    const shares=Number(p.units)/units,price=equities[t].price
    const pnl=p.units*toUnits(price)-p.cost
    basis+=p.cost
    unrealized+=pnl
    return {t,shares,price,avg:Number(p.cost)/Number(p.units)/units,pnl:money(pnl)}
  })
  return {holdings,asOf:latestDate,basis:money(basis),unrealized:money(unrealized),realized:money(realized),fees:money(fees),history:history.reverse()}
}
export function readBook(raw:string|null) {
  try {
    const rows:Entry[]=raw===null?samples:JSON.parse(raw)
    return {rows,invalid:false,data:replay(rows)}
  } catch {
    return {rows:samples,invalid:true,data:replay(samples)}
  }
}
export function editBook(rows:Entry[], edit:BookEdit) {
  if(edit.action==='reset') return samples
  if(edit.action==='void'&&!rows.some(r=>r.event_id===edit.id)) throw Error('MISSING_EVENT')
  const next=edit.action==='add'?[...rows,edit.row]:rows.filter(r=>r.event_id!==edit.id)
  replay(next)
  return next
}
