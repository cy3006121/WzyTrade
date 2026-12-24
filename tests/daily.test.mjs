import {test} from 'node:test';
import assert from 'node:assert/strict';
import {build} from 'esbuild';
const {outputFiles}=await build({entryPoints:['lib/public-feed.ts'],bundle:true,write:false,format:'esm',platform:'node'});
const {parseDailyDocument,archived,snapshotUrl,tvFrame}=await import('data:text/javascript;base64,'+Buffer.from(outputFiles[0].contents).toString('base64'));
const sample={schema:1,universe:617,sessions:archived};
const after=new Date('2027-02-03T00:00:00Z');
test('Official statistics schema allows aggregate counts and calendar dates only',()=>{
 assert.deepEqual(parseDailyDocument(sample,after),archived);
 assert.equal(archived[0].day,'2026-12-23');
 assert.equal(archived[0].passed,605);
 assert.deepEqual(parseDailyDocument({...sample,sessions:[{...archived[0],private:'must not propagate'}]},after),[archived[0]]);
});
test('Invalid, future, duplicate, mixed-size or incomplete feeds never replace the display',()=>{
 for(const raw of [null,{},[],{...sample,universe:66},{...sample,sessions:[]},{...sample,sessions:archived.slice().reverse()},
 {...sample,sessions:[archived[0],archived[0]]},...[{day:'2027-01-32'},{day:'2027-03-15'},{covered:0},{passed:618},{closed:-3},{entries:'3'}].map(m=>({...sample,sessions:[{...archived[0],...m}]}))])assert.throws(()=>parseDailyDocument(raw,after))
});
test('Only anonymous object URLs and isolated provider embeds',()=>{
 const url=new URL(snapshotUrl);
 assert.equal(url.protocol,'https:');assert.equal(url.search,'');assert.equal(url.pathname,'/storage/v1/object/public/wzytrade-daily-public/daily.json');
 const frame=new URL(tvFrame('advanced-chart',{symbol:'NYSE:NOK'},'https://sample.org/'));
 assert.equal(frame.origin,'https://www.tradingview-widget.com');assert.equal(JSON.parse(decodeURIComponent(frame.hash.slice(1))).symbol,'NYSE:NOK')
})
