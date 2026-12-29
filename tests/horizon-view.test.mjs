import test from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {pathToFileURL} from 'node:url';
import {createElement} from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {build} from 'esbuild';
import shadow from '../lib/legacy-analysis.json' with {type:'json'};

const require = createRequire(import.meta.url);
const {outputFiles} = await build({
  stdin: {
    contents: `
      export {HorizonView} from './components/horizon-view';
      export {horizons} from './lib/horizon-data';
      export {listings} from './components/listings';
      export {tvChart,tvFrame} from './lib/public-feed';
    `,
    resolveDir: process.cwd(),
  },
  bundle:true, write:false, format:'esm', platform:'browser',
  loader:{'.css':'empty'}, jsx:'automatic',
  // Keep the component and the Node renderer on the same React hook dispatcher.
  plugins:[{name:'react',setup(builder) {
    builder.onResolve({filter:/^react($|\/)/}, ({path}) => ({
      path:pathToFileURL(require.resolve(path)).href,external:true,
    }));
  }}],
});
const {HorizonView,horizons,listings,tvChart,tvFrame} =
  await import('data:text/javascript;base64,' + Buffer.from(outputFiles[0].contents).toString('base64'));

function view(ticker, period, date='') {
  const stock = listings.find(s => s.ticker===ticker);
  return renderToStaticMarkup(createElement(HorizonView, {stock, period, date}));
}

test('Each period shows the selected ticker, its own dated forecast, attribution and ex-post error report',()=>{
  for (const [period,model] of Object.entries(horizons)) {
    for (const ticker of ['NOK','CRWV']) {
      const records = model.rows[ticker];
      assert.ok(records.length > 1);
      for (const row of records) {
        const html = view(ticker, period, row.asOf);
        assert.ok(html.includes(row.asOf));
        assert.ok(html.includes(row.trainedThrough));
        assert.ok(html.includes(model.days+' 日預測超額報酬'));
        assert.ok(html.includes(row.volatility.toFixed(2)+'%'));
        assert.ok(html.includes(row.drawdown.toFixed(2)+'%'));
        assert.ok(html.includes(row.prediction > 0 ? '預期領先' : row.prediction < 0 ? '預期落後' : '預期與 SPY 持平'));
        assert.equal((html.match(/class="hv-factor"/g) || []).length,row.contributions.length);
        for (const [feature] of row.contributions) assert.ok(html.includes(feature));
        assert.equal(html.includes('回到最新快照'), row.asOf !== model.asOf);
        assert.ok(html.includes('事後統計'));
        assert.ok(html.includes('2025 年保留比較'));
        for (const result of [model.validation,model.holdout]) if (result) {
          assert.ok(html.includes('已結算訊號日 '+result.from+' 至 '+result.to));
          assert.ok(html.includes('未到期 '+result.pending.toLocaleString('zh-TW')+' 筆'));
          if (result.meanDailyIC !== null)
            assert.ok(html.includes('平均單日排名相關係數 '+result.meanDailyIC.toFixed(4)));
          assert.ok(html.includes(result.settledThrough));
          assert.ok(html.includes(result.mae.toFixed(3)));
          assert.ok(html.includes(result.baselineMae.toFixed(3)));
        }
        for (const fee of ['0.10%','0.20%']) assert.ok(html.includes(fee));
        for (const report of Object.values(model.backtest['10'])) {
          if (report.status === 'complete') assert.ok(html.includes(report.maxDrawdownPct.toFixed(2)+'%'));
          else assert.ok(html.includes('回測中止'));
        }
      }
    }
  }
});

test('AS15 shadow scores only accompany the matching short forecast, independently of original scores',()=>{
  for (const ticker of ['NVDA','DIS']) {
    const html = view(ticker,'short',shadow.asOf);
    const score = shadow.scores[ticker];
    const displayed = (score>0 ? '+' : '−') + Math.abs(score).toFixed(2);
    assert.ok(html.includes('原版 AS15 · 25 項特徵'));
    assert.ok(html.includes(shadow.version+' · 41 項特徵 <b>'+displayed+'</b></p>'));
    const older = view(ticker,'short',horizons.short.rows[ticker][1].asOf);
    assert.ok(older.includes('原版 AS15'));
    assert.ok(!older.includes(shadow.version));
    for (const period of ['medium','long']) assert.ok(!view(ticker,period).includes('AS15'));
  }
  for (const ticker of ['NOK','CRWV','VYLR']) assert.ok(!view(ticker,'short').includes('AS15'));
});

test('An unavailable date never falls back to another forecast, price, risk or direction',()=>{
  for (const [period,model] of Object.entries(horizons)) {
    const missing = listings.find(({ticker}) => !model.rows[ticker]?.some(r => r.asOf === model.asOf));
    const html = missing ? view(missing.ticker,period) : view('NOK',period,'2020-01-02');
    assert.ok(html.includes('缺少可用的模型結果'));
    assert.doesNotMatch(html,/同日預測排名|年化波動率|歷史收盤|模型截距|原版 AS15/);
  }
});

test('Only the chart and market overview can load an external widget',()=>{
  const external = new URL(tvChart('NYSE:BRK.B'));
  assert.equal(external.origin,'https://tw.tradingview.com');
  assert.equal(external.pathname,'/chart/');
  assert.equal(external.searchParams.get('symbol'),'NYSE:BRK.B');
  for (const name of ['advanced-chart','market-overview']) {
    assert.ok(tvFrame(name,{},'https://example.com').includes('/'+name+'/'));
  }
  assert.throws(()=>tvFrame('technical-analysis',{},'https://example.com'),/Unsupported/);
});
