// Read-only cutover checks for the XNYS session of 2026-12-29.
// Run from the release branch root. No service tokens or user profile.
'use strict';
const {resolve}=require('node:path');
const {appendFileSync}=require('node:fs');
const {createHash}=require('node:crypto');
const {isDeepStrictEqual:equal}=require('node:util');
const {chromium}=require('playwright-core');
const {contracts,validateMarket,validateModel,validateHealth,watchMarket}=require(resolve('scripts/acceptance.cjs'));
const {series}=require(resolve('lib/market-trends.json'));
const registry=require(resolve('lib/model-registry.json'));
const previous='2026-12-28', target='2026-12-29', next='2026-12-30';
const site='https://cy3006121.github.io/WzyTrade/#overview';
const before='b91fe3ca14779319ad0e82b808ffbd5abbe70ffb94d64bb0c68f2ce301029769';
const after='09b896f76ba3f5c7d34563e3521e7295563a8f06afd0527583cc679031e0817d';
const sectors=series.slice(2), terms=['short','medium','long'], minute=60000;
const etfs=['AMEX:SPY','NASDAQ:QQQ','AMEX:DIA','AMEX:IWM','NASDAQ:SOXX',...sectors.map(s=>'AMEX:'+s.id)];
const norm=s=>s.replace(/\s+/gu,'');
const pct=n=>(n>0?'+':'')+n.toFixed(2)+'%';
const score=n=>(n>0?'+':n<0?'−':'')+Math.abs(n).toFixed(n&&Math.abs(n)<.005?4:2);
class Failure extends Error {}
function check(pass,message){if(!pass)throw new Failure(message)}
function note(line){
  console.log(line);
  if(process.env.GITHUB_STEP_SUMMARY)appendFileSync(process.env.GITHUB_STEP_SUMMARY,line+'\n\n');
}

function windowFor(api,mode,now){
  check(['preflight','gate','after','close'].includes(mode),'未知驗收模式');
  const day=api.sessionTimes(target);
  check(day&&api.preceding(target)===previous&&api.preceding(next)===target,'交易日曆不符');
  const upgraded=mode==='after'||mode==='close';
  const watching=mode==='gate'||mode==='after';
  if(mode==='gate'||mode==='after'){
    const end=day.close;
    check(now>=Date.parse('2026-12-29T15:00:00Z')&&now<end,'不在指定盤中驗收時段');
    return {mode,market:target,settled:previous,upgraded,watching,deadline:Math.min(now+42*minute,end)};
  }
  if(mode==='close'){
    check(now>=day.close+45*minute&&now<api.sessionTimes(next).open,'尚未達當日收盤發布時段，或已跨入下個交易時段');
    return {mode,market:target,settled:target,upgraded,watching};
  }
  const local=api.clock(now);
  check(local.expected===previous,'預檢須使用 12/28 已結算資料');
  return {mode,market:local.trading,settled:previous,upgraded,watching};
}

async function verifyOverview(api,page,tape,w,tradeWarning=false) {
  const {groups,asOf,updatedAt}=tape, all=groups.all;
  const stamp=api.marketDay(Date.parse(updatedAt))+' '+api.marketTime(updatedAt)+' ET';
  await page.locator('.wm-breadth small').filter({hasText:stamp}).waitFor({timeout:12000});
  const screen=norm(await page.locator('.wm-breadth').innerText());
  for(const item of [asOf,'617/617檔',pct(all.changePct),'上漲'+all.up,'下跌'+all.down,'持平'+all.flat,
    '最早一筆'+api.marketTime(all.at),'彙整於'+stamp])
    check(screen.includes(norm(item)),'市場概況家數、漲跌或時間不符');
  if(w.watching)check(screen.includes('盤中'),'盤中狀態未更新');
  if(w.mode==='close')check(screen.includes(api.clock().state),'收盤狀態不符');
  check(!/連線失敗|行情發布延遲|連續多輪行情未變/.test(screen)&&(tradeWarning||!screen.includes('更新延遲')),'行情延遲或中斷');
  check((await page.locator('.wm-industry h4').innerText()).includes(asOf),'產業日期不符');
  const buttons=(await page.locator('.wm-sectors button').allTextContents()).map(norm);
  const expected=sectors.toSorted((a,b)=>groups[b.id].changePct-groups[a.id].changePct)
    .map(s=>norm(s.name+pct(groups[s.id].changePct)));
  check(equal(buttons,expected),'11 個產業排序或漲跌不符');
  const session=norm(await page.locator('.wm-session').innerText());
  check([asOf,'617/617',pct(all.changePct)].every(v=>session.includes(v)),'走勢圖未同步更新');
  if(w.upgraded){
    const map=(await page.locator('.wq-grid button').allTextContents()).map(norm);
    check(equal(map,sectors.map(s=>norm(s.name+pct(groups[s.id].changePct)+s.total+'/'+s.total+'檔'))),'熱力圖未同步更新');
  }
  check(await page.evaluate(()=>[document.documentElement,...document.querySelectorAll(
    '.wm-breadth,.wm-sectors,.wm-archive,.wm-comparison,.wq-grid')].every(n=>n.scrollWidth<=n.clientWidth+1)),'畫面超寬');
}

async function verifyTrends(page,trends,settled){
  check(trends.series.length===13&&trends.dates.at(-1)===settled,'13 組歷史走勢或日期不符');
  const checkCurve=async row=>{
    const values=row.values;
    const change=pct(100*(values.at(-1)/values.at(-21)-1));
    check(await page.locator('.wm-legend time').innerText()===settled&&
      await page.locator('.wm-selected b').innerText()===change,'20 日走勢未同步');
    check(await page.locator('.wm-plot svg polyline').evaluateAll(lines=>
      lines.length===2&&lines.every(line=>line.points.length===21)),'走勢圖資料點不足');
  };
  await checkCurve(trends.series[1]);
  for(const row of trends.series.slice(2)){
    const starts=new RegExp('^\\s*'+row.name);
    await page.locator('.wm-sectors button').filter({hasText:starts}).click();
    await page.locator('.wm-selected').filter({hasText:starts}).waitFor();
    await checkCurve(row);
  }
  await page.locator('.wm-compare-head button').click();
}

async function verifyAnalysis(page,model,shown){
  await page.locator('.wm-foot a[href="#analysis"]').first().click();
  await page.waitForFunction(date=>document.querySelector('.hv-meta select')?.value===date,model.asOf);
  for(const symbol of ['NOK','CRWV']){
    const search=page.locator('.wz-dir-input input');
    await search.fill(symbol);
    await search.press('Enter');
    await page.locator('.hv-company h2').filter({hasText:symbol}).waitFor();
    for(const [i,key] of terms.entries()){
      const tab=page.locator('#hv-'+key);
      await tab.click();
      check(await tab.getAttribute('aria-selected')==='true'&&norm(await tab.locator('small').innerText())==='有效'+shown[i]+'檔','個股頁期間或家數不符');
      const row=model.horizons[key].rows[symbol]?.[0];
      if(row)check((await page.locator('.hv-number strong').innerText())===score(row.prediction),'預測值不符');
      else await page.locator('.hv-missing').waitFor();
      check(await page.locator('.hv-meta select').inputValue()===model.asOf,'分析頁回退舊日期');
      check(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),'個股分析超寬');
    }
  }
}

async function verifyArchive(api,page,read,raw,lean,w){
  const manifest=await read('manifest');
  const history=api.historyPaths(manifest,next);
  const head=manifest.entries.at(-1);
  check(history[0]?.asOf===target&&head.asOf===target&&head.revision===raw.revision&&
    head.publishedAt===raw.publishedAt,'封存索引與正式版不符');
  check(equal(raw.version,lean.version)&&equal(raw.sessions,lean.sessions)&&
    terms.every(k=>raw.version.trainedThrough[k]===registry[k].trainedThrough),'模型摘要或標籤截止日期不一致');
  const url=api.closeUrl.replace('close.json','history/'+target+'/r'+head.revision+'.json');
  const archive=await page.request.get(url,{maxRedirects:0,timeout:20000});
  check(archive.ok()&&equal(await archive.json(),raw),'不可覆寫封存與當日推論不一致');
  if(head.revision>1){
    const first=await page.request.get(history[0].url,{maxRedirects:0,timeout:20000});
    check(first.ok(),'首版預測檔缺失');
    const v1=api.parseClose(await first.json());
    check(v1.asOf===target&&v1.revision===1&&v1.publishedAt===history[0].publishedAt,'首版預測日期不符');
  }
  const report=api.parseForward(await read('forward'));
  check(report.asOf===w.settled,'樣本外結算日期不符');
  for(let i=0;i<3;i++){
    await page.locator('[aria-label="績效期間"] button').nth(i).click();
    await page.locator('.pf-card').filter({hasText:'結算至 '+w.settled}).waitFor();
  }
  return report;
}

async function scan(api,w,width,height) {
  let stage='啟動瀏覽器', browser;
  try{
    browser=await chromium.launch({channel:'chrome',headless:true});
    const context=await browser.newContext({viewport:{width,height},locale:'zh-TW',isMobile:width<500,hasTouch:width<500});
    const page=await context.newPage();
    page.setDefaultTimeout(25000);
    const urls={market:api.marketUrl,daily:api.snapshotUrl,close:api.closeUrl,
      lean:api.publicResource('trends.json'),health:api.publicResource('health.json'),
      manifest:api.publicResource('manifest.json'),forward:api.publicResource('forward.json')};
    const responses=new Map();
    const matches=(r,key)=>r.request().method()==='GET'&&r.url()===urls[key];
    let errors=0,navigations=0;
    page.on('pageerror',()=>errors++);
    page.on('framenavigated',f=>{if(f===page.mainFrame())navigations++});
    page.on('response',r=>{for(const key in urls)if(matches(r,key))responses.set(key,r)});
    const read=async key=>{
      const r=responses.get(key)??await page.waitForResponse(r=>matches(r,key));
      check(r.ok(),key+' 公開檔讀取失敗');
      return r.json();
    };
    stage='正式站版本';
    const response=await page.goto(site,{waitUntil:'domcontentloaded'});
    check(response?.ok()&&page.url()===site,'正式站未載入');
    const digest=createHash('sha256').update(await response.body()).digest('hex');
    check(digest===(w.upgraded?after:before),'Pages HTML SHA-256 不符');
    const baseline=navigations;
    stage='盤後統計';
    const [summary]=api.parseDailyDocument(await read('daily'));
    check(summary.day===w.settled&&summary.covered===617,'盤後統計日期或家數不符');
    await page.locator('.wm-summary .as-top .wm-status').filter({hasText:'已核對正式版'}).waitFor();
    const cells=await page.locator('.wm-grid strong').allTextContents();
    check(equal(cells.map(v=>parseInt(v,10)),[summary.covered,summary.passed,summary.plans,summary.entries,summary.closed]),'盤後統計畫面不符');
    stage='走勢與 ETF';
    await page.locator('.wm-archive').filter({hasText:w.settled}).waitFor();
    const lean=w.mode==='close'?api.parseLean(await read('lean')):null;
    const data=lean??api.parseClose(await read('close'));
    check(data.asOf===w.settled,'收盤檔案日期不符');
    const frame=new URL(await page.locator('.wm-ticker-tape iframe').getAttribute('src'));
    check(frame.origin==='https://www.tradingview-widget.com'&&frame.pathname==='/embed-widget/ticker-tape/'&&
      equal(JSON.parse(decodeURIComponent(frame.hash.slice(1))).symbols.map(s=>s.proName),etfs),'16 檔 ETF 外部圖表設定不符');

    stage='盤中與產業統計';
    let last,prior;
    for(;;){
      const rawMarket=await read('market'),now=Date.now();
      const input={...w,mode:w.mode==='after'?'watch':w.mode==='close'?'close':'smoke'};
      const state=w.watching?watchMarket(api,rawMarket,input,now,prior,w.mode==='gate'):null;
      const tape=state?.tape??validateMarket(api,rawMarket,input,now);
      await verifyOverview(api,page,tape,w,state?.tradeWarning);
      check(!errors&&page.url()===site&&navigations===baseline,'概況頁重載或發生錯誤');
      const {up,down,flat}=tape.groups.all;
      if(!state?.duplicate)note(width+' px · '+tape.asOf+' · '+tape.updatedAt+' · 617/617 · 上漲 '+up+' 下跌 '+down+' 持平 '+flat+' · 11/11 · 異動產業 '+(state?.changed??0)+' · '+(state&&!state.eligible?'成交過期，重新累計':'連續更新 '+(state?.streak??0))+' · 最早成交 '+tape.groups.all.at);
      last=tape; prior=state;
      if(!state||state.streak>=2)break;
      const remaining=w.deadline-Date.now();
      check(remaining>0,'未觀察到兩次連續更新');
      stage='等待概況頁自動輪詢';
      await page.waitForResponse(r=>matches(r,'market'),{timeout:Math.min(remaining,95000)});
      stage='盤中與產業統計';
    }
    stage='歷史走勢互動';
    await verifyTrends(page,data.trends,w.settled);
    check(!errors&&navigations===baseline&&page.url()===site,'驗收期間發生錯誤或重新載入');
    let health;
    if(w.upgraded){
      stage='健康狀態';
      const rawHealth=await read('health');
      health=api.parseHealth(rawHealth);
      check(health.market?.asOf===target&&health.market.status==='ok'&&
        Date.parse(health.market.checkedAt)>=Date.parse(last.updatedAt)-minute,'市場作業失敗、降級或過期');
      if(w.mode==='close')validateHealth(api,rawHealth,w,last);
      await page.locator('.wq-health > summary').click();
      await page.locator('.wq-health dl').filter({hasText:'行情作業'}).waitFor();
      const lines=(await page.locator('.wq-health dd').allTextContents()).map(norm);
      const counts=lean?.counts??Object.fromEntries(terms.map(k=>[k,data.horizons[k].count]));
      check(terms.every((key,i)=>lines[i]===w.settled+'·'+counts[key]+'檔')&&
        lines[3]===w.settled&&lines[4]?.startsWith(target)&&
        (w.mode!=='close'||lines[5]?.startsWith(target)),'資料品質面板日期或有效數不符');
      if(w.mode==='close'){
        await page.locator('.wq-health .wq-link').click();
        await page.locator('.pf-page').waitFor();
      }
    }
    stage='三期模型';
    const raw=await read('close');
    const counts=validateModel(api,raw,lean,{...w,mode:w.mode==='close'?'close':'smoke'});
    const model=api.parseClose(raw);
    const original=terms.map(k=>raw.horizons[k].count);
    if(w.mode!=='close')check(equal(counts,[616,613,612]),'前次已驗證收盤結果變更');
    if(w.mode==='close'){
      stage='版本、封存與前瞻結算';
      const report=await verifyArchive(api,page,read,raw,lean,w);
      if(width===1440)note(require(resolve('scripts/acceptance.cjs')).forwardSummary(report));
      note(width+' px · '+model.version.model+' r'+model.revision+' · 前瞻已到期 '+terms.map(k=>report.periods[k].n).join('/')+' · 收盤狀態 '+health.close.status);
      await page.locator('a[href="#overview"]:visible').first().click();
      await page.locator('.wm-archive').filter({hasText:w.settled}).waitFor();
    }
    stage='個股分析';
    await verifyAnalysis(page,model,w.upgraded?counts:original);
    check(!errors,'個股頁執行錯誤');
    if(w.watching)check(Date.now()<w.deadline,'已錯過盤中驗收時窗');
    note(width+' px · 走勢與 ETF、盤後統計、NOK 及 CRWV 三期模型 '+w.settled+' 已核對 · 有效 '+counts.join('/')+' · HTML '+digest.slice(0,12));
    return {counts,digest};
  }catch(e){
    throw new Failure(width+' px · '+stage+' · '+(e instanceof Failure?e.message:'公開檔、網路或畫面核對失敗'));
  }finally{if(browser)await browser.close()}
}

async function main(){
  const mode=process.argv[2]?.replace(/^--/,'');
  const api=await contracts();
  const w=windowFor(api,mode,Date.now());
  const checks=await Promise.allSettled([[1440,1080],[390,844]].map(([width,height])=>scan(api,w,width,height)));
  for(const c of checks)if(c.status==='rejected')throw c.reason;
  check(equal(checks[0].value,checks[1].value),'桌面與手機模型結果或頁面版本不一致');
  if(w.watching)check(Date.now()<w.deadline,'驗收截止時間已過');
  if(mode==='close'){
    const {report}=await import(require('node:url').pathToFileURL(resolve('scripts/plan-report.mjs')).href);
    const plans=await report(api,w.settled);
    note(plans.text);
    if(plans.warning)note('⚠️ P1 附表有資料待核對。');
  }
  note('PASS '+mode+' · '+(w.watching?'兩個畫面各有三筆完整發布、連續兩次變動且未重載':w.mode==='close'?'已核對當日收盤、推論、封存與結算':'僅為相容性預檢，未驗收盤中更新'));
}
module.exports={windowFor};
if(require.main===module)main().catch(e=>{
  process.exitCode=1;
  note('FAIL '+(e instanceof Failure?e.message:'執行環境或公開資料合約無法載入'));
});
