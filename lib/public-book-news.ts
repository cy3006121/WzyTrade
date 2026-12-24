import { barsAt, latestDate, percent, spyBars, tickers, type Ticker } from './market'
import { isTicker } from './public-book'

export type Sentiment='positive'|'negative'
export type Settings={
  holdings:boolean
  watches:boolean
  market:boolean
  allStocks:boolean
  symbols:Ticker[]
  direction:Sentiment|'both'
}
export type Story={
  id:string
  ticker:Ticker|'MARKET'
  day:string
  side:Sentiment
  title:string
  prompt:string
  move:string
}
type Preference={settings:Settings;read:string[]}

const baseline:Settings={
  holdings:true,watches:true,allStocks:false,market:true,symbols:[],direction:'both',
}
const scenarios={
  positive:[
    ['若新訂單增加，預期營收上修','核對訂單轉為營收的時點，再檢視毛利率能否維持。'],
    ['若營業利益率優於預期','比較本業獲利與一次性收益，確認改善是否有機會延續。'],
    ['若新產品帶動需求成長','追蹤新客戶占比及後續回購，觀察營收成長能否抵銷初期成本。'],
    ['若公司提高年度財測','核對管理層的需求與成本假設，檢查估值是否已反映利多。'],
  ],
  negative:[
    ['若主要客戶延後採購','比對遞延訂單與取消訂單的比重，重新檢查部位風險。'],
    ['若成本攀升壓縮毛利','檢查公司轉嫁成本的能力，確認毛利下滑是否改變原先假設。'],
    ['若年度財測下修','核對營收與獲利的調整幅度，檢視持股是否過度集中。'],
    ['若庫存天數大幅上升','核對終端需求與現金流，評估後續減價或減損的可能性。'],
  ],
}
const macro={
  positive:['若利率下降，融資壓力緩解','區分通膨降溫與需求走弱，兩者對不同產業的影響可能相反。'],
  negative:['若利率上升，資金成本增加','比較高負債與長期成長型公司的敏感度，再檢查持股集中程度。'],
}

// Pair each hypothetical headline with a price move from the same synthetic
// chart that visitors can inspect. No external news, accounts or subscriptions.
function exercises(ticker:Ticker|'MARKET',index:number):Story[] {
  const bars=(ticker==='MARKET'?spyBars:barsAt(ticker,latestDate)).slice(-21)
  const moves=bars.slice(1).map((bar,i)=>({day:bar.date,pct:100*(bar.close/bars[i].close-1)}))
  return (['positive','negative'] as const).flatMap(side=>{
    const ascending=side==='negative'
    const move=moves.slice().sort((a,b)=>ascending?a.pct-b.pct:b.pct-a.pct)[0]
    if(!move||move.pct===0||(move.pct<0)!==ascending)return []
    const [title,prompt]=ticker==='MARKET'?macro[side]:scenarios[side][index%scenarios[side].length]
    return [{id:[ticker,move.day,side].join('-'),ticker,day:move.day,side,title,prompt,move:percent(move.pct)}]
  })
}
export const scenariosList=[...tickers.flatMap(exercises),...exercises('MARKET',0)].sort((a,b)=>b.day.localeCompare(a.day))
const knownStories=new Set(scenariosList.map(e=>e.id))

export function loadSettings(raw:string|null):Preference{
  const fresh={settings:baseline,read:[]}
  try{
    const data=JSON.parse(raw||'null'), s=data?.settings
    if(!s)return fresh
    const read:string[]=Array.isArray(data.read)?data.read.filter((v:unknown)=>typeof v==='string'&&knownStories.has(v)):[]
    const symbols:Ticker[]=Array.isArray(s.symbols)?s.symbols.filter(isTicker):[]
    return {
      settings:{
        direction:s.direction==='positive'||s.direction==='negative'?s.direction:'both',
        symbols:[...new Set(symbols)].slice(0,30),market:s.market!==false,holdings:s.holdings!==false,
        watches:s.watches!==false,allStocks:s.allStocks===true,
      },
      read:[...new Set(read)],
    }
  } catch{return fresh}
}

export function filterStories({settings:s,read}:Preference,holdings:Ticker[],watches:string[]){
  const selected=new Set<Ticker>([
    ...s.symbols,...(s.holdings?holdings:[]),...(s.watches?watches.filter(isTicker):[])
  ])
  const seen=new Set(read)
  const events=scenariosList.map(e=>({
    ...e,unread:!seen.has(e.id),
    mine:(s.direction==='both'||s.direction===e.side)
       &&(e.ticker==='MARKET'?s.market:s.allStocks||selected.has(e.ticker)),
  }))
  return {selected,events,mine:events.filter(e=>e.mine)}
}
