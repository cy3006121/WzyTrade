import fallback from './public-summary.json';
export type Daily = {day:string;covered:number;passed:number;plans:number;entries:number;closed:number};
export const snapshotUrl='https://yrxbzteencnzfxtiwvwf.supabase.co/storage/v1/object/public/wzytrade-daily-public/daily.json';
export const archived:Daily[]=fallback.sessions;
export function parseDailyDocument(value:unknown, now=new Date()):Daily[]{
  const x=value as {schema?:number;universe?:number;sessions?:Daily[]};
  const count=(n:number,low=0,high=617)=>Number.isInteger(n)&&n>=low&&n<=high;
  if(x?.schema!==1||x.universe!==617||!Array.isArray(x.sessions)||x.sessions.length<1||x.sessions.length>5) throw Error('schema');
  let before='9999-01-01';
  return x.sessions.map(({day,covered,passed,plans,entries,closed})=>{
    if(typeof day!=='string'||!/^\d{4}-\d\d-\d\d$/.test(day)||new Date(day).toISOString().slice(0,10)!==day||day>=before||
      day>now.toISOString().slice(0,10)||!count(covered,556)||!count(passed,50,covered)||!count(plans)||!count(entries)||!count(closed))throw Error('session');
    before=day;
    return {day,covered,passed,plans,entries,closed};
  })
}
export const tvChart = (symbol:string) => 'https://tw.tradingview.com/chart/?symbol=' + encodeURIComponent(symbol);
const chartTypes=['advanced-chart','market-overview','single-quote','ticker-tape'] as const;
export function tvFrame(widget:typeof chartTypes[number],config:Record<string,unknown>,origin:string){
  if(!chartTypes.includes(widget))throw Error('Unsupported quote chart');
  // Keep market widgets cross-origin. Their scripts cannot access the desk's local journal.
  const payload={...config,width:'100%',height:'100%',...(origin?{'page-uri':origin}:{})};
  return 'https://www.tradingview-widget.com/embed-widget/'+widget+'/?locale=zh_TW#'+encodeURIComponent(JSON.stringify(payload));
}
