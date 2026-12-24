import test from 'node:test';
import assert from 'node:assert/strict';
import {runScreen} from './screen.ts';
const dates = Array.from({length:160}, (_,i) => new Date(Date.UTC(2025,0,1+i)))
  .filter(d => d.getUTCDay() !== 0 && d.getUTCDay() !== 6)
  .map(d => d.toISOString().slice(0,10)).slice(0,105);
const header = 'date,ticker,open,high,low,close,volume';
const series = (t, c=100, range=2, v=1e6) => dates.map(d => [d,t,c,c+range/2,c-range/2,c,v].join(','));
const check = (lines, tickers=['NOK']) => runScreen([header,...lines].join('\n'),tickers,dates);

test('Quoted BOM CSV, reordered columns and newest-first input match the model’s 100-session Wilder ATR',()=>{
  const data = dates.map((d,i) => [d,' nok ',100,101,99,100,1e6]);
  data[0] = [dates[0],'NOK',100,180,20,100,1e6]; // outside the last 100
  data[104] = [dates[104],'NOK',110,111,109,110,1e6]; // gap, true range = 11
  const csv = '\ufeff' + [header.toUpperCase().split(','),...data.reverse()].map(row =>
    [1,0,6,2,3,4,5].map(j=>'"'+row[j]+'"').join(',')).join('\r\n');
  const {day,rows,incomplete,ignored} = runScreen(csv,['NOK'],dates);
  assert.deepEqual([day,rows.length,incomplete,ignored],[dates[104],1,0,0]);
  const r = rows[0];
  assert.deepEqual([r.ticker,r.close,r.reason,r.amount],['NOK',110,'',100500000]);
  assert.ok(Math.abs(r.momentum-10)<1e-10);
  assert.ok(Math.abs(r.atrPct-(13*2+11)/14/110*100)<1e-10);
});

test('Same as-of date for every symbol, no filling gaps or borrowing a future outside ticker',()=>{
  const out = check([...series('NOK').slice(0,-1),...series('CRWV').slice(0,-2),
    ...series('WMT').filter((_,i)=>i!==42 && i!==104),...series('XYZ')],['NOK','CRWV','WMT','AMD']);
  assert.deepEqual([out.day,out.rows.map(r=>r.ticker),out.incomplete,out.ignored],[dates[103],['NOK'],2,1]);
  assert.deepEqual(check(series('XYZ')),{day:'',rows:[],incomplete:0,ignored:1});
  assert.equal(check(series('NOK').slice(0,99)).incomplete,1);
  assert.equal(check(series('NOK').slice(0,100)).rows.length,1);
});

test('Price, liquidity, and ATR thresholds include exact boundary values',()=>{
  const sample = [['A',5,.5,5e6],['B',100,.5,25e4],['C',4.99,.1,1e7],['D',100,2,249999],['E',100,.4],['F',100,11]];
  const {rows} = check(sample.flatMap(args=>series(...args)),sample.map(a=>a[0]));
  assert.deepEqual(rows.filter(r=>!r.reason).map(r=>r.ticker),['A','B']);
  const reasons = Object.fromEntries(rows.map(r=>[r.ticker,r.reason]));
  assert.match(reasons.C,/股價/);
  assert.match(reasons.D,/成交額/);
  assert.match(reasons.E,/波動低/);
  assert.match(reasons.F,/波動高/);
});

test('Malformed, repeated, non-trading, or oversized inputs fail before screening',()=>{
  const r = series('NOK')[0];
  assert.throws(()=>check([r,r.replace('NOK','nok')]),/重複/);
  assert.throws(()=>check([r.replace(dates[0],'2025-01-04')]),/交易日曆/);
  assert.throws(()=>check([r.replace(dates[0],'2025-02-30')]),/日期/);
  assert.throws(()=>check([r.replace('101','99')]),/高低/);
  for(const v of ['0','-10','Infinity','1e500','0x23','12abc','']) {
    assert.throws(()=>check([r.replace(/\d+$/,v)]),/正數/);
  }
  assert.throws(()=>check([r+',3']),/格式/);
  assert.throws(()=>runScreen(header.replace('high','low')+'\n'+r,['NOK'],dates),/首行/);
  assert.throws(()=>check([]),/沒有日線/);
  assert.throws(()=>check([r,...Array(150000).fill('x')]),/150,000/);
  assert.throws(()=>runScreen('量'.repeat(4200000),[],dates),/12 MB/);
});

test('The 617-symbol watchlist and its full 100-session CSV do not require trained model weights',async()=>{
  const {readFileSync}=await import('node:fs');
  const {dates,symbols}=JSON.parse(readFileSync(new URL('./universe.json',import.meta.url)));
  assert.equal(new Set(symbols).size,617);
  assert.ok(symbols.includes('NOK')&&symbols.includes('CRWV'));
  const csv=[header,...symbols.flatMap(t=>dates.slice(-100).map(d=>[d,t,80,81,79,80,1000000].join(',')))].join('\n');
  const result=runScreen(csv,symbols,dates);
  assert.equal(result.rows.length,617);
  assert.ok(result.rows.every(r=>!r.reason&&r.momentum===0));
});
