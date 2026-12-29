import names from './listings.json';
import archive from './market-trends.json';
import type {Forecast,Period} from './horizon-data';
export const marketUrl = 'https://yrxbzteencnzfxtiwvwf.supabase.co/storage/v1/object/public/wzytrade-live-public/market.json';
export const closeUrl = 'https://yrxbzteencnzfxtiwvwf.supabase.co/storage/v1/object/public/wzytrade-live-public/close.json';
const stocks = new Set(names.map(s=>s.ticker));
type Group = {count:number;total:number;up:number;down:number;flat:number;changePct:number|null;at:string|null};
export type Market = {asOf:string; updatedAt:string; openAt:string; closeAt:string; source:string; groups:Record<string,Group>};
export type Publication = {
  asOf:string; source:string; closeAt:string; sessions:string[]; trends:typeof archive|null;
  horizons: Record<Period,{asOf:string;days:number;lookback:number;count:number;rows:Record<string,Forecast[]>}>;
};

const dayFormat = new Intl.DateTimeFormat('sv-SE',{timeZone:'America/New_York',year:'numeric',month:'2-digit',day:'2-digit'});
const timeFormat = new Intl.DateTimeFormat('en-GB',{timeZone:'America/New_York',hourCycle:'h23',hour:'2-digit',minute:'2-digit'});
export const marketDay = (time:number) => dayFormat.format(time);
export const marketTime = (iso:string) => timeFormat.format(Date.parse(iso));
function session(day:string) {
  if (typeof day!=='string'||!/^\d{4}-\d\d-\d\d$/.test(day)||!Number.isFinite(Date.parse(day))) return false;
  const utc=new Date(day);
  return utc.toISOString().slice(0,10)===day && utc.getUTCDay()>0 && utc.getUTCDay()<6;
}
function instant(value:string) {
  if (typeof value!=='string'||!/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|\+00:00)$/.test(value)||!Number.isFinite(Date.parse(value))||
      new Date(value).toISOString().slice(0,10)!==value.slice(0,10))
    throw Error('time');
  return Date.parse(value);
}
function sourceLabel(value:string) {
  if(typeof value!=='string' || !value.trim() || value.length>100) throw Error('source');
  return value;
}
const positive=(n:number)=>Number.isFinite(n)&&n>0&&n<=Number.MAX_SAFE_INTEGER;

export function parseMarket(value:unknown,now=Date.now()):Market {
  const {asOf,updatedAt,openAt,closeAt,source,groups}=value as Market;
  const published=instant(updatedAt),open=instant(openAt),close=instant(closeAt);
  if(!session(asOf)||marketDay(open)!==asOf||marketDay(close)!==asOf||close<=open||
     published<open||published>now+60_000) throw Error('market');
  const clean:Market={asOf,updatedAt,openAt,closeAt,source:sourceLabel(source),groups:{}};
  for(const {id,total} of archive.series.slice(1)) {
    const {count,up,down,flat,changePct,at}=groups[id];
    if(groups[id].total!==total||count!==up+down+flat||
      ![count,up,down,flat].every(n=>Number.isInteger(n)&&n>=0&&n<=total)) throw Error('breadth');
    if(count>0) {
      if(!Number.isFinite(changePct)||!at||marketDay(instant(at))!==asOf||instant(at)>published+60_000)
        throw Error('change');
    } else if(changePct!==null||at!==null) throw Error('missing');
    clean.groups[id]={count,total,up,down,flat,changePct,at};
  }
  const {all,...sectors}=clean.groups;
  for(const key of ['up','down','flat'] as const)
    if(all.count<556||Object.values(sectors).reduce((n,sector)=>n+sector[key],0)!==all[key]) throw Error('counts');
  return clean;
}

function parseTrends(data:typeof archive,dates:string[]) {
  if(!Array.isArray(data.dates)||data.dates.length!==64||!Array.isArray(data.series)||data.series.length!==archive.series.length||
    data.dates.some((d,i)=>d!==dates[dates.length-64+i])) throw Error('trend dates');
  const series=archive.series.map(({id,name,total},i)=>{
    const row=data.series[i];
    if(row.id!==id||row.total!==total||!Number.isInteger(row.count)||row.count<1||row.count>total||
       !Array.isArray(row.values)||row.values.length!==64||row.values[0]!==100||!row.values.every(positive)) throw Error('trend');
    return {id,name,total,count:row.count,values:row.values};
  });
  if(series.slice(2).reduce((n,r)=>n+r.count,0)!==series[1].count) throw Error('coverage');
  return {dates:data.dates,series};
}

function parseRow(row:Forecast,day:string):Forecast {
  const {asOf,prediction,volatility,drawdown,intercept,trainedThrough,plan,contributions}=row;
  if(asOf!==day||!session(trainedThrough)||trainedThrough>=day||
     ![prediction,volatility,drawdown,intercept].every(Number.isFinite)||volatility<0||drawdown<0||drawdown>100||
     !Array.isArray(contributions)||contributions.length!==10||
     contributions.some(item=>!Array.isArray(item)||typeof item[0]!=='string'||item[0].length>64||!Number.isFinite(item[1]))||
     Math.abs(prediction-contributions.reduce((n,[,v])=>n+v,intercept))>0.00001) throw Error('forecast');
  const clean:Forecast={asOf,close:null,prediction,volatility,drawdown,intercept,trainedThrough,plan:null,
    contributions:contributions.map(([name,v])=>[name,v])};
  if(Number.isFinite(row.legacy)) clean.legacy=row.legacy;
  if(plan!==null) {
    const {stop,buyLow,buyHigh,tp1,tp2}=plan;
    const levels=[stop,buyLow,buyHigh,tp1,tp2];
    if(!levels.every((p,i)=>positive(p)&&(!i||levels[i-1]<p))) throw Error('levels');
    clean.plan={stop,buyLow,buyHigh,tp1,tp2};
    clean.close=buyHigh;
  }
  return clean;
}

const periods={short:[15,100],medium:[63,150],long:[252,253]};
export function parseClose(value:unknown,now=Date.now()):Publication {
  const {asOf,source,closeAt,sessions,trends,horizons}=value as Publication;
  if(marketDay(instant(closeAt))!==asOf||instant(closeAt)+45*60_000>now) throw Error('not closed');
  if(!session(asOf)||asOf>marketDay(now)||!Array.isArray(sessions)||sessions.length!==253||
      sessions.at(-1)!==asOf||sessions.some((d,i)=>!session(d)||(i&&d<=sessions[i-1]))) throw Error('sessions');
  const clean={} as Publication['horizons'];
  const prices=new Map<string,number>();
  for(const period of Object.keys(periods) as Period[]) {
    const series=horizons[period];
    const [days,lookback]=periods[period];
    if(series.days!==days||series.lookback!==lookback||series.asOf!==asOf||!series.rows||Array.isArray(series.rows)||
       series.count<556||series.count!==Object.keys(series.rows).length) throw Error('period');
    const rows:Record<string,Forecast[]>={};
    for(const [ticker,records] of Object.entries(series.rows)) {
      if(!stocks.has(ticker)||!Array.isArray(records)||records.length!==1) throw Error('ticker');
      const row=parseRow(records[0],asOf);
      if(row.close!==null) {
        if(prices.has(ticker)&&prices.get(ticker)!==row.close) throw Error('mismatched reference');
        prices.set(ticker,row.close);
      }
      rows[ticker]=[row];
    }
    clean[period]={asOf,days,lookback,count:series.count,rows};
  }
  if(!prices.size) throw Error('no predictions');
  return {asOf,source:sourceLabel(source),closeAt,sessions,horizons:clean,trends:trends===null?null:parseTrends(trends,sessions)};
}
