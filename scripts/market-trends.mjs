// Descriptive, end-of-window comparison only. Never use this fixed cohort
// (which requires complete history through the final close) in a backtest.
import {createHash} from 'node:crypto';
import {readFileSync, writeFileSync} from 'node:fs';
import {pathToFileURL} from 'node:url';
import listings from '../lib/listings.json' with {type:'json'};
import universe from '../research/universe.json' with {type:'json'};
import models from '../research/horizons/models.json' with {type:'json'};
import {verifySeries} from '../research/horizons/download.mjs';
import {grossReturns,marketTrends} from '../research/horizons/live-trends.mjs';
export {indexSeries} from '../research/horizons/live-trends.mjs';

function buildTrends() {
  const {symbols} = universe;
  const dates = universe.dates.slice(-64);
  const {provenance} = models;
  const manifest = JSON.parse(readFileSync('research-data/manifest.json'));
  if (manifest.source !== provenance.source || manifest.start !== provenance.start ||
      manifest.end !== provenance.through || manifest.end !== dates.at(-1) ||
      manifest.basis !== 'USD regular-session split-adjusted OHLCV, excluding dividends' ||
      Object.keys(manifest.errors).length || Object.keys(manifest.symbols).length !== symbols.length+1)
    throw Error('Expected the frozen H1 archive');
  const digest = createHash('sha256');
  const returns = {};
  for (const ticker of ['SPY', ...symbols]) {
    const audit = manifest.symbols[ticker];
    const bars = verifySeries(ticker, readFileSync('research-data/daily/'+ticker+'.json'), audit);
    digest.update(ticker+' '+audit.sha256+'\n');
    returns[ticker] = grossReturns(dates,bars.slice(-dates.length));
  }
  if (digest.digest('hex') !== provenance.sha256) throw Error('H1 archive fingerprint mismatch');
  if (listings.length!==symbols.length || listings.some(({ticker},i)=>ticker!==symbols[i]))
    throw Error('Unexpected listings');
  const trends=marketTrends(dates,returns);
  if (!trends) throw Error('Missing market series');
  return trends;
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const option = process.argv[2];
  if (option && option !== '--verify') throw Error('Usage: node scripts/market-trends.mjs [--verify]');
  const file = 'lib/market-trends.json';
  const trends = buildTrends();
  const text = JSON.stringify(trends,null,2)+'\n';
  if (option === '--verify') {
    if (readFileSync(file,'utf8') !== text) throw Error('Market indices differ from H1 reconstruction');
  } else writeFileSync(file,text);
  console.log(trends.dates[0], trends.dates.at(-1), trends.series.length, 'indices,',
    trends.series[1].count, 'of', trends.series[1].total, 'stocks');
}
