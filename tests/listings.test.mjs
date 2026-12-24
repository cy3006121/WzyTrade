import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {build} from 'esbuild';
const {outputFiles}=await build({entryPoints:['components/listings.tsx'],write:false,platform:'node',format:'esm',bundle:true,loader:{'.css':'empty'},jsx:'automatic'});
const {listings,searchListings}=await import('data:text/javascript;base64,'+Buffer.from(outputFiles[0].contents).toString('base64'));
const scope=JSON.parse(readFileSync('lib/watch-scope.json','utf8'));
const sector=JSON.parse(readFileSync('lib/expanded-results.json','utf8')).coverage;
test('all 617 symbols resolve uniquely with expected sector and venue',()=>{
  assert.equal(listings.length,617);
  assert.deepEqual(listings.map(t=>t.ticker),scope.symbols.slice().sort());
  for(const item of listings){
    assert.equal(item.sector,sector[item.ticker][4]);
    assert.ok(item.name && ['NYSE','NASDAQ','BATS','AMEX'].includes(item.exchange));
    assert.equal(searchListings(item.ticker)[0],item);
  }
  for(const [key,exchange] of Object.entries({NOK:'NYSE',CRWV:'NASDAQ',UEC:'AMEX',CBOE:'BATS','BRK.B':'NYSE'}))
    assert.equal(searchListings(key)[0].exchange,exchange);
});
test('directory supports names, common Chinese aliases, dotted classes and missing input',()=>{
  for(const [query,ticker] of Object.entries({'諾基亞':'NOK','Nokia':'NOK',' nvda ':'NVDA','輝達':'NVDA','台積電':'TSM','CoreWeave':'CRWV','BRK-B':'BRK.B','ＢＲＫ.Ｂ':'BRK.B','BF/B':'BF.B','$A':'A','NYSE:NOK':'NOK'}))
    assert.equal(searchListings(query)[0].ticker,ticker);
  assert.equal(searchListings('').length,617);
  assert.deepEqual(searchListings('NO_MATCH_123456789'),[]);
});
