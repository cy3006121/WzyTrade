'use client';

import { useEffect, useState } from 'react';
import {
  ArrowDownToLine, BookOpenText, BriefcaseBusiness, ChartNoAxesCombined, Check,
  ChevronRight, Copy, Ellipsis, Globe, Monitor, Search, Share, Smartphone, Target, Star, FlaskConical,
} from 'lucide-react';
import { Modal } from './interface';
import { planHref, type PlanPeriod } from '@/lib/desk-ux';

const sections = [
  ['overview', '市場概況', Globe, '查看美股指數、產業與盤後摘要'],
  ['analysis', '個股分析', Search, '輸入股票代號查看走勢與風險'],
  ['signals', '波段計畫', Target, '查看短期、中期與長期計畫'],
  ['tracking', '計畫追蹤', BookOpenText, '比對已保存計畫與最新參考價'],
  ['portfolio', '我的持股', BriefcaseBusiness, '記錄個人買賣與損益'],
  ['favorites', '我的收藏', Star, '比較收藏股的三期預測'],
  ['performance', '模型績效', ChartNoAxesCombined, '追蹤預測成效與波段回測'],
  ['demo', '模擬研究', FlaskConical, '獨立範例、選股工具與歷史研究'],
] as const;
type Area = typeof sections[number][0] | 'alerts' | 'validation' | 'research' | 'lab';
type DeskRoute = { expanded?:boolean; active: Area; period: PlanPeriod };

const handset = new Set<Area>(['overview', 'analysis', 'signals', 'portfolio']);
const shortcuts = sections.filter(([id]) => handset.has(id));
const extras = sections.filter(([id]) => !handset.has(id));

export function deskRoute(hash: string, previous: PlanPeriod = 'short'): DeskRoute {
  const [base, suffix, extra] = hash.split('/');
  if(hash==='#research'||hash==='#lab')return {active:hash==='#lab'?'lab':'research',period:previous};
  if(/^#analysis\/[A-Z]{1,6}(?:\.[A-Z])?(?:\/(short|medium|long))?$/.test(hash))
    return {active:'analysis',period:(extra||'short') as PlanPeriod};
  if(/^#(?:portfolio|alerts)\/sim$/.test(hash))
    return {active:base==='#alerts'?'alerts':'portfolio',expanded:true,period:previous};
  if(/^#(?:signals|tracking)\/sim(?:\/(short|medium|long))?$/.test(hash))
    return {active:base==='#signals'?'signals':'tracking',expanded:true,period:(extra||'short') as PlanPeriod};
  if(hash==='#overview/sim'||hash==='#analysis/sim')return {active:base==='#analysis'?'analysis':'overview',expanded:true,period:previous};
  if (hash === '#lab/screen') return {active:'lab',expanded:true,period:previous};
  if (hash === '#validation/expanded') return {active:'validation',expanded:true,period:previous};
  if (base === '#validation')return {active:'validation',period:previous};
  if (base === '#alerts' && !extra && (!suffix || /^[0-9a-f]{64}$/.test(suffix))) return {active:'alerts',period:previous,...(suffix?{expanded:true}:{})};
  const active = sections.find(([id]) => base === '#' + id)?.[0];
  if ((active === 'signals' || active === 'tracking') && extra === undefined) {
    if (suffix === 'medium' || suffix === 'long') return { active, period: suffix };
    if (!suffix || suffix === 'short') return { active, period: 'short' };
  }
  return { active: active && suffix === undefined ? active : 'overview', period: previous };
}

export function useDeskSection() {
  const [route, setRoute] = useState<DeskRoute>({active:'overview', period:'short'});
  useEffect(() => {
    function read() {
      const hash = window.location.hash;
      setRoute(previous => deskRoute(hash, previous.period));
    }
    read();
    window.addEventListener('hashchange', read);
    return () => window.removeEventListener('hashchange', read);
  }, []);
  useEffect(() => {
    if (deskRoute(window.location.hash).active === route.active) {
      window.scrollTo({top:0, behavior:'instant'});
    }
  }, [route.active, route.period, route.expanded]);
  return route;
}

function destination(id:Area, period:PlanPeriod) {
  return id==='signals'||id==='tracking' ? planHref(id,period) : '#'+id;
}

export function MoreTools({active, period, close}: DeskRoute & {close:()=>void}) {
  return <Modal title="更多工具" label="追蹤與策略" onClose={close}>
    <div className="more-destinations">
      {extras.map(([id,label,Icon,help])=>
        <a key={id} href={destination(id,period)} aria-current={active===id?'page':undefined} onClick={close}>
          <Icon size={21}/><span><strong>{label}</strong>{help}</span><ChevronRight size={18}/>
        </a>)}
    </div>
  </Modal>;
}

export function DeskNav({active, period='short', mobile=false}:{active:Area;period?:PlanPeriod;mobile?:boolean}) {
  const [more, toggle] = useState(false);
  if(active==='lab'||active==='research'||active==='validation')active='demo';
  const current=extras.find(([id])=>id===active);
  useEffect(()=>{
    function close(){toggle(false)}
    window.addEventListener('hashchange',close);
    return ()=>window.removeEventListener('hashchange',close);
  },[]);
  return <nav aria-label={mobile?'行動版導覽':'主要導覽'} className={mobile?'handset-tabs':'desk-tabs'}>
    {(mobile?shortcuts:sections).map(([id,label,Icon])=>
      <a href={destination(id,period)} key={id} aria-current={active===id?'page':undefined}>
        {mobile&&<Icon size={20}/>}{label}
      </a>)}
    {mobile&&<button type="button" aria-haspopup="dialog" aria-expanded={more} aria-current={current?'page':undefined} onClick={()=>toggle(true)}>
      <Ellipsis size={20}/>更多
    </button>}
    {more&&<MoreTools active={active} period={period} close={()=>toggle(false)}/>}
  </nav>;
}
