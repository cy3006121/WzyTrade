// After-close inference, with no fitting, outcomes or access to the backtest.
// The scheduler supplies the final 253 *closed* XNYS sessions and each symbol's
// split-adjusted regular-session USD OHLCV for just that interval, oldest first.
import scope from '../universe.json' with {type:'json'};
import fitted from './models.json' with {type:'json'};
import {align,specs,validateFits,years} from './model.mjs';
import {forecastRow} from './snapshot.mjs';
import {marketFeatures} from '../../scripts/engine/features.mjs';
import {grossReturns,marketTrends} from './live-trends.mjs';
import {firstSession} from './bar-policy.mjs';
export {sectors} from './live-trends.mjs';

export const symbols=scope.symbols;
const eligible=new Set(symbols);
const periods=Object.keys(specs);
const latest=years.at(-1);
for (const period of periods) validateFits(period,fitted.weights[period],scope.dates);

function calendarFor(dates) {
  if (!Array.isArray(dates) || dates.length!==specs.long.lookback ||
      dates.at(-1)<fitted.provenance.through) throw Error('Invalid close window');
  const known=dates.filter(d=>d<=fitted.provenance.through);
  const calendar=new Map();
  for (const [i,date] of dates.entries()) {
    const day=new Date(date+'T00:00:00Z');
    if (typeof date!=='string' || !Number.isFinite(day.getTime()) || day.toISOString().slice(0,10)!==date ||
        [0,6].includes(day.getUTCDay()) || (i && date<=dates[i-1]) ||
        (i<known.length && date!==scope.dates.at(i-known.length)))
      throw Error('Invalid XNYS calendar');
    calendar.set(date,i);
  }
  return calendar;
}

// Private intermediate only. A batch can be released from memory as soon as
// its rows and constituent returns are calculated. Missing slots stay missing.
export function inferBatch({dates,histories}) {
  const calendar=calendarFor(dates);
  const date=dates.at(-1), t=dates.length-1;
  const spy=align(histories.SPY??[],calendar);
  if (spy.some(bar=>!bar)) throw Error('Incomplete SPY benchmark');
  const market=marketFeatures(spy.slice(-specs.short.lookback));
  const members={};
  for (const [ticker,history] of Object.entries(histories)) {
    if (ticker==='SPY') continue;
    if (!eligible.has(ticker)) throw Error('Unknown symbol');
    const since=firstSession(ticker);
    const bars=align(history.filter(bar=>bar.date>=since),calendar);
    const member={returns:grossReturns(dates.slice(-64),bars.slice(-64))};
    for (const period of periods) {
      const model=fitted.weights[period][latest];
      const row=forecastRow({ticker,bars,spy,t,date,model,market:period==='short'?market:null,live:true});
      if (row) {
        // The observation plan already contains a rounded reference level.
        // Never export the input close or any OHLCV history to public storage.
        const {close,...forecast}=row;
        member[period]=forecast;
      }
    }
    members[ticker]=member;
  }
  return {dates,benchmark:grossReturns(dates,spy),members};
}

export function mergeBatches(batches) {
  if (!batches.length) throw Error('No inference batches');
  const {dates,benchmark}=batches[0];
  const asOf=dates.at(-1);
  const returns={SPY:benchmark.slice(-63)};
  const horizons={};
  for (const period of periods) {
    const {days,lookback}=specs[period];
    horizons[period]={days,lookback,count:0,asOf,rows:{}};
  }
  for (const batch of batches) {
    if (batch.dates.length!==dates.length || dates.some((d,i)=>d!==batch.dates[i]) ||
        batch.benchmark.length!==benchmark.length || benchmark.some((v,i)=>v!==batch.benchmark[i]))
      throw Error('Mismatched inference batches');
    for (const [ticker,member] of Object.entries(batch.members)) {
      if (Object.hasOwn(returns,ticker)) throw Error('Duplicate symbol');
      returns[ticker]=member.returns;
      for (const period of periods) {
        if (!member[period]) continue;
        horizons[period].rows[ticker]=[member[period]];
        horizons[period].count++;
      }
    }
  }
  return {asOf,sessions:dates,horizons,trends:marketTrends(dates.slice(-64),returns)};
}

export function inferClose(input) {
  return mergeBatches([inferBatch(input)]);
}
