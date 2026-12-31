// Isolated UI contracts with blocked outbound traffic. No test data is
// bundled into the site, included in a performance report or sent to a server.
const {chromium}=require('playwright-core');
const {strict:assert}=require('node:assert');
const {pathToFileURL}=require('node:url');
const {mkdirSync}=require('node:fs');
const {metrics}=require('../backend/live/analytics.mjs');
const {dates,symbols}=require('../research/universe.json');
const {gunzipSync}=require('node:zlib');
const archive=JSON.parse(gunzipSync(Buffer.from(require('../lib/horizon-snapshot.json').payload,'base64')));
const url=pathToFileURL('docs/index.html').href;
const day=dates.at(-1),sessions=dates.slice(-253);
const days=sessions.slice(-64);
const mock=metrics({asOf:day,sessions,revision:1,version:{inputSha256:'a'.repeat(64)},horizons:{short:{rows:{}}}},
  Object.fromEntries(symbols.map(t=>[t,days.map((date,i)=>({date,open:20,high:22,low:18,close:20+Math.sin(i/4),volume:1000}))])));
const ledger='wzy:personal:trades:v1',tools='wzy:analysis:tools:v1';
const history=archive.short.rows.NOK.find(r=>r.asOf<day&&r.plan);
const anchor={ticker:'NOK',asOf:history.asOf,period:'short',close:history.close,levels:history.plan};
const trades=['NOK','CRWV'].map((ticker,i)=>({ticker,id:i+1,side:'buy',quantity:10+i,price:15,fee:1,date:day}));

async function screen(browser,width,height){
  const context=await browser.newContext({viewport:{width,height},isMobile:width<600,hasTouch:width<600,locale:'zh-TW'});
  const page=await context.newPage();
  const errors=[],personal=[];
  let current=null,key=null,blocked=false;
  const held=Promise.withResolvers(),arrived=Promise.withResolvers();
  page.on('pageerror',e=>errors.push(e.message));
  page.setDefaultTimeout(10500);
  await page.addInitScript(({ledger,tools,trades,anchor})=>{
    if(window.top!==window.self)return;
    localStorage.setItem(tools,JSON.stringify({plans:[anchor]}));
    localStorage.setItem(ledger,JSON.stringify(trades));
  },{ledger,tools,trades,anchor});
  await page.route('**/*',route=>{
    const req=route.request(),target=new URL(req.url());
    if(target.protocol==='file:')return route.continue();
    const name=target.pathname.split('/').at(-1);
    const headers={'Access-Control-Allow-Origin':'*','Access-Control-Allow-Headers':'content-type,x-wzy-access','Access-Control-Allow-Methods':'POST, OPTIONS'};
    if(name==='risk.json'||name==='charts.json')return route.fulfill({headers,json:mock[name.slice(0,-5)]});
    if(name!=='wzy-notify-v31')return route.abort();
    if(req.method()==='OPTIONS')return route.fulfill({status:204,headers});
    const record=req.postDataJSON();
    personal.push(record);
    const access=req.headers()['x-wzy-access'];
    if(!key)key=access;
    if(!access||key!==access||record.mode!=='ledger')return route.fulfill({status:403,headers});
    if(blocked&&record.action==='read'){
      arrived.resolve();
      return held.promise.then(()=>route.fulfill({headers,json:{state:'absent',revision:0}})).catch(()=>{});
    }
    if(record.action==='read')return route.fulfill({headers,json:current||{revision:0,state:'absent'}});
    if(record.expected!==(current?.revision??0))return route.fulfill({headers,status:409,json:{state:'conflict'}});
    if(record.action==='remove'){
      current=null;
      return route.fulfill({headers,json:{state:'removed',revision:0}});
    }
    current={state:'ok',revision:record.expected+1,packet:record.packet};
    return route.fulfill({headers,json:{revision:current.revision,state:'ok'}});
  });
  const $=s=>page.locator(s);
  const button=(name,site=page)=>site.getByRole('button',{name,exact:true});
  const go=async hash=>{await page.evaluate(hash=>location.hash=hash,hash)};
  async function check(name){
    const over=await page.evaluate(()=>[document.documentElement,...document.querySelectorAll('.wi-card,.wi-readout,.wi-monitor-row,.wp-card')]
      .filter(e=>e.clientWidth&&e.scrollWidth>e.clientWidth+2).map(e=>[e.className,e.scrollWidth,e.clientWidth]));
    assert.deepEqual(over,[],name+' overflow '+JSON.stringify(over));
    assert.deepEqual(errors,[]);
  }
  try{
    await page.goto(url+'#analysis/NOK/short',{waitUntil:'domcontentloaded'});
    await $('.wi-chart summary').click();
    await $('.wi-plot svg').waitFor();
    await button('64 日',$('.wi-chart')).click();
    await $('.wi-slider').press('Home');
    await $('.wi-readout b').getByText(days[0]).waitFor();
    await $('.wi-slider').press('End');
    assert.equal(await $('.wi-readout b').innerText(),day);
    await button('均線 5 / 20').click();
    assert.equal(await $('.wi-plot path').count(),0);
    await button('15 日',$('.wi-chart')).click();
    assert.equal(await $('.wi-plot rect').count(),30);
    await check('chart');
    await go('portfolio');
    await $('.wi-exposure').getByText(/相關性最高/).last().waitFor();
    await $('.wi-exposure summary').click();
    await $('.wi-pair').waitFor();
    assert.equal(await $('.wi-pair b').innerText(),'1.000');
    await check('risk');
    await button('編輯',$('.wp-line').filter({hasText:'NOK'})).click();
    await $('select[name=link]').selectOption({index:1});
    await button('儲存成交').click();
    await $('.wp-line').getByText(/計畫 NOK/).waitFor();
    await go('tracking/short');
    await $('.wi-monitor-row b').getByText('持有中').waitFor();
    await $('.wi-monitor-row details summary').click();
    await $('.wi-monitor-row').getByText(/買入 10 股/).waitFor();
    await check('tracking');
    await go('performance');
    await button('月報').click();
    await button('波段',$('.wi-report')).click();
    await button('加計滑價').click();
    await $('.wi-report p').filter({hasText:/單邊.*滑價/}).waitFor();
    await $('.wi-report').getByText('保留原版的歷史依據').click();
    await $('.wi-gate li').filter({hasText:/淨報酬未同時高於零/}).waitFor();
    await check('performance');
    await go('alerts');
    await $('.wi-push').getByText('正式網站').waitFor();
    await check('notifications');
    assert.equal(personal.length,0);
    await go('portfolio');
    const sync=$('.wi-sync');
    await sync.locator('summary').first().click();
    await button('產生新配對碼').click();
    const code=await sync.locator('input[type=text]').inputValue();
    assert.equal(personal.length,0);
    await sync.getByRole('checkbox').check();
    await button('比對版本').click();
    await button('建立加密副本').click();
    await button('確認以本機取代雲端').click();
    await sync.getByText(/同步完成/).waitFor();
    assert.equal(current?.revision,1);
    assert.doesNotMatch(JSON.stringify(personal),/NOK|CRWV|ticker|price|quantity|WZY1-/);
    assert.ok(!JSON.stringify(personal).includes(code.slice(5))&&key!==code.slice(5));
    assert.equal(await page.evaluate(s=>JSON.stringify(localStorage).includes(s),code),false);
    await check('sync');
    await button('清除此頁配對碼').click();
    await page.evaluate(k=>{
      localStorage.setItem(k,'[]');window.dispatchEvent(new Event(k+':change'));
    },ledger);
    await sync.locator('input[type=password]').fill(code);
    await button('比對版本').click();
    await button('採用雲端版本').click();
    await button('確認以雲端取代本機').click();
    await sync.getByText(/同步完成/).waitFor();
    assert.equal(await page.evaluate(k=>JSON.parse(localStorage.getItem(k)).length,ledger),2);
    await button('移除雲端副本').click();
    await button('確認刪除雲端副本').click();
    await sync.getByText(/已移除雲端副本/).waitFor();
    assert.equal(current,null);
    // A late reply on a collapsed card must not restore a cleared code.
    await sync.locator('input[type=password]').fill(code);
    blocked=true;
    await button('比對版本').click();
    await Promise.race([arrived.promise,page.waitForTimeout(2500).then(()=>{throw Error('Not intercepted')})]);
    await sync.locator('summary').first().click();
    await page.waitForFunction(()=>document.querySelector('.wi-sync input').value==='');
    held.resolve();
    await sync.locator('summary').first().click();
    assert.equal(await sync.locator('input[type=password]').inputValue(),'');
    assert.equal(await button('比對版本').isDisabled(),true);
    await check('final');
    console.log('PASS '+width+'×'+height+' candles, risk, trade links, comparisons, push opt-in, encrypted sync');
  }catch(error){
    await page.screenshot({path:'scratchpad/insights-'+width+'-error.png'});
    console.error('UI contract failed',width,page.url(),errors);throw error;
  }finally{await context.close()}
}
async function main(){
  mkdirSync('scratchpad',{recursive:true});
  const browser=await chromium.launch({channel:'chrome',headless:true});
  try{for(const [w,h] of [[1440,1080],[390,844],[320,740]])await screen(browser,w,h)}
  finally{await browser.close()}
}
main().catch(e=>{console.error(e);process.exitCode=1});
