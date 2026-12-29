// Offline acceptance against the exported application. External requests are
// blocked. The test creates local manual transactions only in a fresh profile.
const assert=require('node:assert/strict');
const {readFileSync,mkdirSync}=require('node:fs');
const {createServer}=require('node:http');
const {extname}=require('node:path');
const {chromium}=require('playwright-core');

const next=process.argv.includes('--next');
const html=readFileSync(next?'out/index.html':'docs/index.html');
const mime={'.js':'text/javascript','.css':'text/css','.woff2':'font/woff2',
  '.svg':'image/svg+xml','.png':'image/png','.webmanifest':'application/manifest+json'};
const server=createServer((req,res)=>{
  const path=new URL(req.url,'http://127.0.0.1').pathname;
  if(path==='/')return res.writeHead(200,{'Content-Type':'text/html;charset=utf-8'}).end(html);
  const type=mime[extname(path)];
  if(next&&type&&/^\/[a-zA-Z0-9_./-]+$/.test(path)&&!path.includes('..')){
    try{
      const asset=readFileSync('out'+path);
      return res.writeHead(200,{'Content-Type':type}).end(asset);
    }catch{}
  }
  res.writeHead(404).end();
});

async function run(browser,width,height){
  const origin='http://127.0.0.1:'+server.address().port;
  const mobile=width<=1020;
  const context=await browser.newContext({viewport:{width,height},locale:'zh-TW',isMobile:mobile,hasTouch:mobile});
  const page=await context.newPage();
  page.setDefaultTimeout(8500);
  const errors=[];
  page.on('pageerror',e=>errors.push(e.message));
  await page.route('**/*',r=>r.request().url().startsWith(origin+'/')?r.continue():r.abort());
  const $=s=>page.locator(s);
  const button=(name,root=page)=>root.getByRole('button',{name,exact:true});
  const inspect=async(label,capture=false)=>{
    await page.evaluate(()=>document.fonts.ready);
    const dims=await page.evaluate(()=>[document.documentElement.clientWidth,document.documentElement.scrollWidth]);
    assert.ok(dims[1]<=dims[0]+1,width+' '+label+' document overflow '+dims);
    const overflow=await $('.wp-desk:visible,.wp-card:visible,.wp-periods:visible,.wp-fields:visible,.live-nav:visible,.pf-page:visible,.wq-map:visible')
      .evaluateAll(items=>items.filter(e=>e.clientWidth&&e.scrollWidth>e.clientWidth+2).map(e=>[e.className,e.clientWidth,e.scrollWidth]));
    assert.deepEqual(overflow,[],width+' '+label+' overflow '+JSON.stringify(overflow));
    assert.deepEqual(errors,[]);
    if(capture)await page.screenshot({path:'scratchpad/v27-'+width+'-'+label+'.png',animations:'disabled'});
  };
  const goto=async(path,ready)=>{
    await page.evaluate(value=>location.hash=value,path);
    await $(ready).first().waitFor();
  };
  const more=async path=>{
    if(mobile)await button('更多').click();
    await $((mobile?'.more-destinations':'.desk-tabs')+' a[href="#'+path+'"]').click();
  };
  try{
    await page.goto(origin+'/#overview',{waitUntil:'domcontentloaded'});
    await $('.wq-map').waitFor();
    await $('.wq-health summary').click();
    await inspect('overview');
    const map=$('.wq-map');
    for(const term of ['短期','中期','長期']){
      await button(term+'預測',map).click();
      await $('input[aria-label="熱力圖搜尋"]').fill('NOK');
      await map.locator('p').filter({hasText:/共 [1-9]/}).first().waitFor();
      await inspect('heatmap-'+term);
    }
    await button('產業漲跌',map).click();
    await map.getByText(/目前無有效的單日行情/).waitFor();
    await goto('signals','#signals.wp-desk article');
    await inspect('signals',true);
    await $('input[aria-label="篩選計畫"]').fill('NOK');
    const card=$('#signals article').filter({hasText:'NOK'}).first();
    await card.waitFor();
    await card.getByRole('button',{name:'收藏 NOK',exact:true}).click();
    await button('加入追蹤',card).click();
    await button('已追蹤',card).waitFor();
    await $('#signals a[href="#tracking/short"]').click();
    await $('#tracking.wp-desk article').filter({hasText:'NOK'}).waitFor();
    await inspect('tracking');
    await $('#tracking a[href="#tracking/long"]').click();
    await $('#tracking .wp-empty').waitFor();
    await more('favorites');
    const fav=$('#favorites article').filter({hasText:'NOK'}).first();
    await fav.waitFor();
    await inspect('favorites',true);
    await fav.locator('a[href="#analysis/NOK/medium"]').click();
    await $('#hv-medium[aria-selected=true]').waitFor();
    await $('.wa-pin[aria-pressed=true]').filter({hasText:'NOK'}).waitFor();
    await $('#hv-long').click();
    await $('#hv-long[aria-selected=true]').waitFor();
    assert.equal(new URL(page.url()).hash,'#analysis/NOK/long');
    const stockSearch=$('.wz-dir-input input');
    await stockSearch.fill('CRWV');
    await stockSearch.press('Enter');
    await $('.hv-company h2').filter({hasText:'CRWV'}).waitFor();
    assert.equal(new URL(page.url()).hash,'#analysis');
    await $('.live-nav a[href="#alerts"]').click();
    await button('有新預測').click();
    await button('取消提醒').waitFor();
    await inspect('alerts');
    await goto('portfolio','#portfolio.wp-desk');
    await button('＋ 新增成交').click();
    const dialog=$('dialog[open]');
    const query=dialog.getByRole('combobox',{name:'股票代號或公司名稱'});
    await query.fill('NOK');
    await query.press('Enter');
    await dialog.getByText('已選擇 NOK').waitFor();
    await dialog.locator('input[name="quantity"]').fill('3.5');
    await dialog.locator('input[name="price"]').fill('20');
    await dialog.locator('input[name="fee"]').fill('1');
    await inspect('new-trade',true);
    await button('儲存成交').click();
    await $('.wp-totals dd').first().getByText('$71.00').waitFor();
    await page.reload({waitUntil:'domcontentloaded'});
    await $('#portfolio article').filter({hasText:'NOK'}).waitFor();
    await inspect('portfolio',true);
    await button('編輯').click();
    await dialog.locator('input[name="quantity"]').fill('4');
    await button('儲存成交').click();
    await $('.wp-totals dd').first().getByText('$81.00').waitFor();
    await $('#portfolio a[href="#portfolio/sim"]').click();
    await $('.wm-switch').waitFor();
    assert.equal(await $('#portfolio.wp-desk').count(),0);
    await inspect('demo-portfolio');
    await $('.wm-switch a[href="#demo"]').click();
    await $('#demo.wp-desk').waitFor();
    await inspect('demo');
    await $('#demo a[href="#signals/sim"]').click();
    await $('#signals.plan-workspace').waitFor();
    assert.equal(await $('#signals.wp-desk').count(),0);
    await inspect('demo-signals');
    await goto('portfolio','#portfolio.wp-desk');
    await $('.wp-totals dd').first().getByText('$81.00').waitFor();
    await button('＋ 新增成交').click();
    await query.fill('NOK');
    await query.press('Enter');
    await dialog.locator('select[name="side"]').selectOption('sell');
    await dialog.locator('input[name="quantity"]').fill('5');
    await dialog.locator('input[name="price"]').fill('25');
    await button('儲存成交').click();
    await dialog.getByRole('alert').filter({hasText:'超過當時持股'}).waitFor();
    await dialog.locator('input[name="quantity"]').fill('2');
    await button('儲存成交').click();
    await $('.wp-totals dd').last().getByText('$9.50').waitFor();
    await button('刪除',$('#portfolio .wp-line').filter({hasText:'賣出'})).click();
    await button('確認刪除').click();
    await button('刪除').click();
    await button('確認刪除').click();
    await $('#portfolio .wp-empty').waitFor();
    await more('performance');
    await $('.pf-curve').waitFor();
    for(const index of [0,1,2]){
      const group=$('.pf-page [aria-label="績效期間"] button');
      await group.nth(index).click();
      await group.nth(index).and($('[aria-pressed=true]')).waitFor();
      await button('波段計畫',$('.pf-page [aria-label="績效策略"]')).click();
      for(const key of ['淨值','月末回撤','滾動 12 個月']){
        await button(key,$('.pf-curve')).click();
        const curves=await $('.pf-plot polyline').evaluateAll(items=>items.map(e=>e.getAttribute('points')));
        assert.equal(curves.length,4);
        assert.doesNotMatch(curves.join(''),/NaN|Infinity/);
      }
      await $('.pf-curve input[type=range]').press('Home');
      await inspect('performance-'+index,index===0);
    }
    await goto('alerts','#alerts.wp-desk');
    await button('取消提醒').click();
    await $('#alerts h2').filter({hasText:/全部 0 則/}).waitFor();
    await inspect('done');
    console.log('PASS '+width+'×'+height+' '+(next?'Next':'Pages')+' overview, four heatmap views, real/demo routes, plans, favorites, alerts, ledger, performance');
  }catch(error){
    await page.screenshot({path:'scratchpad/v27-'+width+'-error.png'});
    console.error(width,page.url(),errors);
    throw error;
  }finally{await context.close()}
}
async function main(){
  mkdirSync('scratchpad',{recursive:true});
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const browser=await chromium.launch({channel:'chrome',headless:true});
  try{for(const [w,h] of [[1440,1000],[1024,768],[390,844],[320,740]])await run(browser,w,h)}
  finally{await browser.close()}
}
main().catch(error=>{console.error(error);process.exitCode=1}).finally(()=>server.close());
