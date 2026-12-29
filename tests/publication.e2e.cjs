// Browser contract test. No outbound network or persistent profile.
// The dates and transport envelopes below are fixtures only. They never
// enter Pages, the research data, the ledger, or actual acceptance results.
const assert=require('node:assert/strict');
const {gunzipSync}=require('node:zlib');
const {pathToFileURL}=require('node:url');
const {chromium}=require('playwright-core');
const registry=require('../lib/model-registry.json');
const sessions=require('../research/universe.json').dates;
const snapshot=require('../lib/horizon-snapshot.json');
const frozen=JSON.parse(gunzipSync(Buffer.from(snapshot.payload,'base64')));
const trends=require('../lib/market-trends.json');
const {leanTrends}=require('../backend/live/archive.mjs');
const {forwardStats}=require('../backend/live/forward.mjs');
const {groupQuotes,quoteQuality}=require('../scripts/quotes.mjs');
const scope=require('../lib/watch-scope.json');
const earlier='2026-12-23',latest='2026-12-28';
const version={model:registry.model,features:registry.features,weightsSha256:registry.weightsSha256,inputSha256:'a'.repeat(64)};
function contract(asOf) {
  const days=[...sessions,'2026-12-21','2026-12-22',earlier,'2026-12-24',latest].filter(d=>d<=asOf).slice(-253);
  const horizons={};
  for(const [k,period] of Object.entries(frozen)){
    const rows={};
    for(const [ticker,items] of Object.entries(period.rows)){
      if(items[0].asOf!==period.asOf)continue;
      const {close,...row}=items[0];
      rows[ticker]=[{...row,asOf}];
    }
    horizons[k]={asOf,rows,count:Object.keys(rows).length,days:period.days,lookback:period.lookback};
  }
  return {asOf,source:'Contract fixture',sessions:days,version,revision:1,
    publishedAt:asOf+'T22:00:00Z',closeAt:asOf+'T21:00:00Z',horizons,trends:{...trends,dates:days.slice(-64)}};
}

async function main(){
  const current=contract(latest),past=contract(earlier);
  const path=d=>'history/'+d+'/r1.json';
  const empty=forwardStats([]);
  const stamp=latest+'T21:00:00.000Z';
  const quotes=Object.fromEntries(scope.symbols.map(s=>[s,{price:1,prev:1,at:stamp}]));
  // One old trade in a freshly published, otherwise healthy batch.
  quotes[scope.symbols[0]].at=latest+'T20:44:00.000Z';
  const groups=groupQuotes(quotes);
  const quality=quoteQuality(scope.symbols,quotes,groups,null,{session_date:latest,closes_at:stamp},Date.parse(stamp));
  const endpoints={
    'daily.json':require('../lib/public-summary.json'),
    'market.json':{asOf:latest,source:'Contract fixture',updatedAt:stamp,openAt:latest+'T14:30:00Z',closeAt:stamp,quality,groups},
    'health.json':{schema:1,updatedAt:stamp,market:{asOf:latest,checkedAt:stamp,status:'degraded',reason:'DELAYED',attempts:2}},
    'close.json':current,'trends.json':leanTrends(current),
    'forward.json':{schema:1,asOf:latest,periods:{short:empty,medium:empty,long:empty}},
    'manifest.json':{schema:1,entries:[past,current].map(({asOf,publishedAt})=>({asOf,publishedAt,path:path(asOf),revision:1}))},
    [path(earlier)]:past,
  };
  const b=await chromium.launch({channel:'chrome',headless:true});
  const url=pathToFileURL('docs/index.html').href;
  try{
    for(const width of [390,1440]){
      const ctx=await b.newContext({viewport:{width,height:900}});
      const page=await ctx.newPage();
      await page.clock.setFixedTime(new Date(latest+'T22:05:00Z'));
      const requested=[],errors=[];
      page.on('pageerror',e=>errors.push(e.message));
      page.setDefaultTimeout(7000);
      let fault=true;
      await page.route('**/*',route=>{
        const r=route.request(),target=new URL(r.url());
        if(target.protocol==='file:')return route.continue();
        const key=target.pathname.split('-public/')[1];
        if(!key||!Object.hasOwn(endpoints,key))return route.abort();
        requested.push(key);
        if(key===path(earlier)&&fault)return route.abort();
        return route.fulfill({json:endpoints[key],headers:{'Access-Control-Allow-Origin':'*','Cache-Control':'no-store'}});
      });
      await page.goto(url+'#overview',{waitUntil:'domcontentloaded'});
      await page.locator('.wm-archive').filter({hasText:latest}).waitFor();
      await page.locator('.wq-grid button').first().waitFor();
      assert.equal(await page.locator('.wq-grid button').count(),11);
      const messages=await page.locator('.wm-breadth').innerText();
      assert.match(messages,/部分個股最近成交已超過 15 分鐘/);
      assert.doesNotMatch(messages,/行情發布延遲|連線失敗|更新延遲/);
      assert.ok(!requested.includes('close.json'));
      await page.locator('.wq-health > summary').click();
      await page.locator('.wq-health .wq-link').click();
      await page.locator('.pf-card').filter({hasText:'結算至 '+latest}).waitFor();
      await page.goto(url+'#analysis/NOK/short');
      const select=page.locator('.hv-meta select');
      await select.locator('option[value="'+earlier+'"]').waitFor({state:'attached'});
      assert.equal(await select.inputValue(),latest);
      assert.ok(!requested.includes(path(earlier)));
      await select.selectOption(earlier);
      await page.locator('.hv-note button').filter({hasText:'重試'}).waitFor();
      fault=false;
      await page.locator('.hv-note button').filter({hasText:'重試'}).click();
      await page.locator('.hv-number').first().waitFor();
      assert.equal(await select.inputValue(),earlier);
      const before=requested.length;
      await select.selectOption(latest);
      await select.selectOption(earlier);
      await page.locator('.hv-number').first().waitFor();
      assert.ok(!requested.slice(before).includes(path(earlier)));
      assert.deepEqual(errors,[]);
      assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));
      console.log('PASS local release contract',width,'lean bytes',Buffer.byteLength(JSON.stringify(endpoints['trends.json'])),
        'full bytes',Buffer.byteLength(JSON.stringify(current)),'history retry and cache');
      await ctx.close();
    }
  }finally{await b.close()}
}
main().catch(e=>{console.error(e);process.exitCode=1});
