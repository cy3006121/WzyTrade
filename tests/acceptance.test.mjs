import test from 'node:test';
import assert from 'node:assert/strict';
import acceptance from '../scripts/acceptance.cjs';
import {groupQuotes,quoteQuality} from '../scripts/quotes.mjs';
import scope from '../lib/watch-scope.json' with {type:'json'};

// Local contract tests only. No network, production publishing or browser.
const api=await acceptance.contracts();
const {symbols}=scope;
const {windowFor,validateMarket,progress}=acceptance;
const at=(mode,date)=>windowFor(api,mode,Date.parse(date+'Z'));

test('Pages acceptance protects the existing run and skips exchange holidays',()=>{
  assert.ok(at('watch','2026-12-29T15:07').skip);
  assert.ok(at('close','2026-12-29T23:37').skip);
  assert.ok(at('close','2026-12-30T01:07').skip);
  assert.equal(at('smoke','2026-12-29T12:07').settled,'2026-12-28');
  assert.ok(at('watch','2027-01-01T15:07').skip);
  assert.ok(at('close','2027-11-25T23:37').skip);
  assert.throws(()=>at('close','2032-01-02T23:37'),/XNYS/);
});

test('Pages acceptance separates trading and settled dates across DST, early close and runner delays',()=>{
  const watch=at('watch','2027-11-26T15:07');
  assert.equal(watch.market,'2027-11-26');
  assert.equal(watch.settled,'2027-11-24');
  assert.equal(at('watch','2027-07-06T15:07').settled,'2027-07-02');
  assert.equal(at('close','2027-11-26T18:46').settled,'2027-11-26');
  assert.equal(at('close','2027-11-27T05:30').settled,'2027-11-26');
  assert.throws(()=>at('watch','2027-11-26T18:01'),/盤中/);
  assert.throws(()=>at('close','2027-11-26T18:44'),/收盤/);
});

const session={session_date:'2026-12-30',opens_at:'2026-12-30T14:30:00Z',closes_at:'2026-12-30T21:00:00Z'};
const fixture=(time,price=101,count=617)=>{
  const updatedAt='2026-12-30T'+time+':00.000Z';
  const quotes=Object.fromEntries(symbols.slice(0,count).map(t=>[t,{price,prev:100,at:updatedAt}]));
  const groups=groupQuotes(quotes);
  const quality=quoteQuality(symbols,quotes,groups,null,session,Date.parse(updatedAt));
  return {source:'Yahoo Finance',asOf:session.session_date,updatedAt,openAt:session.opens_at,closeAt:session.closes_at,
    groups,quality};
};

test('Pages acceptance rejects missing stocks, corrupted sector sums, stale timestamps and incomplete health data',()=>{
  const check=doc=>validateMarket(api,doc,at('watch','2026-12-30T15:07'),Date.parse('2026-12-30T15:07:00Z'));
  assert.equal(check(fixture('15:04')).groups.all.count,617);
  assert.throws(()=>check(fixture('15:04',101,616)),/617/);
  const bad=fixture('15:04');
  bad.groups.XLK.changePct+=1;
  assert.throws(()=>check(bad),/sector/);
  assert.throws(()=>check(fixture('14:44')),/過期/);
  assert.throws(()=>check({...fixture('15:04'),quality:undefined}),/品質/);
});

test('Pages acceptance requires two consecutive publication changes even if the page is polled every minute',()=>{
  const a=fixture('15:04'),b=fixture('15:09',102),c=fixture('15:14',103);
  assert.equal(progress(undefined,a,0).streak,0);
  assert.equal(progress(a,b,0).streak,1);
  assert.equal(progress(b,b,1).streak,1);
  assert.deepEqual(progress(b,c,1),{streak:2,changed:11});
  assert.equal(progress(b,fixture('15:14',102),1).streak,0);
  assert.equal(progress(a,c,1).streak,0);
  assert.throws(()=>progress(c,b,1),/倒退/);
  assert.throws(()=>progress(b,fixture('15:09',103),1),/矛盾/);
});

test('A final release cannot be replaced by a fresh pre-close poll, or rejected for being static after hours',()=>{
  const now=Date.parse('2026-12-30T23:37Z');
  const window=windowFor(api,'close',now);
  const final=fixture('21:00');
  final.updatedAt='2026-12-30T21:19:00.000Z';
  final.quality.unchangedCycles=3;
  assert.equal(validateMarket(api,final,window,now).groups.all.count,617);
  assert.throws(()=>validateMarket(api,fixture('20:59'),window,now),/收盤行情/);
  assert.throws(()=>validateMarket(api,fixture('20:40'),window,now),/過期/);
});
