import changes from './issuer-changes.json';

// Only for navigation, search and plain bookmarks. Do not merge price
// histories, forecast rows, orders, or positions across ticker changes.
const redirects=new Map(changes.map(item=>[item.former,item.ticker]));
export function currentTicker(value:string){
  const symbol=value.toUpperCase().replace('-', '.');
  return redirects.get(symbol)??symbol;
}
export const tickerChange=(ticker:string)=>changes.find(c=>c.ticker===ticker);
