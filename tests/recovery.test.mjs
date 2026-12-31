import assert from 'node:assert/strict';
import test from 'node:test';
import acceptance from '../scripts/acceptance.cjs';
import {corroboratedCandle,repairWindow} from '../backend/live/repair.mjs';
import {evidence} from '../backend/live/monitor.mjs';

const api=await acceptance.contracts();
test('12/30 late cron executions resolve by exchange clock, independently of runner timezone',()=>{
  const run=(mode,stamp)=>acceptance.scheduledWindow(api,mode,Date.parse(stamp+'Z'));
  assert.ok(run('close','2026-12-30T11:52').skip); // preserved cutover
  assert.equal(run('close','2026-12-31T11:52').settled,'2026-12-30');
  assert.equal(run('watch','2026-12-30T21:15').mode,'evidence');
  assert.equal(run('watch','2027-01-01T05:15').market,'2026-12-31');
  assert.equal(run('watch','2027-11-26T17:53').mode,'evidence');
  assert.equal(run('watch','2027-11-26T15:07').mode,'watch');
  assert.equal(run('close','2027-01-04T15:00').mode,'late-close');
  assert.equal(run('close','2027-07-07T11:52').settled,'2027-07-06');
  assert.ok(run('watch','2027-01-01T15:07').skip);
  assert.throws(()=>acceptance.windowFor(api,'watch',Date.parse('2026-12-30T21:15Z')),/盤中/);
});

test('Receipts require three distinct complete intraday readbacks, with two actual changes',()=>{
  const day='2026-12-31',session=api.sessionTimes(day);
  const point=(n,v=n)=>({at:new Date(session.open+n*300000).toISOString(),
    checkedAt:new Date(session.open+n*300000+1200).toISOString(),
    count:617,stale:0,state:'OK',sectors:Array(11).fill(v)});
  const check=samples=>evidence({schema:1,asOf:day,samples},session,session.close);
  const valid=[point(1),point(2),point(3)];
  assert.equal(check(valid).best,2);
  assert.equal(check([point(1),point(2),point(3,2)]).best,1);
  assert.equal(check([point(1),point(2),point(4)]).best,1);
  assert.equal(check([point(1),{...point(2),state:'STALE_QUOTES',stale:1},point(3)]).best,0);
  for(const bad of [point(2),point(79),{...point(3),count:616},{...point(3),sectors:[]},
    {...point(3),stale:1},{...point(3),checkedAt:point(4).at}]){
    assert.throws(()=>check([point(1),point(2),bad]));
  }
});

test('Secondary market bar requires both adjacent dates, price basis, symbol and positive volume',()=>{
  const dates=['2026-12-29','2026-12-30'];
  const inspected={issue:'MISSING_CLOSE',bars:[{date:dates[0],close:12}],events:[]};
  const source={chart:{result:[{meta:{regularMarketPrice:13}}]},
    secondary:{status:{rCode:200},data:{symbol:'TSM',tradesTable:{rows:[
      {date:'12/30/2026',open:'$12.00',low:'$11.99',high:'$13.01',close:'$13.00',volume:'10,000'},
      {date:'12/29/2026',close:'$12'}]}}}};
  const probe=()=>corroboratedCandle('TSM',source,inspected,dates);
  assert.equal(probe().volume,10000);
  for(const bad of [{date:'12/31/2026'},{close:'$13.05'},{high:'12.99'},{volume:'10,00'},{volume:0}]){
    const rows=source.secondary.data.tradesTable.rows, prior=rows[0];
    rows[0]={...prior,...bad};assert.equal(probe(),null);rows[0]=prior;
  }
  inspected.events=[{date:dates[1],ratio:2}];assert.equal(probe(),null);inspected.events=[];
  source.secondary.data.symbol='NOK';assert.equal(probe(),null);source.secondary.data.symbol='TSM';
  source.secondary.data.tradesTable.rows[1].close='15';assert.equal(probe(),null);
});
test('Recovery is bounded by the next actual market open, also on shortened days',()=>{
  const rows=[{session_date:'2026-12-30',closes_at:'2026-12-30T21:00:00Z'},
    {session_date:'2026-12-31',opens_at:'2026-12-31T14:30:00Z',closes_at:'2026-12-31T21:00:00Z'}];
  const run=hh=>repairWindow(rows,Date.parse('2026-12-31T'+hh+':00Z'));
  assert.equal(run('11:10').session.session_date,'2026-12-30');
  for(const t of ['02:59','14:15','14:30','15:00','21:01'])assert.throws(()=>run(t));
});

test('Symbol-bound secondary data requires four consecutive sessions and matching closes',()=>{
  const d=['2026-12-24','2026-12-28','2026-12-29','2026-12-30'];
  const a={issue:'MISSING_CLOSE',bars:d.slice(0,-1).map((date,i)=>({date,close:21+i})),events:[]};
  const data=d.map((t,i)=>({t,c:21+i,h:26,l:20,o:22,v:5000})).reverse();
  const stockAnalysis={data,status:200};
  const input={secondary:{requested:'TSM',stockAnalysis},chart:{result:[{meta:{regularMarketPrice:24}}]}};
  const get=()=>corroboratedCandle('TSM',input,a,d);
  assert.equal(get().date,d.at(-1));
  input.secondary.requested='AZO';assert.equal(get(),null);input.secondary.requested='TSM';
  data[1].c+=1;assert.equal(get(),null);data[1].c-=1;
  data[0].t='2026-12-31';assert.equal(get(),null);
});
