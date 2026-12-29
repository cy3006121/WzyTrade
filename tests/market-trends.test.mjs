import test from 'node:test';
import assert from 'node:assert/strict';
import {indexSeries} from '../scripts/market-trends.mjs';
import trends from '../lib/market-trends.json' with {type:'json'};
import listings from '../lib/listings.json' with {type:'json'};
import universe from '../research/universe.json' with {type:'json'};

test('Equal-weight returns compound daily and a gap excludes that member from the full chart', () => {
  const dates = universe.dates.slice(-3);
  const bars = prices => prices.map((close,i) => ({date:dates[i],close}));
  // Fixture only. The same two constituents average +50% then -25%.
  const a = bars([10,20,10]), b = bars([100,100,100]);
  const gap = [a[0],a[2]];
  const duplicate = [a[0],a[0],a[2]];
  const result = indexSeries('test','test',dates,[a,b,gap,duplicate]);
  assert.equal(result.total,4);
  assert.equal(result.count,2);
  assert.deepEqual(result.values,[100,150,112.5]);
  assert.throws(() => indexSeries('test','test',dates,[gap,duplicate]), /No complete/);
});

test('Published trends contain only dated relative indices and coverage for the exact listing universe', () => {
  assert.deepEqual(Object.keys(trends),['dates','series']);
  assert.deepEqual(trends.dates,universe.dates.slice(-64));
  const [spy,all,...sectors] = trends.series;
  assert.deepEqual(trends.series.map(s => s.id),
    ['SPY','all','XLK','XLC','XLY','XLP','XLE','XLF','XLV','XLI','XLB','XLRE','XLU']);
  assert.equal(spy.total,1);
  assert.equal(all.total,listings.length);
  assert.equal(sectors.reduce((sum,s) => sum+s.count,0),all.count);
  assert.deepEqual(new Set(sectors.map(s => s.name)),new Set(listings.map(s => s.sector)));
  for (const s of sectors) assert.equal(s.total,listings.filter(l => l.sector === s.name).length);
  for (const s of trends.series) {
    assert.deepEqual(Object.keys(s),['id','name','count','total','values']);
    assert.ok(Number.isInteger(s.count) && s.count > 0 && s.count <= s.total);
    assert.equal(s.values.length,trends.dates.length);
    assert.equal(s.values[0],100);
    assert.ok(s.values.every(v => Number.isFinite(v) && v > 0));
  }
  // Reconstruct the full pool's daily returns from the rounded sector indices.
  for (let i=1; i<trends.dates.length; i++) {
    const gross = sectors.reduce((sum,s) => sum+s.count*s.values[i]/s.values[i-1],0)/all.count;
    assert.ok(Math.abs(gross-all.values[i]/all.values[i-1]) < 5e-8);
  }
});
