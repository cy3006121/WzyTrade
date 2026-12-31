'use client';

import {useEffect,useState} from 'react';
import {BellRing} from 'lucide-react';
import {latestFor,type Reminder} from '@/lib/analysis-tools';
import type {horizons} from '@/lib/horizon-data';
import {decode,randomCode,requestBox} from '@/lib/private-client';

const key='wzy:notify:device:v1';
type Device={token:string;connected:boolean;week:boolean;month:boolean;stocks:boolean;settings:string};
const notice=(e:unknown)=>e instanceof Error&&/^[\u4e00-\u9fff]/.test(e.message)?e.message:
  '訂閱未完成，請檢查系統通知權限與網路後再試。';
const production='https://cy3006121.github.io/WzyTrade/';
const prefs=(rules:Reminder[])=>JSON.stringify(rules.map(({ticker,period,condition,after})=>[ticker,period,condition,after]).sort());

export function BackgroundAlerts({models,reminders}:{models:typeof horizons;reminders:Reminder[]}){
  const [can,setCan]=useState(false),[device,remember]=useState<Device|null>(null);
  const [week,setWeek]=useState(true),[month,setMonth]=useState(true),[stocks,setStocks]=useState(false);
  const [busy,working]=useState(false),[note,status]=useState('');
  useEffect(()=>{
    setCan(location.origin+location.pathname.replace(/index\.html$/,'')===production&&isSecureContext&&
      'serviceWorker' in navigator&&'PushManager' in window&&'Notification' in window);
    try{
      const d=JSON.parse(localStorage.getItem(key)??'null') as Device|null;
      if(d&&/^[\w-]{43}$/.test(d.token)){
        remember(d);setWeek(d.week);setMonth(d.month);setStocks(d.stocks);
      }
    }catch{status('無法讀取此裝置的訂閱設定。')}
  },[]);
  function save(d:Device){
    try{localStorage.setItem(key,JSON.stringify(d));remember(d)}
    catch{throw Error('瀏覽器無法保存取消訂閱所需的裝置識別碼，未完成訂閱。')}
  }
  async function enable(){
    working(true);status('');
    let created:PushSubscription|undefined;
    try{
      if(!can||(!week&&!month&&(!stocks||!reminders.length)))throw Error('請至少選擇一項通知。');
      if(stocks&&reminders.length>40)throw Error('背景訂閱一次最多 40 則提醒，未變更現有設定。');
      if(await Notification.requestPermission()!=='granted')throw Error('系統通知尚未獲准。你仍可在本頁查看提醒。');
      const token=device?.token??randomCode();
      if(!device)save({token,connected:false,week,month,stocks,settings:''});
      const keyPair=await requestBox({mode:'public-key'});
      const registration=await navigator.serviceWorker.register(new URL('./sw.js',production),{scope:'./',updateViaCache:'none'});
      if(registration.scope!==production)throw Error('網站範圍不符。');
      await Promise.race([navigator.serviceWorker.ready,new Promise((_,reject)=>setTimeout(()=>reject(Error('推播服務啟動逾時。')),15000))]);
      const pm=registration.pushManager;
      let sub=await pm.getSubscription();
      if(!sub){
        sub=await pm.subscribe({userVisibleOnly:true,applicationServerKey:decode(keyPair.publicKey!)});
        created=sub;
      }
      const rules=stocks?reminders.map(r=>{
        const score=latestFor(models,r)?.prediction;
        const armed=r.condition==='update'||(score!==undefined&&(r.condition==='positive'?score<=0:score>=0));
        return {ticker:r.ticker,period:r.period,condition:r.condition,armed,after:r.after??models[r.period].asOf};
      }):[];
      const head=await requestBox({mode:'push',action:'read',expected:0},token);
      await requestBox({mode:'push',action:'put',expected:head.revision,
        packet:{subscription:sub.toJSON(),rules,week,month}},token);
      created=undefined;
      save({token,connected:true,week,month,stocks,settings:stocks?prefs(reminders):''});
      status('訂閱已儲存。自下一個盤後發布起檢查，未送出測試訊息。');
    }catch(e){
      if(created)await created.unsubscribe().catch(()=>false);
      status(notice(e));
    }finally{working(false)}
  }
  async function disable(){
    if(!device)return;
    working(true);
    let local=false;
    try{
      const reg=await navigator.serviceWorker.getRegistration(production);
      const subscription=await reg?.pushManager.getSubscription();
      local=!subscription||await subscription.unsubscribe();
      const head=await requestBox({mode:'push',action:'read',expected:0},device.token);
      if(head.revision)await requestBox({mode:'push',action:'remove',expected:head.revision},device.token);
      if(!local)throw Error('已停止雲端推播，請在系統設定中移除此網站的通知權限。');
      localStorage.removeItem(key);remember(null);status('已取消此裝置的背景通知並移除雲端訂閱。');
    }catch(e){status(local?'裝置已停用，雲端尚未確認移除。連線後請再按一次取消。':notice(e))}
    finally{working(false)}
  }
  const pending=device?.connected&&(device.week!==week||device.month!==month||device.stocks!==stocks||
    device.stocks&&device.settings!==prefs(reminders));
  return <section className="wp-card wi-card wi-push">
    <div className="wi-row"><h2><BellRing size={18}/> 背景通知</h2><span>{device?.connected?'此裝置已設定':'尚未啟用'}</span></div>
    {!can?<p>請用支援推播的瀏覽器開啟<a href={production+'#alerts'} target="_blank" rel="noreferrer">正式網站</a>。iPhone 或 iPad 請先加入主畫面，再從該圖示開啟。本機 HTML 仍可查看站內提醒。</p>:<>
      <p>啟用後會把此裝置的推播訂閱、所選項目與個股條件交給雲端加密保存。收盤後核對一次，鎖定畫面僅提示有更新，不顯示股票代號或帳本。送達時間依裝置和網路而定。</p>
      <div className="wi-buttons">
        <label className="wi-check"><input type="checkbox" checked={week} onChange={e=>setWeek(e.target.checked)}/>週報</label>
        <label className="wi-check"><input type="checkbox" checked={month} onChange={e=>setMonth(e.target.checked)}/>月報</label>
        <label className="wi-check"><input type="checkbox" checked={stocks} onChange={e=>setStocks(e.target.checked)}/>本機個股提醒（{reminders.length} 則）</label>
      </div>
      {pending&&<p className="wp-warning">已變更選項或提醒清單，按「更新訂閱」才會取代雲端原有條件。</p>}
      <div className="wi-buttons">
        <button type="button" className="wi-button" disabled={busy} onClick={enable}>{device?.connected?'更新訂閱':'同意並啟用背景通知'}</button>
        {device&&<button type="button" className="wi-button" disabled={busy} onClick={disable}>取消背景通知</button>}
      </div>
      <small>移除網站資料前請先取消訂閱。調整個股條件後需在此更新，最多 40 則。</small>
    </>}
    <p role="status">{note}</p>
  </section>;
}
