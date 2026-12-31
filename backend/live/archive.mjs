import {settle} from './forward.mjs';

const dayPattern=/^\d{4}-\d\d-\d\d$/;
const pathFor=(day,n)=>'history/'+day+'/r'+n+'.json';
const outcomePath=day=>'forward/'+day+'/r1.json';
function validateManifest(manifest) {
  if(!manifest||manifest.schema!==1||!Array.isArray(manifest.entries))throw Error('Invalid manifest');
  let day='',revision=0;
  for(const item of manifest.entries){
    if(day!==item.asOf)revision=0;
    if(!dayPattern.test(item.asOf)||item.asOf<day||item.revision!==++revision||
      item.path!==pathFor(item.asOf,revision)||!Number.isFinite(Date.parse(item.publishedAt)))
      throw Error('Invalid manifest');
    day=item.asOf;
  }
  return manifest.entries;
}

function upgrade(current,next) {
  if(['weightsSha256','model','features'].some(k=>current.version[k]!==next.version[k]))
    throw Error('Incompatible model');
  // A temporary network failure may not erase a previously available
  // signal. A same-day repair must retain all rows and improve coverage.
  let improved=false;
  for(const [period,h] of Object.entries(current.horizons)){
    const rows=next.horizons[period].rows;
    if(Object.keys(h.rows).some(s=>!rows[s]))return false;
    improved ||= next.horizons[period].count>h.count;
  }
  if(current.splitVerified.some(s=>!next.splitVerified.includes(s)))return false;
  if(Object.keys(next.issues).some(s=>!current.issues[s]))return false;
  return improved||Object.keys(current.issues).some(s=>!next.issues[s]);
}

export function leanTrends(doc){
  const {asOf,source,closeAt,sessions,trends,revision,publishedAt,version}=doc;
  const counts=Object.fromEntries(Object.entries(doc.horizons).map(([period,s])=>[period,s.count]));
  return {asOf,source,closeAt,sessions,trends,counts,revision,publishedAt,version};
}

// 'read' returns null for confirmed absence only, never for a transport
// error. Immutable writes use upsert:false. An interrupted commit is resumed
// by adopting the existing archive object before changing the public index.
export async function release({store,doc,clock=Date.now,repairDeadline=null}){
  const {asOf}=doc;
  const close=Date.parse(doc.closeAt);
  if(!dayPattern.test(asOf)||!Number.isFinite(close)||new Date(close).toISOString().slice(0,10)!==asOf)
    throw Error('Stale session');
  const manifest=await store.read('manifest.json')??{schema:1,entries:[]};
  const entries=validateManifest(manifest);
  const head=entries.at(-1);
  const prior=await store.read('close.json');
  if(head?.asOf>asOf||prior?.asOf>asOf||prior?.revision&&(!head||prior.asOf>head.asOf||
    prior.asOf===head.asOf&&prior.revision>head.revision))throw Error('Stale session');
  const before=entries.length;
  let current=null;
  if(head?.asOf===asOf){
    current=await store.read(head.path);
    if(current?.revision!==head.revision||current.asOf!==asOf||current.publishedAt!==head.publishedAt)
      throw Error('Missing archive');
  }
  // At most one unindexed object can exist with the rolling writer lease.
  for(let i=0;i<2;i++){
    const revision=(current?.revision??0)+1;
    const path=pathFor(asOf,revision);
    const orphan=await store.read(path);
    if(orphan) {
      if(orphan.asOf!==asOf||orphan.revision!==revision||!orphan.version?.inputSha256||
        !Number.isFinite(Date.parse(orphan.publishedAt)))throw Error('Invalid archive');
      current=orphan;
    } else {
      if(current&&!upgrade(current,doc))break;
      const now=clock();
      const amendment=Number.isFinite(repairDeadline)&&current&&doc.amendment?.parent===current.revision&&
        doc.amendment?.added?.length>0&&now>=close+6*3600000&&now<=close+22*3600000&&now<repairDeadline;
      if(!Number.isFinite(now)||now<close+45*60000||now>close+5*3600000&&!amendment)
        throw Error('Outside release window');
      current={...doc,revision,publishedAt:new Date(now).toISOString()};
      await store.write(path,current,{once:true});
    }
    entries.push({asOf,revision,publishedAt:current.publishedAt,path});
    if(!orphan)break;
  }
  if(entries.length!==before)await store.write('manifest.json',manifest);
  if(prior?.asOf!==asOf||prior.revision!==current.revision||prior.version?.inputSha256!==current.version.inputSha256)
    await store.write('close.json',current);
  const trends=await store.read('trends.json');
  if(trends?.asOf!==asOf||trends.revision!==current.revision)
    await store.write('trends.json',leanTrends(current));
  return {doc:current,entries};
}

export async function settleRelease({store,vault,entries,doc,histories,openAt}){
  const readClose=async signal=>{
    const first=entries.find(e=>e.asOf===signal&&e.revision===1);
    if(!first)return null;
    const original=await store.read(first.path);
    if(!original||original.asOf!==signal||original.revision!==1||original.publishedAt!==first.publishedAt)
      throw Error('Missing archive');
    return original;
  };
  const path=outcomePath(doc.asOf);
  // First completed measurements never change, even if the current-day
  // close file later receives more symbols. The envelope also permits
  // recovery after a failed upload of the rolling state or public report.
  let prior=await vault.read('state.json');
  if(prior?.asOf>doc.asOf)throw Error('Stale session');
  let result=await vault.read(path);
  if(!result){
    // The previous run might have persisted its immutable envelope and
    // exhausted its retry window before refreshing the rolling pointer.
    const previous=entries.findLast(entry=>entry.asOf<doc.asOf);
    if(previous&&(!prior||prior.asOf<previous.asOf)){
      const saved=await vault.read(outcomePath(previous.asOf));
      if(saved&&saved.state?.asOf!==previous.asOf)throw Error('Invalid settlement');
      prior=saved?.state??prior;
    }
    result=await settle({doc,histories,readClose,openAt,readState:()=>prior});
    if(!result.outcomes)throw Error('Missing outcomes');
    await vault.write(path,result,{once:true});
  }
  if(result.state?.asOf!==doc.asOf||result.report?.asOf!==doc.asOf)throw Error('Invalid settlement');
  await vault.write('state.json',result.state);
  await store.write('forward.json',result.report);
  return result.report;
}
