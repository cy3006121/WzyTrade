import { build } from 'esbuild'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'

const {outputFiles}=await build({
  stdin:{contents:[
    'export * from "./lib/market";',
    'export * from "./lib/public-book";',
    'export * from "./lib/public-book-news";',
  ].join('\n'),resolveDir:fileURLToPath(new URL('../',import.meta.url))},
  platform:'node',format:'esm',bundle:true,write:false,
})
const {
  replay,readBook,editBook,samples,latestDate,barsAt,availableDates,tickers,
  filterStories,loadSettings,scenariosList,
}=await import('data:text/javascript;base64,'+Buffer.from(outputFiles[0].contents).toString('base64'))

const trade=(event_id,side,qty,price,fee=0,traded_on=latestDate)=>(
  {event_id,ticker:'MSFT',traded_on,side,qty,price,fee,note:''}
)

test('sample ledger references the same historical closes and latest quotes as stock analysis',()=>{
  const {data,invalid}=readBook(null)
  assert(!invalid)
  assert.equal(data.history.length,5)
  for(const item of data.history)assert.equal(item.price,barsAt(item.ticker,item.traded_on).at(-1).close)
  for(const h of data.holdings)assert.equal(h.price,barsAt(h.t,latestDate).at(-1).close)
  assert.deepEqual(editBook([],{action:'reset'}),samples)
  assert.equal(readBook('[]').data.history.length,0)
  assert.equal(readBook('{"fault":1}').invalid,true)
})

test('transaction cost, fractional quantities, partial exit and split preserve capital basis',()=>{
  const rows=[trade('a','BUY',.1,50,.1),trade('b','BUY',.2,80,.2),trade('c','SELL',.1,75,.1)]
  const result=replay(rows)
  assert.equal(result.realized,.3)
  assert.equal(result.fees,.4)
  assert.equal(result.basis,14.2)
  assert.equal(result.holdings[0].shares,.2)
  assert.equal(result.holdings[0].avg,71)
  const split=editBook(rows,{action:'add',row:trade('d','SPLIT',2,0)})
  const adjusted=replay(split)
  assert.equal(adjusted.basis,result.basis)
  assert.equal(adjusted.holdings[0].avg,35.5)
  assert.equal(adjusted.holdings[0].shares,.4)
  const closed=replay([...split,trade('e','SELL',.4,32,.2)])
  assert.equal(closed.holdings.length,0)
  assert.equal(closed.realized,-1.3)
  assert.equal(closed.basis,0)
  assert.equal(closed.unrealized,0)
  assert.equal(closed.history[0].balance,-1.3)
})

test('reversals and backdated sells are checked against subsequent trades before commit',()=>{
  const earlier=availableDates.at(-2)
  const rows=[trade('a','BUY',4,100,0,earlier),trade('b','SELL',3,120)]
  assert.throws(()=>editBook(rows,{action:'void',id:'a'}),/INSUFFICIENT_SHARES/)
  assert.throws(()=>editBook(rows,{action:'add',row:trade('c','SELL',2,110,0,earlier)}),/INSUFFICIENT_SHARES/)
  assert.throws(()=>editBook(rows,{action:'add',row:rows[0]}),/DUPLICATE_EVENT/)
  assert.throws(()=>replay([trade('x','BUY',2,33,0,'2026-11-22')]),/BAD_SESSION/)
  assert.throws(()=>replay([trade('x','BUY',2,33,0,'2026-11-24')]),/BAD_SESSION/)
  assert.throws(()=>replay([trade('x','BUY',1e-9,33)]),/INVALID_TRADE/)
  assert.throws(()=>replay([trade('x','SPLIT',2,0)]),/INSUFFICIENT_SHARES/)
  assert.throws(()=>replay([{...rows[0],ticker:'__proto__'}]),/BAD_TICKER/)
  assert.equal(rows.length,2)
  assert.equal(replay(rows).realized,60)
  assert.equal(editBook(rows,{action:'void',id:'b'}).length,1)
})

test('simulated news filters union holding, watchlist and custom sources without duplicate stories',()=>{
  const state=loadSettings(null)
  const held=['MSFT','AMD'], watch=['MSFT','NOK']
  state.settings.symbols=['AMD','NOK']
  const {mine,events}=filterStories(state,held,watch)
  assert.deepEqual(new Set(mine.map(e=>e.ticker)),new Set(['MARKET','MSFT','AMD','NOK']))
  assert.equal(new Set(mine.map(e=>e.id)).size,mine.length)
  assert.equal(events.length,scenariosList.length)
  for(const symbol of tickers)assert(events.some(e=>e.ticker===symbol))
  state.settings.direction='negative'
  state.settings.market=false
  const filtered=filterStories(state,held,watch).mine
  assert(filtered.length>0 && filtered.every(e=>e.side==='negative'&&e.ticker!=='MARKET'))
  state.read=filtered.map(e=>e.id)
  const parsed=loadSettings(JSON.stringify(state))
  assert.equal(filterStories(parsed,held,watch).mine.filter(e=>e.unread).length,0)
  assert(filterStories(parsed,held,watch).events.some(e=>e.unread))
  assert.deepEqual(loadSettings('broken'),loadSettings(null))
})
