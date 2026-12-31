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

const tape={asOf:'2026-12-29',updatedAt:'2026-12-29T20:34:02.814Z'};
const t=Date.parse(tape.updatedAt);
const heartbeat=(offset,status='ok',asOf=tape.asOf)=>{
  const updatedAt=new Date(t+offset).toISOString();
  return {schema:1,updatedAt,market:{asOf,checkedAt:updatedAt,status,attempts:11,reason:'CHECK'}};
};
const live={...api,parseHealth:v=>api.parseHealth(v,t+9*60000)};
test('兩條自然輪詢抵達順序不同，舊狀態不能替本次行情背書或否決',async()=>{
  for(const previous of ['ok','degraded']){
    let now=t+2000,n=0;
    const older=heartbeat(-299000,previous),matched=heartbeat(1135);
    const result=await acceptance.matchingHealth(live,tape,async()=>older,async remaining=>{
      assert.ok(remaining>0&&remaining<=85000);
      now+=30000;
      return ++n===1?older:matched;
    },t+150000,()=>now);
    assert.equal(result,matched);
    assert.equal(n,2);
    assert.throws(()=>acceptance.validateHealth(live,older,at('smoke','2026-12-29T20:35'),tape,true));
  }
});
test('同批健康異常、日期錯誤或已超前一批不能反覆重試到成功',async()=>{
  for(const body of [heartbeat(900,'failed'),heartbeat(900,'degraded'),heartbeat(120000),
                     heartbeat(-900000),heartbeat(-260000,'ok','2026-12-28'),{}]){
    let polls=0;
    await assert.rejects(()=>acceptance.matchingHealth(live,tape,async()=>body,async()=>{polls++;return heartbeat(1500)}));
    assert.equal(polls,0);
  }
  await assert.rejects(()=>acceptance.matchingHealth(live,tape,async()=>heartbeat(-299000),
    async()=>heartbeat(-300000)),/倒退/);
  await assert.rejects(()=>acceptance.matchingHealth(live,tape,async()=>heartbeat(-299000),
    async()=>heartbeat(1000,'failed')),/失敗/);
});
test('等待同批健康檔不能逾越驗收時間或無期限等待，也不能觸發人為刷新',async()=>{
  const older=heartbeat(-299000);
  for(const limit of [8000,300000]){
    let now=t;
    await assert.rejects(()=>acceptance.matchingHealth(live,tape,async()=>older,async remaining=>{
      assert.equal(remaining,Math.min(limit,85000));
      now+=remaining;
      return heartbeat(900);
    },t+limit,()=>now),/逾時/);
  }
  for(const delta of [0,1000,119999]){
    const v=heartbeat(delta);
    assert.equal(await acceptance.matchingHealth(live,tape,async()=>v,assert.fail),v);
  }
});

test('僅交接日舊檔相容性檢查可缺少首輪盤後狀態，仍拒絕失敗、版本錯誤及降級',()=>{
  const updatedAt='2026-12-29T19:54:04.135Z';
  const market={asOf:'2026-12-29',checkedAt:updatedAt,status:'ok',attempts:3,reason:'OK'};
  const raw={schema:1,updatedAt,market};
  const w=at('smoke','2026-12-29T20:00');
  const apiAt={...api,parseHealth:v=>api.parseHealth(v,Date.parse(updatedAt))};
  const check=(r,window=w,legacy=true)=>acceptance.validateHealth(apiAt,r,window,{updatedAt},legacy);
  assert.doesNotThrow(()=>check(raw));
  assert.throws(()=>check(raw,w,false),/推論/);
  for(const mode of ['watch','close'])assert.throws(()=>check(raw,{...w,mode}),/推論/);
  assert.throws(()=>check(raw,{...w,settled:market.asOf}),/推論/);
  assert.throws(()=>check({...raw,market:{...market,status:'degraded'}}),/行情/);
  assert.throws(()=>check({...raw,close:{...market,status:'failed'}}),/推論/);
});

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
  assert.equal(at('close','2027-03-16T04:17').settled,'2027-03-15');
  assert.equal(at('close','2027-11-09T04:17').settled,'2027-11-08');
  assert.throws(()=>at('watch','2027-11-26T18:01'),/盤中/);
  assert.throws(()=>at('close','2027-11-26T18:44'),/收盤/);
});
test('真實前瞻報告分開未到期、零值與負相關',()=>{
  const empty={n:0,sessions:0,mae:null,baselineMae:null,hitRate:null,ic:null,drift:'pending',late:0,missing:0,unavailable:1};
  const text=acceptance.forwardSummary({asOf:'2026-12-30',periods:{
    short:{...empty,n:617,sessions:1,mae:0,baselineMae:1.1,hitRate:40.2,ic:-.05},
    medium:empty,long:empty}});
  assert.match(text,/15 日\|617\|1\|0.0000\|1.1000\|40.2000%\|-0.0500/);
  assert.match(text,/252 日\|0\|0\|待到期/);
  assert.match(text,/待觀察\|0\|0\/1/);
  assert.doesNotMatch(text,/NaN|undefined/);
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

const watchWindow=at('watch','2026-12-30T15:00');
const watch=(raw,time,previous,legacy=false)=>acceptance.watchMarket(api,raw,watchWindow,
  Date.parse('2026-12-30T'+time+'Z'),previous,legacy);
function withOldest(doc,time) {
  const sector=Object.keys(doc.groups).find(k=>k!=='all');
  doc.groups.all.at=doc.groups[sector].at='2026-12-30T'+time+'.000Z';
  return doc;
}
test('23:04 regression: an unchanged minute poll is not a new stale publication',()=>{
  const a=withOldest(fixture('15:01'),'14:48:03');
  delete a.quality;
  const first=watch(a,'15:01:04',undefined,true);
  assert.equal(first.eligible,true);
  const poll=watch(a,'15:04:01',first,true);
  assert.equal(poll.duplicate,true);
  assert.equal(poll.tradeWarning,true);
  assert.equal(poll.streak,0);
  const second=watch(fixture('15:06',102),'15:06:05',poll);
  assert.equal(second.streak,1);
  assert.equal(watch(fixture('15:11',103),'15:11:05',second).streak,2);
  assert.throws(()=>watch(a,'15:16:01',poll,true),/發布過期/);
  assert.throws(()=>watch(a,'15:01:04'),/品質/);
});
test('a genuinely stale new batch breaks the streak and cannot be turned fresh by polling',()=>{
  const first=watch(fixture('15:01'),'15:01:04');
  const b=withOldest(fixture('15:06',102),'14:50:00');
  const bad=watch(b,'15:06:05',first);
  assert.equal(bad.eligible,false);
  const poll=watch(b,'15:07:00',bad);
  assert.equal(poll.eligible,false);
  const third=watch(fixture('15:11',103),'15:11:05',poll);
  assert.equal(third.streak,0);
  assert.equal(watch(fixture('15:16',104),'15:16:00',third).streak,1);
  assert.throws(()=>watch(fixture('15:16',104,616),'15:16:00',third),/617/);
  assert.throws(()=>watch(fixture('15:11',103),'15:21:00',third),/時段/);
  const conflict=fixture('15:11',103);
  conflict.quality.unchangedCycles=1;
  assert.throws(()=>watch(conflict,'15:12:00',third),/矛盾/);
});

test('盤中畫面與雲端使用相同的間隔下限，延遲中位數不算合格',()=>{
  const a=watch(fixture('15:01'),'15:01:04');
  const rapid=watch(fixture('15:03',102),'15:03:04',a);
  assert.equal(rapid.streak,0);
  assert.equal(rapid.observed.length,1);
  assert.equal(watch(fixture('15:04',103),'15:04:04',a).streak,1);
  assert.equal(watch(fixture('15:09',104),'15:09:04',a).streak,1);
  const b=withOldest(fixture('15:06',102),'15:00:59');
  Object.assign(b.quality,{p50Sec:301,p95Sec:301,fresh:0,delayed:617,delayedSymbols:symbols});
  const late=watch(b,'15:06:04',a);
  assert.equal(late.eligible,false);
  assert.equal(late.observed.length,0);
  const c=watch(fixture('15:11',103),'15:11:04',late);
  assert.equal(c.streak,0);
  const duplicate=watch(c.tape,'15:12:01',c);
  assert.equal(duplicate.observed.length,1);
});

test('三輪畫面需對到相鄰的雲端紀錄，舊的成功區間、缺輪、改值與狀態不符都不能通過',async()=>{
  const {observation,evidence}=await import('../backend/live/monitor.mjs');
  let now=Date.parse('2026-12-30T15:12:00Z'),polls=0;
  const market=watchWindow.market,session=api.sessionTimes(market);
  const health=tape=>({market:{asOf:market,checkedAt:new Date(Date.parse(tape.updatedAt)+1000).toISOString(),status:'ok'}});
  const point=t=>observation(t,health(t));
  const old=['14:46','14:51','14:56'].map((s,i)=>point(fixture(s,98+i)));
  const a=watch(fixture('15:01',101),'15:01:04');
  const b=watch(fixture('15:06',102),'15:06:04',a);
  const c=watch(fixture('15:11',103),'15:11:04',b);
  const mark=health(c.tape),rows=c.observed.map(point);
  const report=samples=>{
    const doc={schema:1,asOf:market,samples:[...old,...samples]};
    return {...doc,summary:evidence(doc,session,now)};
  };
  const check=(load,observed=c.observed,health=mark,deadline=watchWindow.deadline)=>
    acceptance.verifyObserved(api,observed,health,deadline,load,()=>now,async ms=>{now+=ms});
  assert.deepEqual(await check(async n=>{
    polls++;
    return n===0?null:n===1?report(rows.slice(0,-1)):report(rows);
  }),rows.map(r=>r.at));
  assert.equal(polls,3);
  for(const invalid of [
    [rows[0],rows[2]],
    [rows[0],point(fixture('15:04',106)),rows[1],rows[2]],
    [rows[0],{...rows[1],state:'CHECK_FAILED',sectors:[]},rows[2]],
    [rows[0],point(fixture('15:06',105)),rows[2]],
  ]){
    let reads=0;
    await assert.rejects(()=>check(async()=>{reads++;return report(invalid)}),/不符/);
    assert.equal(reads,1);
  }
  const fast=fixture('15:03',102);
  await assert.rejects(()=>check(async()=>report([rows[0],point(fast),rows[2]]),[a.tape,fast,c.tape]),/間隔/);
  await assert.rejects(()=>check(async()=>({...report(rows),summary:{}})),/統計不符/);
  await assert.rejects(()=>check(async()=>report(rows),c.observed,health(b.tape)),/不符/);
  await assert.rejects(()=>check(async()=>null,c.observed,mark,now+500),/逾時/);
  await assert.rejects(()=>check(async()=>report(rows.slice(0,2))),/未發布/);
});
