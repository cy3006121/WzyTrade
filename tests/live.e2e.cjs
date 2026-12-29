// Opt-in, requires a network connection and published, real data. Operates on
// the candidate HTML, so the Pages branch does not need to be merged for QA.
const {chromium}=require('playwright-core');
const {createServer}=require('node:http');
const {readFileSync}=require('node:fs');
const {pathToFileURL}=require('node:url');
const assert=require('node:assert/strict');
const html=readFileSync('docs/index.html');
const server=createServer((req,res)=>{res.writeHead(200,{'Content-Type':'text/html; charset=utf-8'});res.end(html)});
async function run(){
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const b=await chromium.launch({channel:'chrome',headless:true});
  try{
    for(const [width,height,file] of [[1440,1080,true],[390,844,false],[320,740,true]]){
      const context=await b.newContext({viewport:{width,height},isMobile:width<500,hasTouch:width<500,locale:'zh-TW'});
      const p=await context.newPage();
      const errors=[];
      p.on('pageerror',e=>errors.push(e.message));
      p.setDefaultTimeout(25000);
      const url=file?pathToFileURL('docs/index.html').href:'http://127.0.0.1:'+server.address().port+'/';
      const responses=['daily','market','close|trends'].map(name=>p.waitForResponse(r=>new RegExp('/('+name+')\\.json$').test(r.url())&&r.status()===200));
      await p.goto(url+'#overview',{waitUntil:'domcontentloaded'});
      const [daily,tape,model]=await Promise.all(responses.map(async r=>(await r).json()));
      assert.ok(tape.groups.all.count>=556);
      assert.ok(model.sessions.length===253);
      assert.doesNotMatch(JSON.stringify([tape,model]),/"(payload|quotes|open|high|low|close|volume|token|api_key|previousClose)":/);
      const fits=()=>p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1);
      await p.locator('.wm-breadth').filter({hasText:tape.asOf}).waitFor();
      await p.locator('.wm-archive').filter({hasText:model.asOf}).waitFor();
      await p.locator('.wm-days').getByRole('button').first().waitFor();
      assert.equal(await p.locator('.wm-sectors button').count(),11);
      assert.equal(await p.locator('.wq-grid button').count(),11);
      await p.locator('.wq-health summary').first().click();
      await p.locator('.wq-health').filter({hasText:model.asOf}).waitFor();
      const verified=await p.locator('.wq-health dd').allTextContents();
      assert.ok(verified.slice(0,3).every(s=>s.includes(model.asOf)&&/\d+ 檔/.test(s)));
      await p.locator('.wq-health summary').first().click();
      assert.ok(await fits());
      await p.screenshot({path:'scratchpad/live-'+width+'.png'});
      await p.locator('.wq-grid button').first().click();
      await p.locator('.wq-stock a').first().waitFor();
      await p.locator('.wq-tools select').selectOption('');
      await p.locator('.wq-tools input').fill('NOK');
      await p.locator('.wq-stock a[href="#analysis/NOK/short"]').waitFor();
      await p.goto(url+'#analysis',{waitUntil:'domcontentloaded'});
      await p.waitForFunction(day=>document.querySelector('.hv-meta select')?.value===day,model.asOf);
      for(const period of ['medium','long','short']){
        await p.locator('#hv-'+period).click();
        const i=['short','medium','long'].indexOf(period);
        assert.ok((await p.locator('#hv-'+period+' small').innerText()).includes(verified[i].split(' · ').at(-1)));
        assert.equal(await p.locator('.hv-meta select').inputValue(),model.asOf);
        assert.ok(await fits());
      }
      await p.locator('.wm-single-quote iframe').waitFor({state:'attached'});
      // Verify cache retention against a genuine outage without manufacturing a response.
      await context.setOffline(true);
      await p.evaluate(()=>window.dispatchEvent(new Event('online')));
      await p.waitForTimeout(500);
      assert.equal(await p.locator('.hv-meta select').inputValue(),model.asOf);
      assert.deepEqual(errors,[]);
      console.log('PASS',file?'file':'http',width,'summary',daily.sessions[0].day,'breadth',tape.asOf,tape.groups.all.count,
        'models',model.asOf,verified.slice(0,3),'index',model.trends.series[1].count);
      await context.close();
    }
  }finally{await b.close()}
}
run().catch(e=>{console.error(e);process.exitCode=1}).finally(()=>server.close());
