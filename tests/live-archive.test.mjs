import test from 'node:test';
import assert from 'node:assert/strict';
import {release,settleRelease} from '../backend/live/archive.mjs';
import universe from '../research/universe.json' with {type:'json'};

// Storage and derived forecasts here are contract fixtures, never published.
function memory(){
  const objects=new Map();
  return {
    objects,
    async read(path){return structuredClone(objects.get(path)??null)},
    async write(path,doc,{once=false}={}){
      if(once&&objects.has(path))throw Error('Object already exists');
      objects.set(path,structuredClone(doc));
    }
  };
}
const dates=universe.dates.slice(-253), today=dates.at(-1);
const closeAt=day=>day+(day==='2026-11-27'?'T18:00:00Z':'T21:00:00Z');
const clock=day=>()=>Date.parse(closeAt(day))+3600000;
function forecast(asOf=today,tickers=['NOK'],prediction=1){
  const rows=Object.fromEntries(tickers.map(t=>[t,[{asOf,prediction,trainedThrough:'2025-12-29'}]]));
  const version={model:'test-only',weightsSha256:'a'.repeat(64),inputSha256:String(prediction).repeat(64)};
  return {asOf,closeAt:closeAt(asOf),version,sessions:dates,source:'test',trends:{dates:dates.slice(-64)},
    splitVerified:tickers,issues:tickers.length===1?{CRWV:'GAP'}:{},
    horizons:{short:{days:15,asOf,count:tickers.length,rows}}};
}

test('Archive is append-only, rejects regressive repairs, and keeps lean and full heads aligned',async()=>{
  const store=memory();
  const publish=doc=>release({store,doc,clock:clock(doc.asOf)});
  const v1=await publish(forecast());
  assert.equal(v1.doc.revision,1);
  assert.equal((await publish(forecast())).doc.revision,1);
  assert.equal((await publish(forecast(today,['CRWV','NVDA']))).doc.revision,1);
  const v2=await publish(forecast(today,['NOK','CRWV'],2));
  const mismatch=forecast();
  mismatch.version.model='unknown';
  await assert.rejects(publish(mismatch),/Incompatible model/);
  const manifest=await store.read('manifest.json');
  assert.equal(v2.doc.revision,2);
  assert.deepEqual(manifest.entries,v2.entries);
  assert.deepEqual(await store.read(v1.entries[0].path),v1.doc);
  assert.deepEqual(await store.read(v2.entries[1].path),v2.doc);
  assert.deepEqual((await publish(forecast())).doc,v2.doc);
  const trends=await store.read('trends.json');
  assert.equal(trends.revision,2);
  assert.equal(trends.counts.short,2);
  assert.equal(trends.horizons,undefined);
  assert.deepEqual(trends.version,v2.doc.version);
  await assert.rejects(publish(forecast(dates.at(-2))),/Stale session/);
  store.objects.delete(v2.entries[1].path);
  await assert.rejects(publish(forecast()),/Missing archive/);
});

test('Recovery after failed manifest or alias writes retains first actual publication time',async()=>{
  for(const failed of ['manifest.json','close.json','trends.json']){
    const store=memory(),write=store.write;
    const doc=forecast();
    store.write=async(path,...args)=>{
      if(path===failed)throw Error('disconnected');
      return write(path,...args);
    };
    await assert.rejects(release({store,doc,clock:clock(today)}),/disconnected/);
    store.write=write;
    const saved=await release({store,doc,clock:()=>clock(today)()+3600000});
    assert.deepEqual(await store.read('close.json'),saved.doc);
    assert.equal(Date.parse(saved.doc.publishedAt),clock(today)());
    assert.equal(saved.entries.length,1);
    assert.equal((await store.read('trends.json')).revision,1);
  }
});

test('Outside-window replay, unexpected manifests and storage failures cannot create predictions',async()=>{
  const store=memory(),doc=forecast();
  for(const minutes of [44,301]){
    await assert.rejects(release({store,doc,clock:()=>Date.parse(doc.closeAt)+minutes*60000}),/Outside/);
  }
  assert.equal(store.objects.size,0);
  await store.write('manifest.json',{schema:1,entries:[{asOf:today,revision:2,path:'unexpected'}]});
  await assert.rejects(release({store,doc,clock:clock(today)}),/Invalid manifest/);
  store.read=async()=>{throw Error('transport error')};
  await assert.rejects(release({store,doc,clock:clock(today)}),/transport error/);
  assert.equal(store.objects.size,1);
});

test('Only first forecasts settle, outcomes stay private and interrupted writes are recoverable',async()=>{
  const store=memory(),vault=memory();
  const signal=dates.at(-16);
  await release({store,doc:forecast(signal),clock:clock(signal)});
  await release({store,doc:forecast(signal,['NOK','CRWV'],3),clock:clock(signal)});
  const current=await release({store,doc:forecast(),clock:clock(today)});
  const series=p=>dates.map(date=>({date,open:1,close:p}));
  const histories={SPY:series(1),NOK:series(1.02),CRWV:series(1.03)};
  const options={store,vault,...current,histories,openAt:d=>d+'T14:30:00Z'};
  const faulty={...vault,write:async(path,...args)=>{
    if(path==='state.json')throw Error('interrupted');
    return vault.write(path,...args);
  }};
  await assert.rejects(settleRelease({...options,vault:faulty}),/interrupted/);
  const path='forward/'+today+'/r1.json';
  const first=await vault.read(path);
  assert.equal(first.outcomes.periods.short.points.length,1);
  assert.equal(first.outcomes.periods.short.points[0].prediction,1);
  assert.equal(first.outcomes.periods.short.points[0].actual,2);
  assert.equal(await store.read('forward.json'),null);
  const retried=await settleRelease({...options,histories:{}});
  assert.deepEqual(retried,first.report);
  assert.deepEqual(await vault.read(path),first);
  assert.deepEqual(await vault.read('state.json'),first.state);
  assert.deepEqual(await store.read('forward.json'),first.report);
  assert.doesNotMatch(JSON.stringify(retried),/NOK|CRWV|points|volume|payload/);
  assert.equal(retried.periods.medium.unavailable,1);
  assert.equal(retried.periods.long.unavailable,1);
  const nextDay='2026-12-21';
  const next=await release({store,doc:{...forecast(nextDay),sessions:[...dates.slice(1),nextDay]},clock:clock(nextDay)});
  vault.objects.delete('state.json');
  const recovered=await settleRelease({...options,...next});
  assert.equal(recovered.periods.short.n,1);
  assert.equal(recovered.periods.short.unavailable,1);
  await assert.rejects(settleRelease(options),/Stale session/);
  const late=await settleRelease({...options,vault:memory(),openAt:()=>signal+'T14:30:00Z'});
  assert.equal(late.periods.short.late,1);
  assert.equal(late.periods.short.n,0);
  store.objects.delete(current.entries[0].path);
  await assert.rejects(settleRelease({...options,vault:memory()}),/Missing archive/);
});
