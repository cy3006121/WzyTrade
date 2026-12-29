/**
 * Optional research input, never invoked by the website or its build.
 * Run from the repository root only for data you have permission to use.
 * node research/horizons/download.mjs [SPY NOK CRWV ...]
 * node research/horizons/download.mjs --verify    (offline, requires every file)
 */
import {mkdirSync, readFileSync, writeFileSync, renameSync, existsSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {setTimeout as wait} from 'node:timers/promises';
import {fileURLToPath} from 'node:url';
import {resolve} from 'node:path';
import universe from '../universe.json' with {type:'json'};
import previous from '../expanded/summary.json' with {type:'json'};
import listings from '../../lib/listings.json' with {type:'json'};

const {dates, symbols} = universe;
const calendar = new Set(dates);
const issuers = new Map(listings.map(row => [row.ticker, row]));
const directory = 'research-data/daily';
const ledger = 'research-data/manifest.json';
const source = 'https://query1.finance.yahoo.com/v8/finance/chart/';
const sha = data => createHash('sha256').update(data).digest('hex');
const symbolFor = ticker => ticker.replace('.', '-');
const seconds = day => Date.parse(day + 'T00:00:00Z') / 1000;
const fields = ['open','high','low','close','volume'];
const venues = {NYSE:['NYQ'], NASDAQ:['NMS','NGM','NCM'], BATS:['BTS'], AMEX:['ASE']};
const venueOK = (ticker, exchange) => ticker === 'SPY' ? exchange === 'PCX'
  : venues[issuers.get(ticker)?.exchange]?.includes(exchange);
const firstSession = ticker => ticker === 'SPY' ? dates[0] : previous.coverage[ticker][0];

function validOHLCV({open,high,low,close,volume}) {
  return [open,high,low,close].every(x => Number.isFinite(x) && x > 0) &&
    low <= Math.min(open,close) && high >= Math.max(open,close) &&
    Number.isSafeInteger(volume) && volume > 0;
}

export function chartURL(ticker) {
  if (ticker !== 'SPY' && !symbols.includes(ticker)) throw Error('Unknown symbol');
  const url = new URL(symbolFor(ticker), source);
  url.search = new URLSearchParams({
    interval: '1d', period1: seconds(dates[0]), period2: seconds(dates.at(-1)) + 86400,
    events: 'splits', includePrePost: 'false'
  });
  return url;
}

// The quote arrays use the provider's split-adjusted share basis. Do not
// substitute adjclose (cash dividends) or apply the split factors a second time.
export function normalizeDaily(ticker, payload) {
  const {error, result} = payload?.chart ?? {};
  if (error || result?.length !== 1) throw Error('Missing chart');
  const {meta, timestamp, indicators} = result[0];
  const quote = indicators?.quote?.[0];
  const benchmark = ticker === 'SPY';
  if ((!benchmark && !issuers.has(ticker)) ||
      meta?.symbol !== symbolFor(ticker) || meta.currency !== 'USD' ||
      !venueOK(ticker, meta.exchangeName) ||
      meta.instrumentType !== (benchmark ? 'ETF' : 'EQUITY') ||
      meta.exchangeTimezoneName !== 'America/New_York' || meta.dataGranularity !== '1d')
    throw Error('Chart identity mismatch');
  if (!Array.isArray(timestamp) || !timestamp.length || fields.some(
    field => !Array.isArray(quote?.[field]) || quote[field].length !== timestamp.length
  )) throw Error('Invalid chart shape');

  // Exclude earlier issues that reused a ticker, using only the previous
  // universe audit's first valid listing date, never predictions or returns.
  const since = firstSession(ticker);
  const bars = [], skipped = [];
  const seen = new Set();
  for (const [i, stamp] of timestamp.entries()) {
    if (!Number.isSafeInteger(stamp)) throw Error('Invalid timestamp');
    // US regular-session bars and their UTC timestamps share a calendar date.
    const date = new Date(stamp * 1000).toISOString().slice(0, 10);
    if (seen.has(date)) throw Error('Duplicate session ' + date);
    seen.add(date);
    if (!calendar.has(date) || date < since) {
      skipped.push([date, date < since ? 'before listing' : 'outside calendar']);
      continue;
    }
    const [open, high, low, close, volume] = fields.map(field => quote[field][i]);
    if (!validOHLCV({open, high, low, close, volume})) {
      skipped.push([date, 'invalid OHLCV']);
      continue;
    }
    bars.push({date, open, high, low, close, volume});
  }
  if (!bars.length) throw Error('No eligible sessions');
  bars.sort((a,b) => a.date.localeCompare(b.date));
  const present = new Set(bars.map(bar => bar.date));
  const gaps = dates.filter(day => day >= since && !present.has(day));
  return {bars, audit: {
    name: meta.longName ?? meta.shortName, expected: issuers.get(ticker)?.name ?? 'SPDR S&P 500 ETF Trust',
    exchange: meta.exchangeName, since, first: bars[0].date, last: bars.at(-1).date,
    count: bars.length, skipped, gaps
  }};
}

export function verifySeries(ticker, data, audit) {
  if (!audit || audit.url !== chartURL(ticker).href || !venueOK(ticker, audit.exchange) ||
      audit.since !== firstSession(ticker) || sha(data) !== audit.sha256)
    throw Error('Invalid source or checksum: ' + ticker);
  const bars = JSON.parse(data);
  if (!Array.isArray(bars) || !bars.length || bars.length !== audit.count ||
      bars[0].date !== audit.first || bars.at(-1).date !== audit.last)
    throw Error('Incorrect coverage: ' + ticker);
  const seen = new Set();
  for (const [index, bar] of bars.entries()) {
    if (!calendar.has(bar.date) || bar.date < audit.since ||
        (index > 0 && bar.date <= bars[index - 1].date) || !validOHLCV(bar))
      throw Error('Invalid bar: ' + ticker + ' ' + bar.date);
    seen.add(bar.date);
  }
  const gaps = dates.filter(day => day >= audit.since && !seen.has(day));
  if (JSON.stringify(gaps) !== JSON.stringify(audit.gaps))
    throw Error('Incorrect gap audit: ' + ticker);
  return bars;
}

function verifyAll() {
  const manifest = JSON.parse(readFileSync(ledger, 'utf8'));
  const targets = ['SPY', ...symbols];
  if (manifest.source !== source || manifest.start !== dates[0] || manifest.end !== dates.at(-1) ||
      Object.keys(manifest.errors).length || Object.keys(manifest.symbols).length !== targets.length)
    throw Error('Incomplete or incompatible manifest');
  const digest = createHash('sha256');
  let bars = 0, gaps = 0;
  const changedCounts = [];
  for (const ticker of targets) {
    const audit = manifest.symbols[ticker];
    verifySeries(ticker, readFileSync(directory + '/' + ticker + '.json','utf8'), audit);
    if (audit.last !== manifest.end || (ticker === 'SPY' && audit.gaps.length))
      throw Error('Incomplete benchmark or stale data: ' + ticker);
    digest.update(ticker + ' ' + audit.sha256 + '\n');
    bars += audit.count;
    gaps += audit.gaps.length;
    if (ticker !== 'SPY' && previous.coverage[ticker][1] !== audit.count) changedCounts.push(ticker);
  }
  console.log({stocks:symbols.length, benchmark:'SPY', through:manifest.end, bars, gaps,
    changedCounts, sha256:digest.digest('hex')});
}

function save(path, data) {
  writeFileSync(path + '.part', data, {flag:'w'});
  renameSync(path + '.part', path);
}

async function download(requested) {
  const targets = [...new Set(requested.length ? requested : ['SPY','NOK','CRWV','NVDA','AAPL','TSM','ASML',...symbols])];
  targets.forEach(chartURL);
  mkdirSync(directory, {recursive:true});
  const manifest = existsSync(ledger) ? JSON.parse(readFileSync(ledger,'utf8')) : {
    source, start: dates[0], end: dates.at(-1), basis: 'USD regular-session split-adjusted OHLCV, excluding dividends',
    symbols: {}, errors: {}
  };
  if (manifest.start !== dates[0] || manifest.end !== dates.at(-1) || manifest.source !== source)
    throw Error('Mismatched dataset. Archive the previous research-data directory before continuing.');
  for (const [i, ticker] of targets.entries()) {
    const path = directory + '/' + ticker + '.json';
    const url = chartURL(ticker);
    const saved = manifest.symbols[ticker];
    if (saved && existsSync(path)) {
      verifySeries(ticker, readFileSync(path,'utf8'), saved);
      continue;
    }
    let halt = false;
    try {
      const response = await fetch(url, {
        signal: AbortSignal.timeout(20000), redirect:'error', headers:{'User-Agent':'WzyTrade/1.0 (research)'}
      });
      if (!response.ok) {
        halt = [401,403,429].includes(response.status) || response.status >= 500;
        throw Error('HTTP ' + response.status);
      }
      const {bars, audit} = normalizeDaily(ticker, await response.json());
      const data = JSON.stringify(bars) + '\n';
      save(path, data);
      manifest.symbols[ticker] = {...audit, url:url.href, retrieved:new Date().toISOString(), sha256:sha(data)};
      delete manifest.errors[ticker];
      console.log(i+1, ticker, bars.length, audit.last, 'gaps:', audit.gaps.length);
    } catch (err) {
      console.error(ticker, err.message);
      delete manifest.symbols[ticker];
      manifest.errors[ticker] = err.message;
      process.exitCode = 1;
      if (ticker === 'SPY' || err.cause?.code === 'ENOTFOUND') halt = true;
    }
    save(ledger, JSON.stringify(manifest, null, 2) + '\n');
    if (halt) break;
    await wait(500);
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (process.argv[2] === '--verify') verifyAll();
  else await download(process.argv.slice(2));
}
