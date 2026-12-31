// Background notifications only. Do not intercept or cache prices, private
// requests or navigation. All click destinations are same-site, fixed routes.
self.addEventListener('push',event=>{
  let v;
  try { v=event.data.json() } catch { return }
  if(!v||!['alerts','performance'].includes(v.kind)||!/^20\d\d-\d\d-\d\d$/.test(v.day))return;
  const alerts=v.kind==='alerts';
  const body=alerts?'盤後有符合條件的個股提醒。'+(v.report?'績效報告也已更新。':''):'新的盤後績效報告已發布。';
  event.waitUntil(self.registration.showNotification('WzyTrade · '+v.day,{
    body,icon:new URL('alpha-192.png',self.registration.scope).href,
    tag:'wzy-close-'+v.day,data:{view:v.kind},renotify:false
  }));
});
self.addEventListener('notificationclick',event=>{
  event.notification.close();
  const route=event.notification.data?.view==='alerts'?'alerts':'performance';
  const target=new URL('./#'+route,self.registration.scope);
  event.waitUntil((async()=>{
    const windows=await self.clients.matchAll({type:'window',includeUncontrolled:true});
    for(const tab of windows){
      const u=new URL(tab.url);
      if(u.origin===target.origin&&u.pathname===target.pathname&&u.hash===target.hash&&'focus' in tab)return tab.focus();
    }
    return self.clients.openWindow(target.href);
  })());
});
