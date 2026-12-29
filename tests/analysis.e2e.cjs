// Exercise GitHub Pages or the Next.js static export. Block upstream services to test
// offline analysis and to avoid sending the acceptance run's searches to providers.
const {chromium}=require('playwright-core');
const {createServer}=require('node:http');
const {readFileSync,mkdirSync}=require('node:fs');
const {extname}=require('node:path');
const {pathToFileURL}=require('node:url');
const assert=require('node:assert/strict');
const next=process.argv.includes('--next');
const html=readFileSync(next?'out/index.html':'docs/index.html');
const types={'.js':'text/javascript','.css':'text/css','.woff2':'font/woff2','.svg':'image/svg+xml',
  '.png':'image/png','.webmanifest':'application/manifest+json'};
const server=createServer((req,res)=>{
  const path=new URL(req.url,'http://127.0.0.1').pathname;
  if (path!=='/') {
    const type=types[extname(path)];
    if (next && type && /^\/[a-zA-Z0-9_./-]+$/.test(path) && !path.includes('..')) {
      try {
        const content=readFileSync('out'+path);
        res.writeHead(200,{'Content-Type':type});
        res.end(content);
        return;
      } catch {}
    }
    res.writeHead(404).end();
    return;
  }
  res.writeHead(200,{'Content-Type':'text/html;charset=utf-8'});
  res.end(html);
});
async function run(){
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const url='http://127.0.0.1:'+server.address().port;
  const b=await chromium.launch({channel:'chrome',headless:true});
  try{
    for(const [name,width,height] of [['desktop',1440,1080],['mobile',390,844],['compact',320,740]]){
      const context=await b.newContext({viewport:{width,height},isMobile:width<500,hasTouch:width<500,locale:'zh-TW',deviceScaleFactor:1});
      const p=await context.newPage();
      p.setDefaultTimeout(5500);
      const errors=[],requests=[];
      p.on('pageerror',e=>errors.push(e.message));
      await p.route('**/*',r=>{
        const u=r.request().url();
        if(u.startsWith(url+'/')||u.startsWith('file:'))return r.continue();
        requests.push(u);return r.abort();
      });
      const sel=q=>p.locator(q);
      const button=(label)=>p.getByRole('button',{name:label,exact:true});
      const ensure=async(state)=>{
        const dims=await p.evaluate(()=>[document.documentElement.clientWidth,document.documentElement.scrollWidth]);
        assert.ok(dims[1]<=dims[0]+1,name+' '+state+' overflow '+dims);
        const overflow=await p.locator('.hv-panel,.wa-actions,.wa-editor,.wa-shortcuts,.hv-meta,.hv-factor,.wm-trends,.wm-sectors,.wm-range,.wm-etfs').evaluateAll(els=>els.filter(e=>e.scrollWidth>e.clientWidth+2).map(e=>[e.className,e.clientWidth,e.scrollWidth]));
        assert.deepEqual(overflow,[],name+' '+state+' '+JSON.stringify(overflow));
        assert.deepEqual(errors,[]);
      };
      const capture=async suffix=>p.screenshot({path:'scratchpad/'+(next?'next-':'')+name+suffix+'.png',animations:'disabled'});
      const search=sel('.wz-dir-input input');
      const change=async q=>{await search.fill(q);await search.press('Enter')};
      const tab=key=>sel('#hv-'+key).click();
      async function overview(href, suffix){
        const start=requests.length;
        await p.goto(href,{waitUntil:'domcontentloaded'});
        const chart=sel('.wm-trend-chart svg,svg.wm-trend-chart').first();
        await chart.waitFor();
        await p.evaluate(()=>document.fonts.ready);
        assert.match(await sel('.wm-archive').innerText(),/2026-12-18/);
        assert.equal(await sel('.wm-sectors button').count(),11);
        assert.equal(await sel('.wm-range button').count(),3);
        const lines=()=>chart.locator('path,polyline').evaluateAll(els=>
          els.map(e=>e.getAttribute('d')||e.getAttribute('points')).join('|'));
        const initial=await lines();
        assert.ok(initial.length>0 && !/NaN|Infinity/.test(initial));
        await ensure('market overview');
        await sel('.wm-trends').evaluate(el=>{
          const panel=el.closest('article')||el;
          const top=panel.getBoundingClientRect().top+scrollY;
          window.scrollTo({top:top-document.querySelector('.global-nav').offsetHeight-6,behavior:'instant'});
        });
        await capture(suffix);
        const range=n=>sel('.wm-range button').filter({hasText:new RegExp('^'+n+'\\s*日$')}).click();
        await range(5);
        const week=await lines();
        assert.notEqual(week,initial);
        await range(63);
        const quarter=await lines();
        assert.notEqual(quarter,week);
        assert.notEqual(quarter,initial);
        await range(20);
        assert.equal(await lines(),initial);
        const slider=sel('.wm-plot input');
        await slider.press('Home');
        assert.equal(await slider.inputValue(),'0');
        assert.match(await sel('.wm-selected').innerText(),/0\.00%/);
        await slider.press('End');
        assert.equal(await slider.inputValue(),'20');
        const selected=sel('.wm-selected');
        const sector=(await selected.innerText()).includes('資訊科技')?'能源':'資訊科技';
        await sel('.wm-sectors button').filter({hasText:sector}).click();
        assert.ok((await selected.innerText()).includes(sector));
        assert.match(await selected.innerText(),/%/);
        assert.notEqual(await lines(),initial);
        assert.ok(!requests.slice(start).some(u=>u.includes('technical-analysis')));
        assert.equal(await sel('.wm-ticker-tape iframe').count(),1);
        const etfs=sel('details.wm-etfs');
        await etfs.locator('summary').click();
        const links=etfs.locator('a[href*="/chart/?symbol="]');
        await links.first().waitFor();
        const symbols=await links.evaluateAll(els=>els.map(e=>new URL(e.href).searchParams.get('symbol')));
        assert.equal(new Set(symbols).size,16);
        assert.ok(symbols.includes('AMEX:SPY') && symbols.includes('AMEX:XLK'));
        const frame=new URL(await etfs.locator('iframe').getAttribute('src'));
        assert.equal(frame.pathname,'/embed-widget/market-overview/');
        if(href.startsWith('file:'))assert.ok(!('page-uri' in JSON.parse(decodeURIComponent(frame.hash.slice(1)))));
        assert.doesNotMatch(await sel('body').innerText(),/連線後可開啟行情/);
        await ensure('ETF links');
      }
      try{
        if(!next)await overview(pathToFileURL('docs/index.html').href+'#overview','-file-trends');
        await overview(url+'/#overview','-trends');
        await p.goto(url+'/#analysis',{waitUntil:'domcontentloaded'});
        await sel('.hv-number').waitFor();
        await p.evaluate(()=>document.fonts.ready);
        await ensure('NOK');
        await capture('');
        assert.equal(await sel('.wm-chart iframe').count(),0);
        await Promise.all([
          p.waitForRequest(r=>r.url().includes('advanced-chart')),
          sel('.wm-chart summary').click(),
        ]);
        await sel('.wm-chart iframe').waitFor({state:'attached'});
        await sel('.wm-chart summary').click();
        assert.equal(await sel('.hv-company h2').innerText(),'NOK');
        await button('收藏 NOK').click();
        await change('CRWV');
        assert.equal(await sel('.hv-company h2').innerText(),'CRWV');
        await tab('medium');
        await sel('.hv-evidence summary').click();
        assert.equal(await sel('.hv-factor').count(),10);
        await sel('.hv-validation summary').click();
        const table=sel('.hv-backtest tbody');
        const ten=await table.innerText();
        await sel('.hv-test-head button').last().click();
        assert.notEqual(await table.innerText(),ten);
        await sel('.hv-test-head button').first().click();
        assert.equal(await table.innerText(),ten);
        await ensure('CRWV evidence and performance');
        await sel('.hv-backtest').scrollIntoViewIfNeeded();
        await capture('-backtest');
        await tab('long');
        await sel('.hv-meta select').selectOption({index:1});
        assert.equal(await sel('.hv-meta select').inputValue(),'2026-11-30');
        await change('NOK');
        assert.equal(await sel('.hv-meta select').inputValue(),'2026-11-30');
        await change('CRWV');
        await ensure('historical');
        await button('回到最新快照').click();
        await sel('.wa-actions button').nth(0).click();
        await ensure('reminder');
        await button('設定新預測提醒').click();
        await sel('.wa-actions button').nth(1).click();
        await ensure('plan');
        await capture('-plan');
        await button('加入本機追蹤').click();
        await p.reload({waitUntil:'domcontentloaded'});
        await sel('.hv-number').waitFor();
        assert.equal(await sel('.hv-company h2').innerText(),'CRWV');
        await sel('.wa-actions button').nth(2).click();
        assert.equal(await sel('.wa-record').count(),2);
        await ensure('tracking');
        // Start the same local rule at the preceding real snapshot. No
        // forecast or quote is changed to manufacture a notification.
        await p.evaluate(()=>{
          const key='wzy:analysis:tools:v1';
          const state=JSON.parse(localStorage.getItem(key));
          state.reminders[0].after='2026-11-30';
          localStorage.setItem(key,JSON.stringify(state));
        });
        await p.reload({waitUntil:'domcontentloaded'});
        await sel('.wa-actions strong').waitFor();
        await sel('.wa-actions button').nth(2).click();
        await button('標為已讀').click();
        assert.match(await sel('.wa-record').first().innerText(),/已讀至 2026-12-18/);
        assert.equal(await sel('.wa-actions strong').count(),0);
        await button('取消提醒').click();
        await button('取消追蹤').click();
        await button('關閉視窗').click();
        await p.getByRole('group',{name:'收藏股票'}).getByRole('button',{name:'NOK'}).click();
        await button('取消收藏 NOK').click();
        await change('輝達');
        await tab('short');
        await sel('.hv-legacy').first().waitFor();
        assert.match(await sel('.hv-projection').innerText(),/41 項特徵/);
        await ensure('original AS15 and shadow model');
        await change('BRK-B');
        assert.equal(await sel('.hv-company h2').innerText(),'BRK.B');
        for(const [former,current] of [['SATS','ECHO'],['PSTG','P']]){
          await change(former);
          assert.equal(await sel('.hv-company h2').innerText(),current);
          assert.ok((await sel('.wm-live').innerText()).includes('原代號 '+former));
        }
        await change('VYLR');
        await tab('long');
        await sel('.hv-missing').waitFor();
        assert.equal(await sel('.hv-number').count(),0);
        await search.fill('NOT_A_TICKER_888');
        assert.match(await sel('.wz-dir-count').innerText(),/找不到/);
        await search.press('Escape');
        await ensure('missing');
        await button('清除紀錄').click();
        await sel('a[href="#analysis/sim"]').first().click();
        await sel('.wm-switch').waitFor();
        await sel('.wm-switch a[href="#analysis"]').click();
        await sel('.hv-panel').waitFor();
        assert.ok(!requests.some(u=>u.includes('technical-analysis')));
        assert.ok(requests.some(u=>u.includes('advanced-chart')));
        assert.deepEqual(errors,[]);
        console.log('PASS',next?'Next':'Pages',name,width,height,b.version());
      }catch(e){
        await capture('-issue');
        console.log('ERROR',name,errors,await p.locator('body').innerText().then(t=>t.slice(0,840)));
        console.error(e);process.exitCode=1;
      }finally{await context.close()}
    }
  } finally {await b.close()}
}
mkdirSync('scratchpad',{recursive:true});
run().catch(e=>{console.error(e);process.exitCode=1}).finally(()=>server.close());
