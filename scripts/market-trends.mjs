// Descriptive, end-of-window comparison only. Never use this fixed cohort
// (which requires complete history through the final close) in a backtest.
import {createHash} from 'node:crypto';
import {readFileSync, writeFileSync} from 'node:fs';
import {pathToFileURL} from 'node:url';
import listings from '../lib/listings.json' with {type:'json'};
import universe from '../research/universe.json' with {type:'json'};
import models from '../research/horizons/models.json' with {type:'json'};
import {verifySeries} from '../research/horizons/download.mjs';

// These ids link to related ETF charts. The sector series are computed from
// issuers in our universe, never substituted for ETF or exchange quotes.
const sectors = {
  XLK:'資訊科技', XLC:'通訊服務', XLY:'非必需消費', XLP:'必需消費', XLE:'能源',
  XLF:'金融', XLV:'醫療保健', XLI:'工業', XLB:'原物料', XLRE:'房地產', XLU:'公用事業',
};

export function indexSeries(id, name, dates, histories) {
  const members = histories.filter(bars => bars.length === dates.length &&
    bars.every((b,i) => b.date === dates[i] && Number.isFinite(b.close) && b.close > 0));
  if (!members.length) throw Error('No complete series for ' + id);
  // Compound each day's equally weighted return, rounding only the export.
  const values = [100];
  let index = 100;
  for (let i=1; i<dates.length; i++) {
    index *= members.reduce((sum,bars) => sum + bars[i].close / bars[i-1].close, 0) / members.length;
    if (!Number.isFinite(index) || index <= 0) throw Error('Invalid index for ' + id);
    values.push(Number(index.toFixed(6)));
  }
  return {id, name, count:members.length, total:histories.length, values};
}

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
  const history = new Map();
  for (const ticker of ['SPY', ...symbols]) {
    const audit = manifest.symbols[ticker];
    const bars = verifySeries(ticker, readFileSync('research-data/daily/'+ticker+'.json'), audit);
    digest.update(ticker+' '+audit.sha256+'\n');
    history.set(ticker, bars.slice(-dates.length));
  }
  if (digest.digest('hex') !== provenance.sha256) throw Error('H1 archive fingerprint mismatch');
  const groups = new Map(Object.values(sectors).map(name => [name, []]));
  if (new Set(listings.map(s => s.ticker)).size !== symbols.length || listings.length !== symbols.length)
    throw Error('Unexpected listing count');
  for (const {ticker,sector} of listings) {
    if (!history.has(ticker) || ticker === 'SPY' || !groups.has(sector)) throw Error('Unknown listing: '+ticker);
    groups.get(sector).push(history.get(ticker));
  }
  return {dates, series:[
    indexSeries('SPY','標普 500（SPY）',dates,[history.get('SPY')]),
    indexSeries('all','全股票池',dates,symbols.map(ticker => history.get(ticker))),
    ...Object.entries(sectors).map(([id,name]) => indexSeries(id,name,dates,groups.get(name))),
  ]};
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
