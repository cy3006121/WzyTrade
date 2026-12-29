import test from 'node:test';
import assert from 'node:assert/strict';
import {etfs, fetchQuotes, groupQuotes} from '../scripts/quotes.mjs';
import listings from '../lib/listings.json' with {type:'json'};
import trends from '../lib/market-trends.json' with {type:'json'};

// Synthetic response fixtures for contract tests only. No network or market
// prices from these tests are used by the live worker or the website.
const session = '2025-02-03';
const at = session + 'T15:00:00.000Z';
const now = Date.parse(at) + 10000;
const stamp = Date.parse(at) / 1000;
const mock = (symbol, changes) => ({symbol, response:[{meta:{
  symbol, exchangeName:'NYQ', instrumentType:etfs.includes(symbol) ? 'ETF' : 'EQUITY',
  exchangeTimezoneName:'America/New_York', currency:'USD', range:'1d', dataGranularity:'5m',
  previousClose:100, regularMarketPrice:104, regularMarketTime:stamp,
  ...changes
}}]});
const success = result => Response.json({spark:{result}});

test('617 檔與 16 檔 ETF 每批至多 20 個，亂序和雙股別不會錯配', async () => {
  const symbols = [...etfs, ...listings.map(row => row.ticker)];
  const batches = [];
  const fetcher = async (url, options) => {
    assert.equal(url.origin, 'https://query1.finance.yahoo.com');
    assert.equal(url.searchParams.get('range'), '1d');
    assert.equal(url.searchParams.get('interval'), '5m');
    assert.equal(options.redirect, 'error');
    const tickers = url.searchParams.get('symbols').split(',');
    batches.push(tickers);
    return success(tickers.map(s => mock(s, {regularMarketPrice:s === 'BF-B' ? 101 : 104})).reverse());
  };
  const {quotes, missing} = await fetchQuotes([...symbols, 'BRK.B'], {fetcher, now, session});
  assert.deepEqual(missing, []);
  assert.equal(batches.length, 32);
  assert.ok(batches.every(batch => batch.length <= 20));
  assert.equal(batches.flat().length, 633);
  assert.equal(Object.keys(quotes).length, 633);
  assert.deepEqual(quotes['BRK.B'], {price:104, prev:100, at});
  assert.equal(quotes['BF.B'].price, 101);
  assert.ok(quotes.NOK && quotes.CRWV && quotes.SPY);
  const groups = groupQuotes(quotes);
  assert.deepEqual(Object.keys(groups), trends.series.slice(1).map(row => row.id));
  for (const {id,total} of trends.series.slice(1)) {
    assert.equal(groups[id].total, total);
    assert.equal(groups[id].count, total);
    assert.equal(groups[id].up, total);
  }
});

test('產業依有效股票等權，採最舊的真實時間，缺值不算平盤也不輸出原始行情', () => {
  const [a,b,c] = listings.filter(row => row.sector === '金融').map(row => row.ticker);
  const earlier = new Date(Date.parse(at) - 150000).toISOString();
  const groups = groupQuotes({
    [a]:{price:110,prev:100,at},
    [b]:{price:96,prev:100,at:earlier},
    [c]:{price:10,prev:10,at},
    SPY:{price:15,prev:10,at}
  });
  assert.deepEqual(groups.all, {total:617,count:3,up:1,down:1,flat:1,changePct:2,at:earlier});
  assert.deepEqual(groups.XLF, {...groups.all,total:90});
  assert.deepEqual(groups.XLK, {total:119,count:0,up:0,down:0,flat:0,changePct:null,at:null});
  assert.throws(() => groupQuotes({[a]:{price:110,prev:0,at}}), /Invalid quote/);
  assert.throws(() => groupQuotes({
    [a]:{price:110,prev:100,at}, [b]:{price:120,prev:110,at:'2025-01-31T20:00:00.000Z'}
  }), /Mixed trading days/);
});

test('逐檔拒絕過期、未來、昨收缺漏、重複、非美股與代號錯置，保留來源時間', async () => {
  const rows = [
    mock('NOK'), mock('CRWV', {regularMarketTime:stamp - 86400}),
    mock('O', {regularMarketTime:stamp + 11}), mock('A', {symbol:'B'}),
    mock('B', {regularMarketPrice:0}), mock('C', {currency:'CAD'}),
    mock('D', {previousClose:null}), mock('E', {regularMarketPrice:'104'}),
    mock('F', {exchangeName:'LSE'}), mock('G', {regularMarketTime:null}),
    mock('SPY', {instrumentType:'EQUITY'}), mock('H'), mock('H')
  ];
  const requested = ['NOK','CRWV','O','A','B','C','D','E','F','G','SPY','H','I'];
  const {quotes, missing} = await fetchQuotes(requested, {
    session, now, fetcher:async () => success([...rows, mock('OTHER')])
  });
  assert.deepEqual(quotes, {NOK:{price:104, prev:100, at}});
  assert.deepEqual(missing, requested.slice(1));
});

test('遇限流時保留已驗證行情並停止後續批次', async () => {
  let calls = 0;
  const symbols = listings.slice(0, 55).map(row => row.ticker);
  const {quotes, missing, throttled} = await fetchQuotes(symbols, {
    now, session, fetcher:async () => ++calls === 1 ? success([mock('A')]) : new Response(null, {status:429})
  });
  assert.equal(calls, 2);
  assert.equal(throttled, true);
  assert.deepEqual(Object.keys(quotes), ['A']);
  assert.equal(missing.length, 54);
});

test('拒絕非法代號，授權失敗、逾時及異常回應不會產生報價', async () => {
  let calls = 0;
  await assert.rejects(fetchQuotes(['???'], {fetcher:async () => calls++}), /ticker/);
  await assert.rejects(fetchQuotes(['NOK'], {session:'invalid', fetcher:async () => calls++}), /day/);
  await assert.rejects(fetchQuotes(['NOK'], {signal:AbortSignal.abort(), fetcher:async () => calls++}), /abort/i);
  assert.equal(calls, 0);
  for (const fetcher of [
    async () => new Response(null, {status:403}), async () => new Response('<html>'),
    async () => { throw Error('timeout'); }, async () => Response.json({spark:{error:{code:'no access'}}})
  ]) {
    const result = await fetchQuotes(['NOK'], {now, session, fetcher});
    assert.deepEqual(result.missing, ['NOK']);
    assert.deepEqual(result.quotes, {});
  }
});
