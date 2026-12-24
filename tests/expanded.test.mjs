import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
const r=JSON.parse(readFileSync('lib/expanded-results.json','utf8'));
test('real historical scope and dates are distinct from simulations',()=>{
 assert.equal(Object.keys(r.coverage).length,617);
 assert.equal(r.industry.length,11);
 assert.equal(r.industry.reduce((a,s)=>a+s.count,0),617);
 assert.equal(r.industry.filter(s=>s.heldout>0).length,7);
 assert.equal(Object.values(r.coverage).filter(c=>c[2]).length,r.scored);
 assert.equal(Object.values(r.coverage).reduce((a,c)=>a+c[3],0),r.predictions);
 assert.equal(r.coverage.NOK[3],347);
 assert.equal(r.coverage.CRWV[3],237);
 assert.equal(r.coverage.VYLR[1],56);
 assert.equal(r.coverage.WIT[2],null);
 assert.deepEqual(r.folds.map(f=>f.year),[2023,2024,2025,2026]);
 assert.ok(r.folds.every(f=>f.trainThrough<f.start&&f.start<f.lastSignal&&f.lastSignal<f.end));
});
test('both fees use only 2023–2025 annual returns and maximum drawdowns',()=>{
 for(const fee of ['10','20'])for(const m of ['ridge','heldout','momentum']){
   const observations=r.folds.slice(0,3).map(f=>f.methods[fee][m]);
   const result=r.means[fee][m];
   assert.ok(Math.abs(observations.reduce((n,t)=>n+t.change/3,0)-result.change)<1e-6);
   assert.equal(result.maxDD,Math.max(...observations.map(a=>a.maxDD)));
   assert.equal(result.closed,observations.reduce((n,a)=>n+a.closed,0));
 }
});
