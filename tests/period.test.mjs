// Run in-memory from the same data and model modules as the static app.
import test from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { fileURLToPath } from 'node:url';

const { outputFiles } = await build({
  stdin: {
    contents: [
      'export * from "./lib/market";',
      'export * from "./lib/period-analysis";',
      'export * from "./lib/period-horizons.mjs";',
      'export * from "./lib/period-levels.mjs";',
    ].join('\n'),
    resolveDir: fileURLToPath(new URL('../', import.meta.url)), loader: 'ts',
  },
  platform: 'node', format: 'esm', bundle: true, write: false,
});
const { evaluateTicker, currentIssue, watched, replay, tickers, planId, followPlan,
  analyzeSymbol, spyBars, barsAt, latestDate, covers } = await import(
    'data:text/javascript;base64,' + Buffer.from(outputFiles[0].contents).toString('base64')
  );

test('all three horizons share the exact same terminal quote and use normalized metric weights', () => {
  assert.equal(tickers.length, 66);
  assert.ok(covers('NOK') && covers('CRWV'));
  assert.ok(!covers('__proto__'));
  for (const t of tickers) {
    const a = evaluateTicker(t);
    assert.equal(a.close, barsAt(t, latestDate).at(-1).close);
    for (const k of ['short', 'medium', 'long']) {
      assert.equal(a[k].state, 'ready');
      assert.ok(a[k].score >= 0 && a[k].score <= 100);
      assert.equal(a[k].metrics.reduce((n, m) => n + m.weight, 0), 100);
    }
    assert.equal(a.long.metrics.length, 7);
  }
});

test('future annual reports and incomplete price histories do not count as evidence', () => {
  const bars = barsAt('NOK', latestDate);
  const future = analyzeSymbol({ ticker:'NOK', bars, spy:spyBars,
    financials:{year:'2025', filed:'2026-12-31', operatingMargin:.5, cashMargin:.5} });
  assert.equal(future.long.metrics.length, 4);
  const gap = analyzeSymbol({ ticker:'NOK', bars:bars.filter((_,i) => i !== bars.length-3), spy:spyBars });
  assert.equal(gap.short.state, 'insufficient');
  assert.equal(gap.medium.state, 'insufficient');
  assert.equal(gap.long.state, 'insufficient');
});

test('two-stage selection publishes no more than three per horizon, with ordered price levels and bounded eligibility', () => {
  const issue = currentIssue();
  assert.equal(issue.analyzed, tickers.length);
  assert.equal(issue.longReview, 15);
  for (const period of ['medium','long']) {
    const selected = issue.plans.filter(p => p.period === period);
    assert.equal(selected.length, 3);
    for (const [i,p] of selected.entries()) {
      assert.ok(p.score >= 55 && (!i || p.score <= selected[i-1].score));
      assert.ok(p.stop < p.buyLow && p.buyLow < p.buyHigh && p.buyHigh < p.tp1 && p.tp1 < p.tp2);
      assert.equal(p.waitDays, period === 'medium' ? 10 : 20);
      assert.equal(p.holdMonths, period === 'medium' ? 6 : 36);
      if (period === 'long') assert.ok(p.reportEnd < p.asOf);
      assert.equal(p.score, evaluateTicker(p.ticker, p.asOf)[period].score);
    }
  }
});

test('unknown, duplicated and wrong-date watch IDs cannot corrupt the published selections', () => {
  const issue = currentIssue(), snapshot = structuredClone(issue);
  for (const plan of issue.plans) {
    const id = planId(plan);
    const saved = watched(['unavailable',id,id,id.replace(plan.asOf,'2021-01-01')]);
    assert.equal(saved.tracked.length, 1);
    assert.equal(saved.tracked[0].progress.status, 'PENDING');
    assert.equal(saved.tracked[0].progress.waitLeft, plan.waitDays);
  }
  assert.deepEqual(watched([]).tracked, []);
  assert.deepEqual(issue,snapshot);
});

test('30-session examples use the older cut-off before applying later bars to immutable plans', () => {
  const days = spyBars.map(b => b.date).reverse();
  for (const period of ['medium','long']) {
    const examples = replay(period);
    assert.equal(examples.length, 3);
    for (const {plan,progress} of examples) {
      assert.equal(plan.asOf,days[30]);
      assert.equal(evaluateTicker(plan.ticker,plan.asOf)[period].score,plan.score);
      assert.equal(followPlan(plan,barsAt(plan.ticker,plan.asOf),days.slice(30)).status,'PENDING');
      assert.notEqual(progress.status,'UNAVAILABLE');
      assert.notEqual(progress.status,'PENDING');
      assert.ok(progress.asOf <= latestDate);
    }
  }
  assert.deepEqual(watched([]).tracked, []);
});
