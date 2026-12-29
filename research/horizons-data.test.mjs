import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {chartURL, normalizeDaily, verifySeries} from './horizons/download.mjs';

// Small parser fixtures only. Nothing here writes the research dataset.
function fixture(symbol = 'NOK', dates = ['2020-01-02', '2020-01-03', '2020-01-06']) {
  const quote = Object.fromEntries(Object.entries({
    open: 10, high: 12, low: 9, close: 11, volume: 9000,
  }).map(([field, x]) => [field, dates.map(() => x)]));
  const result = {
    meta: {symbol, currency:'USD', instrumentType:symbol === 'SPY' ? 'ETF' : 'EQUITY',
      exchangeName: symbol === 'SPY' ? 'PCX' : symbol === 'CRWV' ? 'NMS' : 'NYQ',
      exchangeTimezoneName:'America/New_York', dataGranularity:'1d'},
    timestamp: dates.map(day => Date.parse(day + 'T14:30:00Z') / 1000),
    indicators: {quote:[quote], adjclose:[{adjclose:dates.map(() => 8)}]},
  };
  return {chart:{result:[result], error:null}};
}

test('Daily URL uses the fixed calendar, exact share classes and no extended hours', () => {
  const u = chartURL('BRK.B');
  assert.equal(u.pathname, '/v8/finance/chart/BRK-B');
  assert.equal(u.origin, 'https://query1.finance.yahoo.com');
  assert.equal(u.searchParams.get('includePrePost'), 'false');
  assert.equal(+u.searchParams.get('period1') * 1000, Date.parse('2020-01-02'));
  assert.equal(+u.searchParams.get('period2') * 1000, Date.parse('2026-12-19'));
  assert.throws(() => chartURL('../NOK'));
  assert.throws(() => chartURL('!not-listed'));
});

test('US stock import rejects wrong symbol, currency, exchange time, granularity or instrument', () => {
  for (const bad of [{symbol:'AAPL'}, {currency:'EUR'}, {exchangeTimezoneName:'UTC'}, {exchangeName:'NMS'},
                     {instrumentType:'ETF'}, {dataGranularity:'5m'}]) {
    const x = fixture();
    Object.assign(x.chart.result[0].meta, bad);
    assert.throws(() => normalizeDaily('NOK', x), /identity/);
  }
  assert.equal(normalizeDaily('SPY', fixture('SPY')).bars.length, 3);
  assert.equal(normalizeDaily('BF.B', fixture('BF-B')).bars[0].close, 11);
});

test('Missing, malformed or duplicate daily observations cannot be spliced together', () => {
  assert.throws(() => normalizeDaily('NOK', {}), /Missing/);
  const x = fixture();
  x.chart.result[0].indicators.quote[0].close.pop();
  assert.throws(() => normalizeDaily('NOK', x), /shape/);
  const dup = fixture('NOK', ['2020-01-02','2020-01-02']);
  assert.throws(() => normalizeDaily('NOK', dup), /Duplicate/);
  for (const [field, value] of [['close',null], ['open',NaN], ['low',10.1], ['high',10.5],
                                ['volume',0], ['volume',1.5], ['volume',Infinity]]) {
    const sample = fixture();
    sample.chart.result[0].indicators.quote[0][field][1] = value;
    const {bars, audit} = normalizeDaily('NOK', sample);
    assert.deepEqual(bars.map(bar => bar.date), ['2020-01-02','2020-01-06']);
    assert.equal(audit.gaps[0], '2020-01-03');
    assert.deepEqual(audit.skipped, [['2020-01-03', 'invalid OHLCV']]);
  }
});

test('Keep quote closes, sort sessions and drop pre-listing, weekend and future data', () => {
  const x = fixture('CRWV', ['2026-12-18','2026-12-21','2025-03-29','2025-03-27','2025-03-28']);
  const {bars, audit} = normalizeDaily('CRWV', x);
  assert.deepEqual(bars, ['2025-03-28','2026-12-18'].map(date =>
    ({date, open:10, high:12, low:9, close:11, volume:9000})));
  assert.equal(audit.first, '2025-03-28');
  assert.equal(audit.last, '2026-12-18');
  assert.equal(audit.skipped.length, 3);
  assert.equal(audit.gaps[0], '2025-03-31');
});

test('Frozen-file verification checks contents, source, dates, missing sessions and OHLCV', () => {
  const {bars,audit} = normalizeDaily('NOK',fixture());
  const data = JSON.stringify(bars);
  const digest = raw => createHash('sha256').update(raw).digest('hex');
  const entry = {...audit, url:chartURL('NOK').href, sha256:digest(data)};
  assert.deepEqual(verifySeries('NOK', data, entry), bars);
  assert.throws(() => verifySeries('NOK', data + ' ', entry), /checksum/);
  assert.throws(() => verifySeries('NOK', data, {...entry, url:chartURL('TSM').href}), /source/);
  assert.throws(() => verifySeries('NOK', data, {...entry, gaps:[]}), /gap/);
  for (const bad of [{close:120}, {date:bars[0].date}, {date:'2020-01-04'}]) {
    const raw = JSON.stringify([bars[0], {...bars[1], ...bad}, bars[2]]);
    assert.throws(() => verifySeries('NOK', raw, {...entry, sha256:digest(raw)}), /Invalid bar/);
  }
});
