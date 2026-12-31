// Synthetic contract tests exercise timestamps, accounting and tamper
// rejection only. They are never scored in either research evaluation.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {existsSync,readdirSync,readFileSync} from 'node:fs';
import acceptance from '../scripts/acceptance.cjs';
import {signalWindow,receipt,verifyReceipt} from './challenger/shadow.mjs';
import {dueWindow,verifyIssue,pairedOutcomes} from './challenger/maturity.mjs';
import {hash,root} from './challenger/data.mjs';
import {symbols} from './horizons/live.mjs';

const api=await acceptance.contracts();
const date=Date.parse('2026-12-29T21:12:00Z');
const issued=signalWindow(api,date);
const periods=Object.keys(issued.maturity);
const levels={stop:80,buyLow:95,buyHigh:100,tp1:110,tp2:120};
const rows=symbols.slice(0,556).map((ticker,i)=>({ticker,baseline:560-i,equity:i+1,swing:i+1,levels}));
const models={fixture:true};
const example={day:issued.day,entry:issued.entry,maturity:issued.maturity,version:'H2-S2-2026Q4',
  schema:1,inputSha256:'a'.repeat(64),weightsSha256:hash(JSON.stringify(models)),source:'Yahoo Finance',
  studySha256:hash(readFileSync(root+'results.json')),preliminary:true,
  issuedAt:new Date(date).toISOString(),fetchedAt:new Date(date-10*60000).toISOString(),
  values:Object.fromEntries(periods.map(p=>[p,rows]))};

test('前瞻樣本須匹配當時已封存的收據和模型，禁止變更任何一檔、日期或版本',()=>{
  const proof=receipt(example);
  assert.doesNotThrow(()=>verifyIssue(api,example,proof,models));
  const tampered=structuredClone(example);
  tampered.values.short[3].equity+=.001;
  assert.throws(()=>verifyIssue(api,tampered,proof,models),/altered/);
  assert.throws(()=>verifyIssue(api,example,proof,{fixture:false}),/altered/);
  assert.throws(()=>verifyIssue(api,example,null,models),/altered/);
  for(const patch of [{entry:issued.day},{preliminary:false},{issuedAt:new Date(issued.nextOpen).toISOString()},
      {fetchedAt:new Date(issued.close).toISOString()},{source:'unreviewed'},{values:{...example.values,short:rows.slice(1)}}]){
    const bad={...example,...patch};
    assert.throws(()=>verifyIssue(api,bad,receipt(bad),models));
  }
});

test('公開收據只允許固定欄位、有效數、標準時間和對應的雜湊',()=>{
  const proof=receipt(example);
  assert.deepEqual(verifyReceipt(api,proof),issued);
  for(const change of [{extra:[]},{prices:[]},{source:'other'},{weightsSha256:'x'.repeat(64)},
    {signalSha256:'1234'},{studySha256:'1'.repeat(64)},{preliminary:false},
    {issuedAt:proof.issuedAt.replace('.000Z','Z')},{fetchedAt:new Date(date+1).toISOString()},
    {counts:{...proof.counts,other:556}},{counts:{...proof.counts,long:556.5}},
    {counts:{...proof.counts,medium:618}},{counts:{...proof.counts,short:555}},
    {maturity:{...proof.maturity,short:example.entry}},{maturity:{...proof.maturity,other:example.entry}}])
    assert.throws(()=>verifyReceipt(api,{...proof,...change}));
  assert.throws(()=>verifyReceipt(api,null));
  const folder=root+'receipts/';
  if(existsSync(folder))for(const name of readdirSync(folder)){
    const raw=readFileSync(folder+name,'utf8'),doc=JSON.parse(raw);
    assert.equal(name,verifyReceipt(api,doc).day+'.json');
    assert.equal(raw,JSON.stringify(doc,null,2)+'\n');
  }
});

test('三期只接受到期當日滿 45 分鐘至下一次開盤間的首次結算',()=>{
  for(const period of periods){
    const maturity=example.maturity[period];
    const start=api.sessionTimes(maturity).close+45*60000;
    assert.throws(()=>dueWindow(api,example,period,start-1),/fully matured/);
    const window=dueWindow(api,example,period,start);
    assert.equal(window.day,maturity);
    assert.equal(dueWindow(api,example,period,window.nextOpen-1).day,maturity);
    assert.throws(()=>dueWindow(api,example,period,window.nextOpen));
    assert.throws(()=>dueWindow(api,{...example,entry:example.day},period,start));
  }
  assert.throws(()=>dueWindow(api,example,'other',date));
});

function paths(ratio=1){
  const dates=dueWindow(api,example,'short',api.sessionTimes(example.maturity.short).close+46*60000).dates;
  const bars=n=>dates.map(date=>({date,open:100/n,high:101/n,low:97/n,close:100/n,volume:100}));
  const spy=bars(1),pool=new Map(),splits={};
  for(const {ticker} of rows){
    pool.set(ticker,bars(ratio));
    splits[ticker]=ratio===1?[]:[{date:example.entry,ratio}];
  }
  return {data:{dates,spy,pool},splits};
}

test('配對結算保留零報酬和交易成本，拆併股只換算一次，未到期禁止計算',()=>{
  const {data,splits}=paths(),a=pairedOutcomes('short',example,data,splits);
  for(const ratio of [2,.5]){
    const b=paths(ratio);
    assert.deepEqual(pairedOutcomes('short',example,b.data,b.splits),a);
  }
  for(const task of ['equity','swing']){
    assert.equal(a[task].all.n,556);
    assert.equal(a[task].all.missing,0);
    assert.equal(a[task].paths.standard.base.netPct,-.1998);
    assert.equal(a[task].paths.standard.candidate.netPct,-.1998);
    assert.equal(a[task].paths.standard.candidate.trades,10);
    assert.ok(a[task].paths.double.candidate.netPct<a[task].paths.standard.candidate.netPct);
    assert.ok(a[task].paths.slippage.candidate.netPct<a[task].paths.double.candidate.netPct);
  }
  assert.equal(a.swing.paths.standard.base.plan.timeExit,10);
  assert.throws(()=>pairedOutcomes('medium',example,data,splits),/Unsealed/);
  data.spy[242]=null;
  assert.throws(()=>pairedOutcomes('short',example,data,splits),/Unsealed/);
});

test('未知拆股、訊號基準修訂或持倉缺價須列缺，不能改選其他股票',()=>{
  const {data,splits}=paths();
  const chosen=rows.at(-1).ticker;
  for(const kind of ['gap','revision','no-split-info','bad-ratio']){
    const changed=structuredClone(data),events=structuredClone(splits);
    if(kind==='gap')changed.pool.get(chosen)[248]=null;
    if(kind==='revision')changed.pool.get(chosen)[237].close+=.01;
    if(kind==='no-split-info')delete events[chosen];
    if(kind==='bad-ratio')events[chosen]=[{date:example.entry,ratio:0}];
    const out=pairedOutcomes('short',example,changed,events);
    for(const key of ['equity','swing']){
      assert.equal(out[key].all.n,555);
      assert.equal(out[key].all.missing,1);
      assert.equal(out[key].paths.standard.base.status,'complete');
      assert.deepEqual(out[key].paths.standard.candidate,{status:'missing'});
    }
  }
});
