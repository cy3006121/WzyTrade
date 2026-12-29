// Shared by the research downloader, the nightly worker and offline replay.
// The H1 eligibility date is a protocol cutoff, not an assertion of IPO date.
// Rebrands before a cutoff must not silently expand H1's observation window.
import previous from '../expanded/summary.json' with {type:'json'};
import universe from '../universe.json' with {type:'json'};
import listings from '../../lib/listings.json' with {type:'json'};

const venues = {NYSE:['NYQ'], NASDAQ:['NMS','NGM','NCM'], BATS:['BTS'], AMEX:['ASE']};
const issuers = new Map(listings.map(row=>[row.ticker,row.exchange]));
export const fields = ['open','high','low','close','volume'];
export const symbolFor = ticker => ticker.replace('.', '-');
export const venueOK = (ticker,exchange) => ticker==='SPY' ? exchange==='PCX'
  : venues[issuers.get(ticker)]?.includes(exchange)===true;
export function firstSession(ticker) {
  if(ticker==='SPY') return universe.dates[0];
  const since=previous.coverage[ticker]?.[0];
  if(!issuers.has(ticker)||typeof since!=='string')throw Error('Unknown issue');
  return since;
}
export function dailyIdentity(ticker,meta) {
  return meta?.symbol===symbolFor(ticker)&&meta.currency==='USD'&&venueOK(ticker,meta.exchangeName)&&
    meta.instrumentType===(ticker==='SPY'?'ETF':'EQUITY')&&
    meta.exchangeTimezoneName==='America/New_York'&&meta.dataGranularity==='1d';
}
export function validOHLCV({open,high,low,close,volume}) {
  return [open,high,low,close].every(x=>Number.isFinite(x)&&x>0)&&
    low<=Math.min(open,close)&&high>=Math.max(open,close)&&
    Number.isSafeInteger(volume)&&volume>0;
}
