export function downloadCsv(filename:string,cells:unknown[][]){
  const quote=(v:unknown)=>{
    let s=String(v??'');if(typeof v==='string'&&/^\s*[=+@-]/.test(v))s="'"+s;
    return '"'+s.replaceAll('"','""')+'"';
  };
  const url=URL.createObjectURL(new Blob(['\uFEFF'+cells.map(r=>r.map(quote).join(',')).join('\r\n')],{type:'text/csv;charset=utf-8'}));
  const a=document.createElement('a');a.href=url;a.download=filename;a.click();
  setTimeout(()=>URL.revokeObjectURL(url),2000);
}
