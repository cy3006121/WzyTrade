'use client';

import {useEffect,useState} from 'react';
import {Bell,BellRing} from 'lucide-react';
import {due,observeDirections} from '@/lib/analysis-tools';
import {update,useTools} from './analysis-tools';
import type {Official} from './use-official';
import type {horizons} from '@/lib/horizon-data';

// An overview without reminders can use the lighter market-only request.
export function OfficialBell({feed,active}:{feed:Official;active:boolean}){
  const {reminders}=useTools();
  const [models,setModels]=useState<typeof horizons|null>(null);
  const doc=feed.model.data;
  useEffect(()=>{
    if(!reminders.length)return;
    let cancelled=false;
    import('@/lib/horizon-data').then(({publishedHorizons})=>{
      if(cancelled)return;
      const next=publishedHorizons(doc);
      setModels(next);
      if(doc)update(s=>observeDirections(s,next));
    }).catch(()=>{if(!cancelled)setModels(null)});
    return ()=>{cancelled=true};
  },[doc,reminders]);
  const unread=models?reminders.filter(r=>due(models,r)).length:0;
  return <a className="alerts-bell" href="#alerts" aria-current={active?'page':undefined}
    aria-label={'通知中心'+(unread?'，'+unread+' 則未讀':'')} title="通知中心">
    {unread?<BellRing size={16}/>:<Bell size={16}/>}<span>通知</span>
    {unread>0&&<b>{unread>99?'99+':unread}</b>}
  </a>;
}
