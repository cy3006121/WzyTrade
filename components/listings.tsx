'use client';
import {useEffect, useId, useRef, useState, type KeyboardEvent} from 'react';
import {Check, ChevronDown, Search, X} from 'lucide-react';
import issuers from '@/lib/listings.json';
import {tickerChange} from '@/lib/issuer';
import '@/app/listings.css';

export type Listing = {ticker:string; name:string; exchange:string; sector:string};
export const listings: Listing[] = issuers;

const aliases: Record<string,string> = {
  NOK:'諾基亞 诺基亚', NVDA:'輝達 英偉達 英伟达', MSFT:'微軟 微软',
  AAPL:'蘋果 苹果', TSM:'台積電 臺積電 台积电 TSMC', 'BRK.B':'波克夏 波克夏海瑟威 伯克希爾',
  'BF.B':'百富門', GOOGL:'Google 谷歌', GOOG:'Google 谷歌', META:'Facebook 臉書 脸书',
  AMZN:'亞馬遜 亚马逊', TSLA:'特斯拉', MU:'美光', AVGO:'博通', INTC:'英特爾 英特尔',
  AMD:'超微', SMCI:'美超微', ASML:'艾司摩爾 阿斯麥', QCOM:'高通', ORCL:'甲骨文',
  KLAC:'科磊', COHR:'相干', UMC:'聯電 聯華電子', ASX:'日月光', ARM:'安謀',
  AMAT:'應材 應用材料', TXN:'德州儀器 德儀', LRCX:'科林研發', SNDK:'閃迪',
  NFLX:'網飛 奈飛', BABA:'阿里巴巴', BIDU:'百度', PDD:'拼多多', JD:'京東',
  COST:'好市多', NKE:'耐吉 耐克', UBER:'優步', CI:'信諾', UNH:'聯合健康',
  JPM:'摩根大通', GS:'高盛', BAC:'美國銀行', WMT:'沃爾瑪', IBM:'國際商業機器',
  KO:'可口可樂', PEP:'百事可樂', MCD:'麥當勞', SBUX:'星巴克', DIS:'迪士尼',
  RKLB:'火箭實驗室', LLY:'禮來', PFE:'輝瑞', JNJ:'嬌生 強生', BA:'波音',
  SONY:'索尼', TM:'豐田', NVO:'諾和諾德', ADBE:'奧多比', MA:'萬事達',
  V:'威士', C:'花旗', CRM:'賽富時', PLTR:'帕蘭提爾', XOM:'艾克森美孚',
};
const shortcuts = ['NOK','CRWV','NVDA','TSM'].map(t=>listings.find(s=>s.ticker===t)!);
const normalize = (s:string) => s.normalize('NFKC').trim().toUpperCase()
  .replace(/^(?:NASDAQ|NYSE|BATS|AMEX):/, '').replace(/^\$/, '').replace(/[\s._/\-·&]+/g, '');
const indexed = listings.map(item=>({
  item, symbol:normalize(item.ticker), name:normalize(item.name),
  aliases:[...(aliases[item.ticker]||'').split(' '),tickerChange(item.ticker)?.former??''].map(normalize),
}));
export function searchListings(query:string):Listing[]{
  const key=normalize(query);
  if(!key)return query.trim() ? [] : listings;
  const groups:Listing[][]=[[],[],[],[]];
  for(const {item,symbol,name,aliases} of indexed){
    if(symbol===key)groups[0].push(item);
    else if(name===key||aliases.includes(key))groups[1].push(item);
    else if(symbol.startsWith(key))groups[2].push(item);
    else if(name.includes(key)||aliases.some(a=>a.includes(key)))groups[3].push(item);
  }
  return groups.flat();
}

export function Directory({selected,onChoose}:{selected:Listing;onChoose:(s:Listing)=>void}){
  const root=useRef<HTMLDivElement>(null);
  const input=useRef<HTMLInputElement>(null);
  const menu=useId();
  const [query,setQuery]=useState('');
  const [open,setOpen]=useState(false);
  const [index,highlight]=useState(-1);
  const rows=searchListings(query);
  const option=(i:number)=>menu+'-'+i;
  const hasActive=open&&index>=0&&!!rows[index];

  useEffect(()=>{
    if(!open)return;
    function outside(e:Event){
      if(e.target instanceof Node&&!root.current?.contains(e.target))setOpen(false);
    }
    document.addEventListener('pointerdown',outside);
    document.addEventListener('focusin',outside);
    return ()=>{
      document.removeEventListener('pointerdown',outside);
      document.removeEventListener('focusin',outside);
    };
  },[open]);

  useEffect(()=>{
    if(hasActive)document.getElementById(menu+'-'+index)?.scrollIntoView({block:'nearest'});
    else if(open)document.getElementById(menu)?.scrollTo(0,0);
  },[menu,index,open,hasActive,query]);

  function edit(value:string){
    setQuery(value); highlight(value.trim()?0:-1); setOpen(true);
  }
  function choose(item:Listing){
    setOpen(false); setQuery(''); highlight(-1);
    input.current?.blur();
    onChoose(item);
  }
  function keys(e:KeyboardEvent<HTMLInputElement>){
    if(e.nativeEvent.isComposing||e.nativeEvent.keyCode===229)return;
    if(e.key==='Escape'){e.preventDefault();setOpen(false);setQuery('');highlight(-1);return}
    if(e.key==='Enter'){
      e.preventDefault();
      if(hasActive)choose(rows[index]);else if(query&&rows.length)choose(rows[0]);else setOpen(true);
      return;
    }
    if(!rows.length)return;
    const last=rows.length-1;
    const next=e.key==='ArrowDown'?(!open||index===last?0:index+1):
      e.key==='ArrowUp'?(!open||index<=0?last:index-1):
      open&&e.key==='PageDown'?Math.min(last,index+6):
      open&&e.key==='PageUp'?Math.max(0,index-6):-1;
    if(next>=0){e.preventDefault();setOpen(true);highlight(next)}
  }
  return <div className="wz-dir" ref={root} role="search" aria-label="搜尋美股名單" onKeyDown={e=>{if(e.key==='Escape')setOpen(false)}}>
    <div className="wz-dir-field">
      <div className="wz-dir-input">
        <Search size={18} aria-hidden/>
        <input ref={input} type="text" role="combobox" aria-label="股票代號或公司名稱"
          aria-autocomplete="list" aria-controls={menu} aria-expanded={open}
          aria-activedescendant={hasActive?option(index):undefined}
          autoComplete="off" autoCapitalize="characters" spellCheck={false} autoCorrect="off"
          enterKeyHint="search" placeholder="股票代號或公司名稱" maxLength={72}
          value={query} onChange={e=>edit(e.target.value)} onKeyDown={keys}
          onFocus={()=>setOpen(true)} onClick={()=>setOpen(true)}/>
        {query&&<button type="button" aria-label="清除搜尋" onClick={()=>{edit('');input.current?.focus()}}><X size={17}/></button>}
      </div>
      <button className="wz-dir-all" type="button" aria-expanded={open} aria-controls={menu}
        onClick={()=>{if(open&&!query)setOpen(false);else {edit('');input.current?.focus()}}}>
        全部 {listings.length} 檔 <ChevronDown size={16} aria-hidden/>
      </button>
      <div className="wz-dir-popup" hidden={!open}>
        <div className="wz-dir-count" role="status">{rows.length?'找到 '+rows.length+' 檔':'找不到相符的股票，請換個代號或名稱。'}</div>
        <div id={menu} role="listbox" aria-label="符合的美股" className="wz-dir-results">
          {open&&rows.map((s,i)=>
            <div role="option" key={s.ticker} id={option(i)} aria-selected={s.ticker===selected.ticker}
              data-active={index===i} onMouseDown={e=>e.preventDefault()} onClick={()=>choose(s)}>
              <b>{s.ticker}</b><span>{s.name}{tickerChange(s.ticker)&&' · 原 '+tickerChange(s.ticker)?.former}</span><small>{s.sector}</small>
              {s.ticker===selected.ticker&&<Check size={16} aria-hidden/>}
            </div>)}
        </div>
      </div>
    </div>
    <div className="wz-dir-quick" role="group" aria-label="常用股票">
      {shortcuts.map(s=><button type="button" key={s.ticker} aria-pressed={s.ticker===selected.ticker}
        onClick={()=>choose(s)}>{s.ticker}</button>)}
    </div>
  </div>;
}
