'use client';

import {useEffect,useRef,useState} from 'react';
import {Cloud,Eye,EyeOff} from 'lucide-react';
import {canonical,connect,pairingCode,publish,remote,remove,syncDirection,type Connection,type Shadow} from '@/lib/private-client';
import {readLedger,type Trade} from '@/lib/personal-ledger';
import {snapshot,replaceLedger} from './use-ledger';

type Compared={channel:Connection;revision:number;rows:Trade[]|null;local:string|null};
type Confirmation='upload'|'download'|'remove';
const labels={upload:'以本機取代雲端',download:'以雲端取代本機',remove:'刪除雲端副本'};
const message=(e:unknown)=>e instanceof Error&&/^[\u4e00-\u9fff]/.test(e.message)?e.message:'暫時無法比對，請稍後再試。';

export function LedgerSync({raw,rows}:{raw:string|null;rows:Trade[]}){
  const [code,input]=useState(''),[visible,reveal]=useState(false);
  const [created,create]=useState(false),[safe,ack]=useState(false);
  const [preview,compare]=useState<Compared|null>(null);
  const [action,confirm]=useState<Confirmation|null>(null);
  const [busy,working]=useState(false),[auto,watch]=useState(false);
  const [note,status]=useState('');
  const shadow=useRef<Shadow|null>(null);
  const pending=useRef<AbortController|null>(null);
  useEffect(()=>()=>{pending.current?.abort();shadow.current=null},[]);
  function begin(){
    pending.current?.abort();
    pending.current=new AbortController();
    return pending.current.signal;
  }
  const match=preview?.rows&&canonicalSafe(rows)===canonicalSafe(preview.rows)&&!!canonicalSafe(rows);
  const supported=typeof window!=='undefined'&&!!globalThis.crypto?.subtle;

  function clear(){
    pending.current?.abort();pending.current=null;working(false);
    input('');create(false);ack(false);reveal(false);compare(null);confirm(null);watch(false);status('');shadow.current=null;
  }
  function accept(data:Compared){
    compare(data);confirm(null);
    if(data.rows&&canonicalSafe(readLedger(data.local))===canonical(data.rows)){
      shadow.current={revision:data.revision,content:canonical(data.rows)};
    }
  }
  async function inspect(){
    const signal=begin();
    working(true);watch(false);status('正在核對版本…');confirm(null);compare(null);
    try{
      const channel=await connect(code);
      if(signal.aborted)return;
      const found=await remote(channel,signal);
      if(signal.aborted)return;
      if(raw!==snapshot())throw Error('本機剛有變更，請重新比對。');
      if(!found.revision&&!created)throw Error('找不到雲端副本，請確認配對碼。');
      if(created&&found.revision)throw Error('此配對碼已使用，請重新產生。');
      accept({channel,...found,local:raw});
      status(found.revision?'已在此裝置解密並核對版本。':'配對碼可用，尚未上傳。');
    }catch(e){if(!signal.aborted)status(message(e))}finally{if(!signal.aborted)working(false)}
  }
  async function apply(which:Confirmation){
    if(!preview||raw!==preview.local||raw!==snapshot()){status('本機已變更，請重新比對。');confirm(null);return}
    const {channel,revision}=preview;
    const signal=begin();
    working(true);watch(false);confirm(null);status('處理中…');
    try{
      if(which==='remove'){
        await remove(channel,revision,signal);
        if(signal.aborted)return;
        clear();status('已移除雲端副本，本機紀錄保留。');return;
      }
      if(which==='download'){
        const copy=await remote(channel,signal);
        if(signal.aborted)return;
        if(!copy.rows||copy.revision!==revision||canonical(copy.rows)!==canonical(preview.rows!))
          throw Error('雲端版本已變更，請重新比對。');
        replaceLedger(raw,copy.rows);
        accept({channel,...copy,local:JSON.stringify(copy.rows)});
      }else{
        const copy=await publish(channel,revision,rows,signal);
        if(signal.aborted)return;
        accept({channel,...copy,local:raw});create(false);reveal(false);
      }
      status('同步完成，已回讀並核對紀錄。');
    }catch(e){if(!signal.aborted){compare(null);status(message(e))}}finally{if(!signal.aborted)working(false)}
  }

  // Session-only and opt-in. Never resolve concurrent or empty edits by
  // choosing a winner. Leaving this page releases the in-memory key.
  const channel=preview?.channel;
  useEffect(()=>{
    if(!auto||!channel)return;
    const signal=new AbortController();
    let active=true,running=false;
    async function update(){
      if(!active||document.hidden||running||!channel||!shadow.current)return;
      running=true;
      try{
        const local=snapshot();
        const list=local===undefined?null:readLedger(local);
        if(!list||local===undefined)throw Error('暫停同步，本機無法讀取。');
        const data=await remote(channel,signal.signal);
        if(!active||snapshot()!==local)return;
        const direction=syncDirection(shadow.current,canonical(list),data.revision,data.rows?canonical(data.rows):null);
        if(direction==='conflict'||!data.rows||(!list.length||!data.rows.length)&&direction!=='equal'){
          throw Error('已暫停自動同步。兩邊同時有變更或有一邊清空，請手動比對。');
        }
        if(direction==='download'){
          replaceLedger(local,data.rows);accept({channel,...data,local:JSON.stringify(data.rows)});status('已取得另一台裝置的變更。');
        }else if(direction==='upload'){
          const copy=await publish(channel,data.revision,list,signal.signal);
          if(active){accept({channel,...copy,local});status('本機變更已加密同步。')}
        }else if(data.revision!==shadow.current.revision){
          accept({channel,...data,local});
        }
      }catch(e){if(active){watch(false);compare(null);status(message(e))}}
      finally{running=false}
    }
    const first=setTimeout(update,2600);
    const loop=setInterval(update,60000);
    document.addEventListener('visibilitychange',update);
    return ()=>{active=false;signal.abort();clearTimeout(first);clearInterval(loop);document.removeEventListener('visibilitychange',update)};
  },[auto,channel,raw]);

  return <details className="wp-card wi-card wi-sync" onToggle={e=>{if(!e.currentTarget.open)clear()}}>
    <summary><Cloud size={17}/> 跨裝置同步 · {auto?'此頁開啟時自動更新':'選用'}</summary>
    <p>僅同步成交與關聯編號。帳本先在裝置上加密，配對碼不會傳送或儲存。任何持碼者皆可讀寫副本，請私下保管，遺失無法找回。收藏、提醒與追蹤仍在各裝置。</p>
    {!supported?<p>請使用支援加密的瀏覽器開啟 HTTPS 正式站。</p>:<>
      <div className="wi-buttons">
        <button className="wi-button" type="button" disabled={busy||auto} onClick={()=>{clear();input(pairingCode());create(true);reveal(true)}}>產生新配對碼</button>
        <button className="wi-button" type="button" disabled={busy} onClick={clear}>清除此頁配對碼</button>
      </div>
      <label>配對碼
        <input type={visible?'text':'password'} autoComplete="off" autoCorrect="off" autoCapitalize="none" spellCheck={false}
          placeholder="在另一台裝置貼上配對碼" value={code} readOnly={created||auto||busy} maxLength={60}
          onChange={e=>{input(e.target.value);compare(null);confirm(null);status('')}}/>
      </label>
      <div className="wi-buttons">
        <button type="button" className="wi-button" onClick={()=>reveal(!visible)}>{visible?<EyeOff size={16}/>:<Eye size={16}/>}{visible?'隱藏':'顯示'}</button>
        {created&&<button type="button" className="wi-button" onClick={async()=>{
          try{await navigator.clipboard.writeText(code);status('已複製，請保存在安全的位置。')}
          catch{status('無法使用剪貼簿，請選取整段配對碼複製。')}
        }}>複製配對碼</button>}
        <button type="button" className="wi-button" disabled={busy||!code||auto} onClick={inspect}>比對版本</button>
      </div>
      {created&&<label className="wi-check"><input type="checkbox" checked={safe} onChange={e=>ack(e.target.checked)}/>已妥善保存新配對碼</label>}
      {preview&&<>
        <p>本機 {rows.length} 筆 · {preview.rows?'雲端 '+preview.rows.length+' 筆 · 第 '+preview.revision+' 版':'尚無雲端副本'}{match?' · 內容一致':''}</p>
        {preview.rows&&!match&&<details><summary>檢視雲端成交再決定</summary><div className="wi-preview">
          {preview.rows.map(t=><p key={t.id}>{t.date} · {t.ticker} {t.side==='buy'?'買入':'賣出'} {t.quantity} × {t.price} · 費用 {t.fee}{t.plan?' · '+t.plan:''}</p>)}
        </div></details>}
        {match&&<label className="wi-check"><input type="checkbox" disabled={busy} checked={auto} onChange={e=>watch(e.target.checked)}/>
          在持股頁開啟期間自動同步，約每分鐘核對一次</label>}
        {auto&&!match&&<button className="wi-button" type="button" onClick={()=>watch(false)}>暫停自動同步</button>}
        {preview.local!==raw&&!auto&&<p className="wp-warning">本機已變更，請重新比對。</p>}
        {!auto&&preview.local===raw&&!action&&<div className="wi-buttons">
          {!match&&<button type="button" disabled={busy||created&&!safe} className="wi-button" onClick={()=>confirm('upload')}>
            {preview.rows?'上傳此裝置版本':'建立加密副本'}</button>}
          {!match&&preview.rows&&<button type="button" disabled={busy} className="wi-button" onClick={()=>confirm('download')}>採用雲端版本</button>}
          {preview.rows&&<button className="wi-button danger" type="button" disabled={busy} onClick={()=>confirm('remove')}>移除雲端副本</button>}
        </div>}
        {!auto&&action&&<div className="wi-buttons">
          <p className="wp-warning">{labels[action]}，{action==='remove'?'其他裝置將無法再下載。':action==='upload'&&!preview.revision?'只傳送密文。':'將覆寫原有紀錄，無法復原。'}</p>
          <button type="button" className="wi-button" onClick={()=>confirm(null)}>返回</button>
          <button type="button" className="wi-button" disabled={busy||created&&!safe} onClick={()=>apply(action)}>確認{labels[action]}</button>
        </div>}
      </>}
      <p role="status">{note}</p>
    </>}
  </details>;
}
function canonicalSafe(rows:Trade[]|null){
  try{return rows?canonical(rows):null}catch{return null}
}
