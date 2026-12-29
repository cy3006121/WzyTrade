import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {universe} from '../scripts/engine/universe.mjs';
import {candidate} from '../scripts/engine/v2-weights.mjs';
import {inferLegacy} from '../scripts/legacy-inference.mjs';
import {chartURL} from '../research/horizons/download.mjs';
import listings from '../lib/listings.json' with {type:'json'};
import previous from '../research/expanded/summary.json' with {type:'json'};

const {dates} = JSON.parse(readFileSync('research/universe.json'));
const tickers = universe.map(([ticker]) => ticker);

// In-memory unit tests only. The CLI and published snapshot never read these.
function fixture(editRows = () => {}, editManifest = () => {}) {
  const source = 'https://query1.finance.yahoo.com/v8/finance/chart/';
  const manifest = {source, start: dates[0], end: dates.at(-1), symbols: {},
    basis: 'USD regular-session split-adjusted OHLCV, excluding dividends'};
  const files = new Map();
  for (const t of ['SPY', ...tickers]) {
    const rows = dates.slice(-101).map(date => ({
      date, open: 50, high: 51, low: 49, close: 50, volume: 1_000_000,
    }));
    editRows(t, rows);
    const bytes = Buffer.from(JSON.stringify(rows));
    files.set('daily/' + t + '.json', bytes);
    const since = t === 'SPY' ? dates[0] : previous.coverage[t][0];
    const present = new Set(rows.map(r => r.date));
    const stock = listings.find(row => row.ticker === t);
    manifest.symbols[t] = {
      first: rows[0].date, last: rows.at(-1).date, count: rows.length,
      since, gaps: dates.filter(d => d >= since && !present.has(d)),
      exchange: t === 'SPY' ? 'PCX' : stock.exchange === 'NYSE' ? 'NYQ' : 'NMS',
      url: chartURL(t).href, sha256: createHash('sha256').update(bytes).digest('hex'),
    };
  }
  editManifest(manifest);
  files.set('manifest.json', Buffer.from(JSON.stringify(manifest)));
  return path => files.get(path);
}

test('AS15 archive rejects stale data, swapped symbols, modified bytes and duplicate dates', () => {
  assert.throws(() => inferLegacy(fixture(undefined, m => m.end = dates.at(-2))), /ARCHIVE_MISMATCH/);
  assert.throws(() => inferLegacy(fixture(undefined, m => m.symbols.AMD.url = m.symbols.NVDA.url)), /checksum: AMD/);
  assert.throws(() => inferLegacy(fixture(undefined, m => m.symbols.SPY.sha256 = '')), /checksum: SPY/);
  assert.throws(() => inferLegacy(fixture((t, rows) => {
    if (t === 'AMD') rows.at(-2).date = rows.at(-1).date;
  })), /Invalid bar: AMD/);
});

test('AS15 honors the original cross-sectional coverage gate and SPY alignment', () => {
  assert.throws(() => inferLegacy(fixture((t, rows) => {
    if (t === 'SPY') rows.splice(-20, 1);
  })), /SPY_INCOMPLETE/);
  assert.throws(() => inferLegacy(fixture((t, rows) => {
    if (tickers.slice(0, 7).includes(t)) rows.pop();
  })), /V2_COVERAGE/);
  const result = inferLegacy(fixture((t, rows) => {
    if (t === 'NVDA') rows.splice(-20, 1);
    if (t === 'AMD') rows.forEach(r => r.volume = 1);
  }));
  assert.equal(result.covered, 63);
  assert.equal(result.scored, 62);
  assert.equal(result.scores.NVDA, undefined);
  assert.equal(result.scores.AMD, undefined);
  assert.deepEqual(result.unavailable, {NVDA: '缺少連續 100 日行情', AMD: '未通過原模型初篩'});
});

test('published AS15 snapshot contains only original post-training scores and coverage metadata', () => {
  const {version, through, asOf, universe, covered, scored, scores, unavailable, ...extra} =
    JSON.parse(readFileSync('lib/legacy-analysis.json'));
  assert.deepEqual(extra, {});
  assert.equal(version, candidate.version);
  assert.equal(through, candidate.through);
  assert.ok(through < asOf);
  assert.equal(asOf, dates.at(-1));
  assert.equal(universe, 64);
  assert.ok(covered >= Math.ceil(universe * .9) && covered <= universe);
  assert.ok(scored <= covered);
  assert.equal(Object.keys(scores).length, scored);
  assert.ok(Object.values(scores).every(Number.isFinite));
  assert.deepEqual([...Object.keys(scores), ...Object.keys(unavailable)].sort(), [...tickers].sort());
  assert.equal(scores.NOK, undefined);
  assert.equal(scores.CRWV, undefined);
});
