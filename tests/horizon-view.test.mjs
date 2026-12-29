import test from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {pathToFileURL} from 'node:url';
import {createElement} from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {build} from 'esbuild';

const require = createRequire(import.meta.url);
const {outputFiles} = await build({
  stdin: {
    contents: `
      export {HorizonView} from './components/horizon-view';
      export {horizons} from './lib/horizon-data';
      export {listings} from './components/listings';
      export {tvFrame} from './lib/public-feed';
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
const {HorizonView,horizons,listings,tvFrame} =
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

test('An unavailable date never falls back to another forecast, price, risk or direction',()=>{
  for (const [period,model] of Object.entries(horizons)) {
    const missing = listings.find(({ticker}) => !model.rows[ticker]?.some(r => r.asOf === model.asOf));
    const html = missing ? view(missing.ticker,period) : view('NOK',period,'2020-01-02');
    assert.ok(html.includes('缺少可用的模型結果'));
    assert.doesNotMatch(html,/同日預測排名|年化波動率|歷史收盤|模型截距|原版 AS15/);
  }
});

test('Only the chart and market overview can load an external widget',()=>{
  for (const name of ['advanced-chart','market-overview']) {
    assert.ok(tvFrame(name,{},'https://example.com').includes('/'+name+'/'));
  }
  assert.throws(()=>tvFrame('technical-analysis',{},'https://example.com'),/Unsupported/);
});
