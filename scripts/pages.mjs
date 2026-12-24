// Use the production build in out/. Public hosting reads only docs/index.html.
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
  const produced=join(temp,'index.html');
  const published=join(root,'docs','index.html');
  if(existsSync(published)&&readFileSync(produced).equals(readFileSync(published))){
    console.log('Pages output matches docs/index.html.');
  } else if(mode==='--update'){
    copyFileSync(produced,published);
    console.log('Updated docs/index.html locally. Review the change before publishing.');
  } else {
    console.error('Pages output differs. Check the current build and review changes before using npm run pages:update.');
    process.exitCode=1;
  }
} finally {
  rmSync(temp,{recursive:true,force:true});
}
