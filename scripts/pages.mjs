// Use the production build in out/. Pages uses the portable HTML plus same-origin push and installation assets.
import {execFileSync} from 'node:child_process';
import {copyFileSync,existsSync,mkdtempSync,readFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';

const mode=process.argv[2];
if(!['--check','--update'].includes(mode))throw Error('Choose --check or --update');
const root=fileURLToPath(new URL('../',import.meta.url));
if(!existsSync(join(root,'out','index.html'))) throw Error('Run npm run build before exporting Pages');
const temp=mkdtempSync(join(tmpdir(),'wzytrade-pages-'));
try {
  execFileSync(process.execPath,['scripts/portable.mjs',temp,'--online'],{cwd:root,stdio:'inherit'});
  for(const name of ['index.html','sw.js','manifest.webmanifest','alpha-192.png','alpha-512.png']){
    const produced=join(name==='index.html'?temp:join(root,'out'),name);
    const published=join(root,'docs',name);
    if(existsSync(published)&&readFileSync(produced).equals(readFileSync(published))){
      console.log('Pages output matches docs/'+name+'.');
    }else if(mode==='--update'){
      copyFileSync(produced,published);
      console.log('Updated docs/'+name+' locally. Review before publishing.');
    }else{
      console.error('Pages output differs at '+name+'. Build and review changes before using npm run pages:update.');
      process.exitCode=1;
    }
  }
} finally {
  rmSync(temp,{recursive:true,force:true});
}
