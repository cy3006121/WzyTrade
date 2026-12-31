// Read-only production acceptance. Browser checks observe the public UI's
// own requests. The optional P1 summary then reads first releases and daily
// bars. Never log response bodies, browser errors, user data or prices.
const {appendFileSync}=require('node:fs');
const {resolve}=require('node:path');
const {isDeepStrictEqual:equal}=require('node:util');
const {build}=require('esbuild');
const {chromium}=require('playwright-core');
const {series}=require('../lib/market-trends.json');
const registry=require('../lib/model-registry.json');
const {through}=require('../lib/exchange-days.json');
const pageURL='https://cy3006121.github.io/WzyTrade/#overview';
const minute=60_000, sectors=series.slice(2), periods=['short','medium','long'];
const norm=s=>s.replace(/\s+/gu,'');
const pct=v=>(v>0?'+':'')+v.toFixed(2)+'%';

class Failure extends Error {}
function check(test,message) {
  if(!test)throw new Failure(message);
}
function note(line) {
  console.log(line);
  if(process.env.GITHUB_STEP_SUMMARY)appendFileSync(process.env.GITHUB_STEP_SUMMARY,line+'\n\n');
}

// Bundle local typescript in memory to use the exact production schema,
// exchange calendar, early closes and New York DST rules.
async function contracts() {
  const out=await build({bundle:true,platform:'node',format:'esm',write:false,
    stdin:{resolveDir:resolve(__dirname,'../lib'),contents:
      "export * from './session-clock'; export * from './live-feed'; export * from './live-support'; export * from './public-feed'; export * from './performance-gate'; export * from './portfolio-insights'"}});
  return import('data:text/javascript;base64,'+Buffer.from(out.outputFiles[0].contents).toString('base64'));
}

function windowFor(api,mode,now) {
  check(['watch','close','smoke'].includes(mode),'請指定 --watch、--close 或 --smoke');
  const local=api.clock(now);
  check(!local.unknown,'需更新 XNYS 交易日曆');
  if(mode==='smoke')return {mode,market:local.trading,settled:local.expected};

  // Scheduled close normally arrives at 04:17 UTC. On either side of
  // New York midnight, resolve the last exchange date which could actually
  // have closed. Do not turn the next day's pre-market into a future close.
  const beforeOpen=local.session?now<local.session.open:now<Date.parse(local.today+'T15:00Z');
  const day=mode==='close'&&beforeOpen
    ?new Date(Date.parse(local.today)-86400000).toISOString().slice(0,10):local.today;
  if(day<='2026-12-29')return {skip:'保留既有 12 月 29 日驗收'};
  const session=api.sessionTimes(day);
  if(!session)return {skip:day+' 美股休市'};
  if(mode==='watch'){
    check(now>=session.open && now<session.close,'錯過盤中驗收時段，無法驗證連續更新');
    return {mode,market:day,settled:local.prior,deadline:Math.min(now+21*minute,session.close)};
  }
  check(now>=session.close+45*minute,'收盤資料尚未到發布時段');
  return {mode,market:day,settled:day};
}

// Resolve a delayed scheduled check separately from an explicit live test.
// A missed browser window must remain visible in the Actions summary.
function scheduledWindow(api,mode,now){
  const c=api.clock(now);
  check(!c.unknown,'需更新 XNYS 交易日曆');
  if(mode==='watch'){
    const session=c.session;
    if(session&&now>session.close-12*minute)
      return {mode:'evidence',market:session.day};
    if(!session||now<session.open){
      const midnight=Date.parse(c.today+'T12:00Z');
      if(now<midnight){
        const yesterday=new Date(Date.parse(c.today)-86400000).toISOString().slice(0,10);
        if(api.sessionTimes(yesterday))return {mode:'evidence',market:yesterday};
      }
    }
  }
  if(mode==='close'&&c.session&&now>=c.session.open&&now<c.session.close+45*minute){
    // Previous session is still the last complete forecast. Intraday data
    // now refers to a different session. A previous close UI cannot be replayed.
    return {mode:'late-close',market:c.prior,settled:c.prior};
  }
  return windowFor(api,mode,now);
}

async function lateCheck(api,window,now){
  const {market,mode}=window;
  const get=async path=>{
    const u=new URL(path,api.closeUrl);
    const r=await fetch(u,{redirect:'error',cache:'no-store',signal:AbortSignal.timeout(20000)});
    check(r.ok,'未取得 '+market+' 對應的雲端驗收紀錄');
    return r.json();
  };
  if(mode==='evidence'){
    const {evidence}=await import('../backend/live/monitor.mjs');
    const data=await get('checks/'+market+'.json');
    const result=evidence(data,api.sessionTimes(market),now);
    check(result.best>=2&&result.firstPass,'未觀察到兩次連續的完整盤中變化');
    note('⚠️ 錯過盤中瀏覽器時段。僅完成 '+market+' 雲端發布回讀，'+result.valid+'/'+result.samples+
      ' 份合格，首次連續兩輪變動於 '+result.firstPass+'。未驗證畫面自動更新。');
    console.log('::warning::盤中驗收延後，僅核實後端連續更新。');
    return;
  }
  const [raw,lean,health,forward,daily]=await Promise.all([get('close.json'),get('trends.json'),
    get('health.json'),get('forward.json'),fetch(api.snapshotUrl,{redirect:'error',signal:AbortSignal.timeout(20000)}).then(r=>r.json())]);
  const stats=api.parseDailyDocument(daily)[0];
  const status=api.parseHealth(health).close;
  const report=api.parseForward(forward);
  check(stats.day===market&&stats.covered===617&&status?.asOf===market&&status.status!=='failed'&&
    report.asOf===market,'延後的盤後統計或結算不符');
  const counts=validateModel(api,raw,api.parseLean(lean),window);
  note('⚠️ '+market+' 已進入下一盤，僅核對結算與模型檔，未重播前日畫面。三期 '+counts.join('／')+'，狀態 '+status.status);
  note(forwardSummary(report));
  await printPlans(api,market);
  console.log('::warning::盤後驗收延後，前日畫面未驗證。');
}

function validateMarket(api,raw,window,now) {
  const tape=api.parseMarket(raw,now);
  const {asOf,groups,updatedAt,closeAt,quality}=tape;
  const all=groups.all, stamp=Date.parse(updatedAt);
  check(tape.source==='Yahoo Finance'&&asOf===window.market,'行情來源或交易日不符');
  check(sectors.length===11&&Object.keys(raw.groups).length===12,'產業群組數不符');
  check(all.total===617&&all.count===617,'未涵蓋全部 617 檔，已取得 '+all.count+' 檔');
  for(const {id,total} of sectors)check(groups[id].count===total,'產業涵蓋不完整');
  for(const key of ['up','down','flat','count','total'])
    check(sectors.reduce((sum,s)=>sum+groups[s.id][key],0)===all[key],'產業與市場家數不符');
  const weighted=sectors.reduce((sum,s)=>sum+groups[s.id].count*groups[s.id].changePct,0)/617;
  check(Math.abs(weighted-all.changePct)<=.0000011,'產業加權漲跌幅不符');
  if(window.mode!=='smoke'){
    check(quality?.grade==='full'&&!quality.missing.length,'缺少完整行情品質紀錄');
    check(!quality.stale&&!api.marketStatus(tape,now).stale,'交易報價過期或多次未變');
    if(window.mode==='watch')
      check(now<Date.parse(closeAt)&&stamp<Date.parse(closeAt)&&now-stamp<=15*minute,'非最新盤中發布');
    else check(stamp>=Date.parse(closeAt),'缺少當日收盤行情');
  }
  return tape;
}

// Duplicate polls are expected. A timestamp-only update breaks the streak,
// as does an interval outside the backend's 3–8 minute audit window.
function progress(previous,current,streak) {
  if(!previous)return {streak:0,changed:0};
  const elapsed=Date.parse(current.updatedAt)-Date.parse(previous.updatedAt);
  check(elapsed>=0,'行情發布時間倒退');
  if(!elapsed){
    check(equal(previous,current),'相同時間戳的行情互相矛盾');
    return {streak,changed:0};
  }
  const changed=sectors.filter(({id})=>previous.groups[id].changePct!==current.groups[id].changePct).length;
  return {changed,streak:changed&&elapsed>=3*minute&&elapsed<=8*minute?streak+1:0};
}

// A minute poll may return the very same 5-minute publication. Its oldest
// trade can cross the 15-minute boundary while waiting. Never count such a
// poll as a publication or regrade an already observed publication. Still
// reject transport stalls, revisions without a new timestamp and day drift.
// On first sight each publication must have 617 current quotes. A real
// stale batch breaks the streak, and is never counted towards a pass.
function watchMarket(api,raw,window,now,previous,legacy=false) {
  const tape=validateMarket(api,raw,{...window,mode:'smoke'},now);
  const stamp=Date.parse(tape.updatedAt), close=Date.parse(tape.closeAt);
  const status=api.marketStatus(tape,now);
  check(now<window.deadline&&now<close&&stamp<close&&now-stamp<=15*minute&&
    status.state==='盤中'&&!status.outdated,'行情發布過期或已離開盤中驗收時段');
  if(!legacy)check(tape.quality?.grade==='full'&&!tape.quality.missing.length,'缺少完整行情品質紀錄');
  check((tape.quality?.unchangedCycles??0)<2,'行情連續多批未變');
  const duplicate=previous?.tape.updatedAt===tape.updatedAt;
  const state=progress(previous?.tape,tape,previous?.streak??0);
  const eligible=duplicate?previous.eligible:!status.stale&&(legacy||tape.quality.p50Sec<=300);
  const streak=eligible&&previous?.eligible?state.streak:0;
  const observed=!eligible?[]:duplicate?previous.observed:
    [...(streak?previous.observed:[]),tape].slice(-3);
  return {tape,duplicate,eligible,observed,streak,changed:state.changed,oldestSec:Math.ceil(status.age/1000),
    tradeWarning:status.stale};
}

// A live browser pass needs the *same* three good, consecutive batches in
// the independent server readback. An earlier good streak cannot vouch for
// a newer broken one. Only a not-yet-written tail may be retried.
async function verifyObserved(api,observed,health,deadline,read,now=Date.now,
  wait=ms=>new Promise(resolve=>setTimeout(resolve,ms))){
  check(observed?.length===3,'缺少三輪畫面觀察');
  const {evidence}=await import('../backend/live/monitor.mjs');
  const last=observed.at(-1),day=last.asOf,session=api.sessionTimes(day);
  const expires=Math.min(deadline,now()+45_000);
  check(session&&observed.every(t=>t.asOf===day)&&health?.market?.asOf===day&&
    health.market.status==='ok','盤中觀察日期或狀態不符');
  for(let attempt=0;attempt<5;attempt++){
    const remaining=expires-now();
    check(remaining>0,'等候本批雲端回讀逾時');
    const report=await read(attempt,Math.min(remaining,10_000));
    check(now()<expires,'盤中驗收超過時限');
    if(report!==null){
      const result=evidence(report,session,now());
      check(equal(result,report.summary),'雲端回讀統計不符');
      const rows=report.samples;
      if(Date.parse(rows.at(-1).at)>=Date.parse(last.updatedAt)){
        const end=rows.findIndex(r=>r.at===last.updatedAt);
        check(end>=2,'缺少本批或前兩批雲端回讀');
        const samples=rows.slice(end-2,end+1);
        check(samples.every((r,i)=>r.at===observed[i].updatedAt&&r.state==='OK'&&
          equal(r.sectors,sectors.map(({id})=>observed[i].groups[id].changePct)))&&
          samples[2].checkedAt===health.market.checkedAt,'網頁與雲端的三輪行情不符');
        check(evidence({schema:1,asOf:day,samples},session,now()).best===2,'三輪回讀間隔或漲跌變動未達標');
        return samples.map(r=>r.at);
      }
    }
    if(attempt===4)break;
    const ms=1500*2**attempt;
    check(now()+ms<expires,'等候本批雲端回讀逾時');
    await wait(ms);
  }
  throw new Failure('本批雲端行情回讀未發布');
}

async function confirmScreen(api,window,state,health){
  return verifyObserved(api,state.observed,health,window.deadline,async(attempt,timeout)=>{
    const u=new URL('checks/'+window.market+'.json',api.closeUrl);
    u.searchParams.set('batch',String(Date.parse(state.tape.updatedAt)));
    u.searchParams.set('attempt',String(attempt));
    const r=await fetch(u,{redirect:'error',cache:'no-store',signal:AbortSignal.timeout(timeout)});
    if(r.status===404)return null;
    check(r.ok,'盤中回讀檔無法讀取');
    return r.json();
  });
}

async function verifyScreen(api,page,tape,mode,tradeWarning=false) {
  const {asOf,updatedAt,groups}=tape, all=groups.all;
  const stamp=api.marketDay(Date.parse(updatedAt))+' '+api.marketTime(updatedAt)+' ET';
  await page.locator('.wm-breadth small').filter({hasText:stamp}).waitFor({timeout:12000});
  const text=norm(await page.locator('.wm-breadth').innerText());
  for(const part of [asOf,'617/617檔',pct(all.changePct),'上漲'+all.up,'下跌'+all.down,'持平'+all.flat,
    '最早一筆'+api.marketTime(all.at),'彙整於'+stamp])
    check(text.includes(norm(part)),'市場概況數字或時間未更新');
  if(mode!=='smoke')
    check(text.includes(mode==='watch'?'盤中':api.clock().state)&&!/連線失敗|行情發布延遲|連續多輪行情未變/.test(text)&&
      (tradeWarning||!text.includes('更新延遲')),'行情頁面狀態異常');
  check((await page.locator('.wm-industry h4').innerText()).includes(asOf),'產業交易日不符');
  const buttons=(await page.locator('.wm-sectors button').allTextContents()).map(norm);
  const expected=sectors.toSorted((a,b)=>groups[b.id].changePct-groups[a.id].changePct)
    .map(s=>norm(s.name+pct(groups[s.id].changePct)));
  check(equal(buttons,expected),'11 大產業排序或漲跌未更新');
  const session=norm(await page.locator('.wm-session').innerText());
  check([asOf,'617/617',pct(all.changePct)].every(v=>session.includes(v)),'市場走勢未同步更新');
  if(mode!=='smoke'){
    const map=(await page.locator('.wq-grid button').allTextContents()).map(norm);
    check(equal(map,sectors.map(s=>norm(s.name+pct(groups[s.id].changePct)+s.total+'/'+s.total+'檔'))),'產業熱力圖未同步更新');
  }
  check(await page.evaluate(()=>[document.documentElement,...document.querySelectorAll(
    '.wm-breadth,.wm-sectors,.wm-archive,.wm-comparison,.wq-grid')].every(n=>n.scrollWidth<=n.clientWidth+1)),'版面超出視窗');
}

// The worker writes market.json before health.json. The two one-minute
// browser polls and CDN entries are independent. A prior heartbeat cannot
// prove or disprove this publication. Observe the next UI response only
// while behind, never retry a failed, malformed or degraded current batch.
async function matchingHealth(api,tape,read,next,deadline=Infinity,now=Date.now) {
  const until=Math.min(deadline,now()+85_000);
  let raw=await read(),previous;
  for(;;){
    const {market}=api.parseHealth(raw);
    check(market?.asOf===tape.asOf,'行情作業日期不符');
    const stamp=Date.parse(market.checkedAt),delta=stamp-Date.parse(tape.updatedAt);
    check(previous===undefined||stamp>=previous,'行情作業時間倒退');
    check(delta<2*minute,'行情與作業狀態不屬同一批');
    if(delta>=0){
      check(market.status==='ok','本批行情作業失敗或降級');
      return raw;
    }
    const remaining=until-now();
    check(remaining>0&&delta>=-8*minute,'行情作業紀錄過期');
    previous=stamp;
    raw=await next(remaining);
    check(now()<until,'等待同批行情作業逾時');
  }
}

function validateHealth(api,raw,window,tape,unversioned=false) {
  const {market,close}=api.parseHealth(raw);
  check(market?.asOf===window.market&&market.status==='ok','行情作業日期或健康狀態異常');
  const delta=Date.parse(market.checkedAt)-Date.parse(tape.updatedAt);
  check(delta>=0&&delta<2*minute,'行情作業紀錄未對應到本批');
  // On cutover the market writer became active before its first nightly job.
  // This exception cannot authorize a release, a failed job or a new model.
  if(window.mode==='smoke'&&window.settled==='2026-12-28'&&window.market==='2026-12-29'&&
    unversioned&&!close){
    note('舊版 12/28 推論已載入，12/29 收盤作業尚未發布。這次只檢查相容性。');
    return;
  }
  check(close?.asOf===window.settled&&close.status!=='failed'&&
    Date.parse(close.checkedAt)>=api.sessionTimes(window.settled).close+45*minute,'推論作業失敗或日期不符');
  if(close.status==='degraded')note('⚠️ 盤後推論已發布，後端仍有資料待修復。');
}

function validateModel(api,raw,lean,window) {
  const model=api.parseClose(raw);
  check(model.asOf===window.settled&&model.trends?.series.length===13,'推論或歷史走勢日期不符');
  const counts=periods.map(k=>model.horizons[k].count);
  if(window.mode!=='smoke'){
    check(model.version?.weightsSha256===registry.weightsSha256&&model.version.model===registry.model&&
      model.version.features===registry.features,'模型權重或特徵版本不符');
    check(lean.revision===model.revision&&lean.publishedAt===model.publishedAt&&
      equal(lean.trends,model.trends)&&equal(counts,periods.map(k=>lean.counts[k])),'精簡走勢與完整模型版本不一致');
  }
  return counts;
}

async function scan(api,browser,window,width,height) {
  const {mode,settled}=window, strict=mode!=='smoke';
  const context=await browser.newContext({viewport:{width,height},locale:'zh-TW',isMobile:width<500,hasTouch:width<500});
  let stage='讀取正式版';
  try{
    const page=await context.newPage(), responses=new Map();
    const urls={market:api.marketUrl,daily:api.snapshotUrl,close:api.closeUrl,
      lean:api.publicResource('trends.json'),health:api.publicResource('health.json'),forward:api.publicResource('forward.json')};
    let errors=0,navigations=0;
    page.setDefaultTimeout(25000);
    page.on('pageerror',()=>errors++);
    page.on('framenavigated',f=>{if(f===page.mainFrame())navigations++});
    const matches=(r,key)=>r.request().method()==='GET'&&r.url()===urls[key];
    page.on('response',r=>{
      for(const key in urls)if(matches(r,key))responses.set(key,r);
    });
    async function read(key){
      const r=responses.get(key)??await page.waitForResponse(r=>matches(r,key));
      check(r.ok(),key+' 公開檔讀取失敗');
      return r.json();
    }
    const response=await page.goto(pageURL,{waitUntil:'domcontentloaded'});
    check(response?.ok()&&page.url()===pageURL,'正式版載入失敗');
    const baseline=navigations;
    stage='盤後摘要';
    const [summary]=api.parseDailyDocument(await read('daily'));
    check(summary.day===settled,'盤後統計日應為 '+settled+'，實際 '+summary.day);
    if(strict)check(summary.covered===617,'盤後統計僅涵蓋 '+summary.covered+' / 617 檔');
    await page.locator('.wm-summary .as-top .wm-status').filter({hasText:summary.day}).waitFor();
    const cells=await page.locator('.wm-grid strong').allTextContents();
    check(equal(cells.map(v=>parseInt(v,10)),[summary.covered,summary.passed,summary.plans,summary.entries,summary.closed]),'盤後統計數字不符');
    stage='歷史走勢';
    await page.locator('.wm-archive').filter({hasText:settled}).waitFor();
    const lean=strict||responses.get('lean')?.ok()?api.parseLean(await read('lean')):null;
    if(lean){
      check(lean.asOf===settled,'精簡走勢日期不符');
      const values=lean.trends.series[1].values;
      const change=pct(100*(values.at(-1)/values.at(-21)-1));
      check(await page.locator('.wm-legend time').innerText()===settled&&
        await page.locator('.wm-selected b').innerText()===change,'收盤走勢圖未反映最新 20 日報酬');
    }
    const frame=new URL(await page.locator('.wm-ticker-tape iframe').getAttribute('src'));
    check(frame.origin==='https://www.tradingview-widget.com'&&frame.pathname==='/embed-widget/ticker-tape/'&&
      JSON.parse(decodeURIComponent(frame.hash.slice(1))).symbols.length===16,'ETF 外部報價設定不符');
    stage='行情、產業與畫面更新';
    let last,previous;
    for(;;){
      const raw=await read('market'),now=Date.now();
      const state=mode==='watch'?watchMarket(api,raw,window,now,previous):null;
      const tape=state?.tape??validateMarket(api,raw,window,now);
      await verifyScreen(api,page,tape,mode,state?.tradeWarning);
      check(!errors&&page.url()===pageURL&&navigations===baseline,'頁面發生錯誤或意外重新載入');
      if(!state?.duplicate)
        note(width+' px · 交易日 '+tape.asOf+' · 發布 '+tape.updatedAt+' · 617/617 檔 · 11 產業 · '+
          (state?(state.eligible?'連續異動 '+state.streak:'有過期或延遲報價，重新累計')+' · 最早成交距今 '+state.oldestSec+' 秒':'已核對'));
      last=tape;
      previous=state;
      if(!state||state.streak>=2)break;
      const remaining=window.deadline-Date.now();
      check(remaining>0,'未觀察到連續兩次完整自動更新');
      stage='等待瀏覽器自動輪詢';
      await page.waitForResponse(r=>matches(r,'market'),{timeout:Math.min(remaining,95_000)});
      stage='行情、產業與畫面更新';
    }
    stage='作業健康紀錄';
    if(strict||responses.get('health')?.ok()){
      const unversioned=!strict&&!lean&&!(await read('close')).version;
      const health=await matchingHealth(api,last,()=>read('health'),async timeout=>{
        note(width+' px · 健康紀錄較行情早，等待頁面下次輪詢。');
        const r=await page.waitForResponse(r=>matches(r,'health'),{timeout});
        check(r.ok(),'健康紀錄讀取失敗');
        return r.json();
      },window.deadline);
      validateHealth(api,health,window,last,unversioned);
      note(width+' px · 行情 '+last.updatedAt+' · 同批健康紀錄 '+health.market.checkedAt+' · 正常');
      check(!errors&&page.url()===pageURL&&navigations===baseline,'等待作業狀態時頁面重載或發生錯誤');
      if(mode==='watch'){
        stage='比對三輪盤中雲端回讀';
        const stamps=await confirmScreen(api,window,previous,health);
        note(width+' px · 三批市場與產業漲跌均與雲端回讀一致 · '+stamps.join(' → '));
        check(Date.now()<window.deadline,'錯過盤中驗收時段');
      }
    }
    if(strict||lean){
      // The overview intentionally loads only trends. Exercise the real
      // navigation to trigger detail and forward requests after the live test.
      await page.locator('.wq-health > summary').click();
      if(strict){
        await page.locator('.wq-health dl').filter({hasText:'推論作業'}).waitFor();
        const lines=(await page.locator('.wq-health dd').allTextContents()).map(norm);
        check(periods.every((k,i)=>lines[i]===settled+'·'+lean.counts[k]+'檔')&&
          lines[3]===settled&&lines[4]?.startsWith(window.market)&&lines[5]?.startsWith(settled),'資料品質面板日期或家數不符');
      }
      stage='開啟上線後樣本外追蹤';
      await page.locator('.wq-health .wq-link').click();
      await page.locator('.pf-page').waitFor();
    }
    stage='三期模型';
    const counts=validateModel(api,await read('close'),lean,window);
    stage='樣本外結算';
    if(strict||responses.get('forward')?.ok()){
      const report=api.parseForward(await read('forward'));
      check(report.asOf===settled,'樣本外結算日期不符');
      if(width===1440)note(forwardSummary(report));
      await page.locator('.pf-card').filter({hasText:'結算至 '+settled}).waitFor();
    }
    check(!errors,'頁面執行錯誤');
    note('盤後統計及模型 '+settled+' · 短中長期有效預測分別為 '+counts.join('、')+' 檔。');
  }catch(error){
    if(error instanceof Failure)throw error;
    throw new Failure(stage+' 未通過，請檢查公開檔格式、網路及畫面。');
  }finally{await context.close()}
}

async function main() {
  const api=await contracts();
  const mode=process.argv[2]?.replace(/^--/,'');
  const now=Date.now();
  if(Date.parse(through)-now<60*86400000)
    console.log('::warning::美股交易日曆僅至 '+through+'，請核對並更新正式排程與網站日曆。');
  const window=process.env.GITHUB_EVENT_NAME==='schedule'?scheduledWindow(api,mode,now):windowFor(api,mode,now);
  if(window.mode==='evidence'||window.mode==='late-close')return lateCheck(api,window,now);
  if(window.skip)return note('略過驗收 · '+window.skip);
  note('## GitHub Pages 市場驗收 · '+mode);
  const browser=await chromium.launch({channel:'chrome',headless:true});
  try{
    const sizes=mode==='watch'?[[1440,1080],[390,844]]:[[1440,1080],[390,844],[320,740]];
    await Promise.all(sizes.map(([w,h])=>scan(api,browser,window,w,h)));
  }finally{await browser.close()}
  note(mode==='watch'?'✅ 盤中連續兩次完整更新，頁面未重載。':
    mode==='close'?'✅ 盤後作業、模型與樣本外結算通過。':'✅ 相容性檢查通過，未驗證連續更新。');
  if(mode==='close')await printPlans(api,window.settled);
}

function performanceSummary(doc,day){
  check(doc?.schema===1&&doc.asOf===day&&doc.weights===registry.weightsSha256&&doc.version==='HS4-20261231','模型追蹤日期或權重不符');
  const fmt=(v,end='')=>Number.isFinite(v)?v.toFixed(3)+end:'尚未到期';
  const out=['### 三期模型與波段計畫 · '+day,'',
    '本次盤中回讀有 '+doc.monitor.valid+' / '+doc.monitor.samples+' 輪合格。'+
    (doc.monitor.pass?'至少兩次連續變動已核實。':'尚無完整連續變動證據。')];
  for(const [key,label] of [['week','週'],['month','月']]){
    const w=doc.windows[key];
    check(w.to===day&&w.sessions>=1&&w.from<=day,'期間不符');
    out.push('','#### '+label+'報 · '+w.from+' 至 '+w.to+' · '+w.sessions+' 個觀察日'+(w.final?'（已結算）':'（累積中）'),'',
      '| 期間 | 有效檔數 | 到期個股 | 方向命中 | IC | 波段到期組數 | 波段平均淨報酬 | 同期 SPY | 未核對組數 |',
      '|---|---:|---:|---:|---:|---:|---:|---:|---:|');
    for(const [i,p] of periods.entries()){
      const r=w.periods[p],n=doc.decisions[p].count;
      check([r.n,r.cohorts,r.unverified,n].every(x=>Number.isSafeInteger(x)&&x>=0)&&n>=556&&n<=617,'附表數值不符');
      out.push('| '+[[15,63,252][i]+' 日',n,r.n,fmt(r.hit,'%'),fmt(r.ic),r.cohorts,
        fmt(r.meanPlanNet,'%'),fmt(r.meanSpyNet,'%'),r.unverified].join(' | ')+' |');
    }
  }
  out.push('','重疊計畫僅列各批平均，未加總。新舊模型只配對真實首版。','');
  for(const [i,p] of periods.entries()){
    const decision=doc.decisions[p];
    const status=['equity','swing'].map(k=>{
      const a=decision[k];
      check(['PROMOTE','CONTINUE','KEEP_BASELINE','ROLLBACK'].includes(a.action),'模型決策格式錯誤');
      return (k==='equity'?'個股':'波段')+' '+a.action+'，獨立輪次 '+a.rounds+'，配對樣本 '+a.metrics.n;
    });
    out.push('- '+[15,63,252][i]+' 日　'+status.join('。'));
  }
  out.push('','| 期間 | 任務 | 原版累積 | 候選累積 | 樹模型對照 | 原版 IC | 候選 IC | 候選誤差 | 漂移 |',
    '|---|---|---:|---:|---:|---:|---:|---:|---|');
  for(const [i,p] of periods.entries())for(const k of ['equity','swing']){
    const d=doc.decisions[p][k],m=d.metrics;
    out.push('| '+[[15,63,252][i]+' 日',k==='equity'?'個股':'波段',fmt(d.outcome?.base.net,'%'),
      fmt(d.outcome?.candidate.net,'%'),fmt(d.control?.paths?.standard?.net,'%'),fmt(m.baseIC),
      fmt(m.candidateIC),fmt(m.candidateMAE),({pending:'待累積',stable:'穩定',watch:'觀察'})[d.drift]].join(' | ')+' |');
  }
  out.push('','| 期間 | 任務 | 原版回撤 | 候選回撤 | 原版成交 | 候選成交 | 未配對 |',
    '|---|---|---:|---:|---:|---:|---:|');
  for(const [i,p] of periods.entries())for(const k of ['equity','swing']){
    const d=doc.decisions[p][k];
    out.push('| '+[[15,63,252][i]+' 日',k==='equity'?'個股':'波段',fmt(d.outcome?.base.drawdown,'%'),
      fmt(d.outcome?.candidate.drawdown,'%'),d.outcome?.base.trades??'待到期',d.outcome?.candidate.trades??'待到期',
      d.metrics.missing].join(' | ')+' |');
  }
  out.push('','以上首發配對投組依標準成本計算。樹模型只供對照。未完整核對的資料不作為升級依據。');
  return out.join('\n');
}

function verifyReceipt(api,summary,receipt,original){
  const day=summary.asOf;
  let next;
  for(let i=1;!next&&i<=14;i++)next=api.sessionTimes(new Date(Date.parse(day)+i*86400000).toISOString().slice(0,10));
  check(next&&receipt?.schema===1&&receipt.asOf===day&&original?.asOf===day&&original.revision===1&&
    original.version?.weightsSha256===summary.weights&&original.version?.inputSha256===receipt.input&&
    receipt.protocol===summary.protocol&&receipt.version===summary.version&&
    /^[a-f0-9]{64}$/.test(receipt.digest)&&receipt.digest===summary.receipt&&
    receipt.issuedAt===summary.issuedAt&&Number.isSafeInteger(receipt.ordinal)&&receipt.ordinal>=0&&
    Date.parse(receipt.issuedAt)>=Date.parse(original.publishedAt)&&Date.parse(receipt.issuedAt)<next.open&&
    Date.parse(receipt.issuedAt)<=Date.parse(summary.checkedAt),'前瞻驗證紀錄與首版或發訊時間不符');
  for(const p of periods){
    const x=receipt.periods?.[p];
    check(x?.n===original.horizons[p].count&&/^[a-f0-9]{64}$/.test(x.fingerprint)&&
      x.trainedThrough===summary.decisions[p].training?.through&&api.isSession(x.trainedThrough)&&
      x.trainedThrough<day,'前瞻驗證檔數、訓練期間或指紋不符');
  }
}
async function printPlans(api,day){
  if(day>='2026-12-30'){
    const res=await fetch(new URL('performance.json',api.closeUrl),{redirect:'error',cache:'no-store',signal:AbortSignal.timeout(20000)});
    check(res.ok,'未取得週月績效報告');
    const summary=api.parsePerformance(await res.json());
    const get=async path=>{
      const res=await fetch(new URL(path,api.closeUrl),{redirect:'error',cache:'no-store',signal:AbortSignal.timeout(20000)});
      check(res.ok,'未取得當日相對 K 線、風險或模型檔');
      return res.json();
    };
    const [close,charts,risk]=await Promise.all([get('close.json'),get('charts.json'),get('risk.json')]);
    const daily=api.parseClose(close),c=api.parseCandles(charts),r=api.parseMatrix(risk);
    check(api.sameRelease(daily,summary)&&[c,r].every(v=>v.asOf===day&&v.input===summary.input&&v.revision===summary.revision),
      '績效、圖表或相關性版本未對齊');
    check(periods.every(p=>summary.decisions[p].count===daily.horizons[p].count),'績效報告檔數與模型不符');
    check(r.names.every(t=>c.rows[t]?.every(Boolean)),'相關矩陣對應的交易日不完整');
    const count=Object.keys(c.rows).length;
    note('相對 K 線 '+count+'/617 檔，齊備 63 日報酬且具變異數 '+r.names.length+' 檔，相關係數 '+r.pairs.length.toLocaleString('en-US')+' 組。');
    if(count<617)console.log('::warning::部分相對 K 線缺漏，請核對報價及補抓紀錄。');
    if(day>=summary.first){
      if(summary.receipt){
        const proof=await get('receipts/'+summary.version+'/'+day+'.json');
        const original=daily.revision===1?daily:api.parseClose(await get('history/'+day+'/r1.json'));
        verifyReceipt(api,summary,proof,original);
        note('三期首發驗證通過 · '+proof.issuedAt+' · 紀錄 '+proof.digest.slice(0,16));
      }else{
        check(daily.revision>1,'首版缺少開盤前的模型驗證紀錄');
        console.log('::warning::補發日無可用的首版預測，不得計入升級證據。');
      }
    }
    note(performanceSummary(summary,day));
  }
  // A secondary provider outage must be visible but cannot change whether
  // the public market and first-release model checks above actually passed.
  try{
    const {report}=await import('./plan-report.mjs');
    const result=await report(api,day);
    note(result.text);
    if(!result.warning)return;
  }catch{
    note('⚠️ P1 波段附表無法核對首版或行情，未列計本次績效。');
  }
  console.log('::warning::P1 波段附表有未能核對的紀錄，請查看摘要。');
}

function forwardSummary(report){
  const value=(v,suffix='')=>Number.isFinite(v)?v.toFixed(4)+suffix:'待到期';
  const fmt={pending:'待觀察',watch:'留意',stable:'穩定'};
  return ['### 盤後真實前瞻績效 · '+report.asOf,'',
    '|期間|已到期筆數|交易日|MAE（百分點）|零基準 MAE|方向命中|排序 IC|漂移|缺價筆數|逾時／無首版日數|',
    '|---|---:|---:|---:|---:|---:|---:|---|---:|---:|',
    ...periods.map((key,i)=>{
      const v=report.periods[key];
      return '|'+[[15,63,252][i]+' 日',v.n,v.sessions,value(v.mae),value(v.baselineMae),value(v.hitRate,'%'),
        value(v.ic),fmt[v.drift],v.missing,v.late+'/'+v.unavailable].join('|')+'|';
    }),'','僅計已到期的首次發布個股預測，未到期不計入。'].join('\n');
}

module.exports={contracts,verifyReceipt,performanceSummary,windowFor,scheduledWindow,lateCheck,validateMarket,validateModel,validateHealth,matchingHealth,progress,watchMarket,verifyObserved,forwardSummary};
if(require.main===module)main().catch(error=>{
  process.exitCode=1;
  note('❌ '+(error instanceof Failure?error.message:'執行環境或瀏覽器啟動失敗。'));
});
