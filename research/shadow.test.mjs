// Boundary and fault injection only. These fixtures never enter the study.
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {mkdtempSync,readFileSync,readdirSync,unlinkSync,rmdirSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import acceptance from '../scripts/acceptance.cjs';
import {signalWindow,panel,createOnce,receipt,buildSignal} from './challenger/shadow.mjs';
import {dailyURL,requestDay,missingObservation} from './challenger/collect.mjs';

const api=await acceptance.contracts();
const close=Date.parse('2026-12-29T21:00:00Z'),now=close+60000;
const window=signalWindow(api,now);
const at=()=>now;
test('觀察只能在交易日收盤後至下一交易日開盤前進行',()=>{
  assert.throws(()=>signalWindow(api,NaN));
  assert.throws(()=>signalWindow(api,now-1),/completed/);
  assert.throws(()=>signalWindow(api,window.nextOpen),/completed/);
  assert.deepEqual(signalWindow(api,window.nextOpen-1),window);
  assert.equal(window.dates.length,253);
  assert.equal(window.dates[0],'2025-12-26');
  assert.equal(window.entry,'2026-12-30');
  assert.deepEqual(window.maturity,{short:'2027-01-21',medium:'2027-04-01',long:'2027-12-30'});
  const halfDay=signalWindow(api,Date.parse('2026-12-24T18:01:00Z'));
  assert.equal(halfDay.entry,'2026-12-28');
  assert.equal(halfDay.close,Date.parse('2026-12-24T18:00:00Z'));
  assert.throws(()=>signalWindow(api,Date.parse('2099-01-01T23:00:00Z')),/calendar/);
  assert.throws(()=>buildSignal(window,{},null,close),/Out-of-window/);
  assert.throws(()=>buildSignal(window,{},null,window.nextOpen),/Out-of-window/);
  const old=signalWindow(api,Date.parse('2026-12-18T21:01:00Z'));
  assert.throws(()=>buildSignal(old,{},null,old.close+60000),/forward/);
});

test('封存只查正規盤，不允許自訂來源或抓取隔天價格',()=>{
  const url=dailyURL('BRK.B',window,now);
  assert.equal(url.origin,'https://query1.finance.yahoo.com');
  assert.equal(url.pathname,'/v8/finance/chart/BRK-B');
  assert.equal(url.searchParams.get('includePrePost'),'false');
  assert.equal(url.searchParams.get('events'),'splits');
  assert.equal(url.searchParams.get('interval'),'1d');
  assert.equal(+url.searchParams.get('period1'),Date.parse(window.dates[0])/1000);
  assert.equal(+url.searchParams.get('period2'),now/1000);
  assert.equal(dailyURL('BRK.B',window,window.nextOpen-1).href,url.href);
  assert.throws(()=>dailyURL('SPY',window,close));
  assert.throws(()=>dailyURL('SPY',window,window.nextOpen));
  assert.throws(()=>dailyURL('XX.TEST',window,now));
});

test('來源禁止存取或限速立即停止，不重新導向或回填舊資料',async()=>{
  for(const status of [401,403,429]){
    let calls=0;
    const refused=async(url,options)=>{
      assert.equal(options.redirect,'error');
      calls++;
      return {ok:false,status};
    };
    await assert.rejects(()=>requestDay('SPY',window,refused,at),/refused/);
    assert.equal(calls,1);
  }
  assert.equal(await requestDay('SPY',window,async()=>({status:404,ok:false}),at),null);
  const result={meta:{symbol:'SPY',currency:'USD',exchangeName:'PCX',instrumentType:'ETF',
    exchangeTimezoneName:'America/New_York',dataGranularity:'1d',regularMarketTime:close/1000},
    timestamp:[(close-390*60000)/1000],indicators:{quote:[{open:[30],high:[31],low:[29],close:[31],volume:[10]}]}};
  const fetcher=async()=>({ok:true,json:async()=>({chart:{result:[result]}})});
  assert.equal((await requestDay('SPY',window,fetcher,at)).length,1);
  assert.equal(await requestDay('NOK',window,fetcher,at),null);
  let n=0;
  await assert.rejects(()=>requestDay('SPY',window,fetcher,()=>n++?window.nextOpen:now),/Next session/);
  result.meta.regularMarketTime-=180;
  assert.equal(await requestDay('SPY',window,fetcher,at),null);
  result.meta.regularMarketTime=close/1000;
  result.timestamp[0]-=86400;
  assert.equal(await requestDay('SPY',window,fetcher,at),null);
});

test('單檔逾時或連線中斷列缺，拒絕存取、憑證、轉向和未預期錯誤中止',()=>{
  const failed=code=>new TypeError('fetch failed',{cause:{code}});
  for(const error of [failed('ECONNRESET'),failed('ETIMEDOUT'),failed('UND_ERR_SOCKET'),
    new DOMException('timeout','TimeoutError'),new SyntaxError('invalid feed')])
    assert.equal(missingObservation(error),true);
  for(const error of [new Error('Provider refused access 429'),failed('ERR_TLS_CERT_ALTNAME_INVALID'),
    failed('ENOTFOUND'),new TypeError('fetch failed'),new TypeError('unexpected',{cause:{code:'ETIMEDOUT'}})])
    assert.equal(missingObservation(error),false);
});

test('基準缺檔、非法日曆或名單外股票均不能產生候選訊號',()=>{
  assert.throws(()=>panel(window.dates,{}),/Incomplete SPY/);
  assert.throws(()=>panel(window.dates.slice(1),{}),/dates/);
  assert.throws(()=>panel([...window.dates].reverse(),{}),/dates/);
  assert.throws(()=>panel(window.dates,{BAD_NAME:[]}),/symbol/);
});

test('首次觀察檔不可覆寫，摘要只含版本、時窗、指紋和數量',()=>{
  const path=mkdtempSync(join(tmpdir(),'wzy-issue-'));
  const v={ticker:'NEVER_EXPORT',baseline:1.2,levels:{stop:1}};
  const signal={day:window.day,values:{short:[v],medium:[],long:[]}};
  const file=createOnce(path,window.day,signal);
  try{
    assert.throws(()=>createOnce(path,window.day,{...signal,no:true}),{code:'EEXIST'});
    assert.throws(()=>createOnce(path,'../bad',signal));
    assert.deepEqual(readdirSync(path),[window.day]);
    assert.deepEqual(readdirSync(join(path,window.day)),['signal.json']);
    assert.deepEqual(JSON.parse(readFileSync(file,'utf8')),signal);
    const proof=receipt(signal);
    assert.deepEqual(proof.counts,{short:1,medium:0,long:0});
    assert.doesNotMatch(JSON.stringify(proof),/NEVER_EXPORT|stop|baseline/);
    assert.match(proof.signalSha256,/^[0-9a-f]{64}$/);
    assert.notEqual(receipt({...signal,altered:true}).signalSha256,proof.signalSha256);
  }finally{
    unlinkSync(file);
    rmdirSync(join(path,window.day));
    rmdirSync(path);
  }
});
