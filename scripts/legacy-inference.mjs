// Reproduce one historical AS15 research cross-section. Never load simulated
// snapshot inputs, trade the scores, or recompute breadth on the 617-stock pool.
import {readFileSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {chartURL, verifySeries} from '../research/horizons/download.mjs';
import {LOOKBACK} from './engine/features.mjs';
import {universe} from './engine/universe.mjs';
import {frameFor, names, predict} from './engine/v2-frame.mjs';
import {candidate} from './engine/v2-weights.mjs';

const {dates, symbols} = JSON.parse(readFileSync(new URL('../research/universe.json', import.meta.url)));
const report = JSON.parse(readFileSync(new URL('../backend/v2/report.json', import.meta.url)));
const tickers = universe.map(([ticker]) => ticker);
const calendar = new Set(dates);
const windowDates = dates.slice(-LOOKBACK);

function verifyModel() {
  const {version, through, features, weights} = candidate;
  if (new Set(tickers).size !== 64 || tickers.some(t => !symbols.includes(t)) ||
      version !== report.version || through !== report.test.through ||
      !calendar.has(through) || through >= dates.at(-1) ||
      features.length !== names.length || features.some((f, i) => names[i] !== f) ||
      weights.kind !== 'ridge' || !Number.isFinite(weights.bias) ||
      ![weights.coef, weights.mean, weights.std].every(a => a.length === names.length && a.every(Number.isFinite)) ||
      weights.std.some(s => s <= 0)) throw Error('AS15_MODEL_MISMATCH');
}

function readSymbol(read, ticker, meta) {
  const bytes = read('daily/' + ticker + '.json');
  const rows = verifySeries(ticker, bytes, meta);
  // Index by actual session. A gap cannot be filled with an older close.
  return new Map(rows.slice(-LOOKBACK).map(row => [row.date, row]));
}

export function inferLegacy(read) {
  verifyModel();
  const manifest = JSON.parse(read('manifest.json'));
  const {version, through, weights} = candidate, asOf = dates.at(-1);
  if (manifest.end !== asOf || manifest.start !== dates[0] ||
      manifest.basis !== 'USD regular-session split-adjusted OHLCV, excluding dividends' ||
      manifest.source !== new URL('.', chartURL('SPY')).href) {
    throw Error('AS15_ARCHIVE_MISMATCH');
  }
  const series = new Map(['SPY', ...tickers].map(t => [t, readSymbol(read, t, manifest.symbols[t])]));
  // Original screening, sector groups, 90% coverage gate and 41-feature order.
  const frame = frameFor(windowDates, series);
  const scores = {}, unavailable = {};
  for (const {ticker, x} of frame.rows) {
    const score = predict(x, weights);
    if (!Number.isFinite(score)) throw Error('AS15_NONFINITE');
    scores[ticker] = Number(score.toFixed(8));
  }
  for (const ticker of tickers) {
    if (!Object.hasOwn(scores, ticker)) {
      unavailable[ticker] = frame.missing.includes(ticker) ? '缺少連續 100 日行情' : '未通過原模型初篩';
    }
  }
  return {version, through, asOf, universe: tickers.length, covered: frame.covered,
    scored: frame.rows.length, scores, unavailable};
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const [directory, option] = process.argv.slice(2);
  if (!directory || (option && option !== '--verify')) {
    throw Error('Usage: node scripts/legacy-inference.mjs <research-data> [--verify]');
  }
  const result = inferLegacy(path => readFileSync(join(directory, path)));
  const file = new URL('../lib/legacy-analysis.json', import.meta.url);
  if (option === '--verify') {
    if (JSON.stringify(result) !== JSON.stringify(JSON.parse(readFileSync(file)))) {
      throw Error('AS15_SNAPSHOT_MISMATCH');
    }
  } else {
    writeFileSync(file, JSON.stringify(result, null, 2) + '\n');
  }
  console.log(result.version, result.asOf, result.scored, 'of', result.universe);
}
