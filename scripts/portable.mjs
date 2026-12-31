/** Build the same desk as a portable static HTML file, after next build.
 * No network fetches, production routes or identity dependencies.
 * Usage: node scripts/portable.mjs /path/to/private-output
 */
import fs from 'node:fs';
import path from 'node:path';
import {build} from 'esbuild';
if(!process.argv[2])throw Error('An empty output directory is required');
const dest=path.resolve(process.argv[2]);
if(fs.existsSync(dest)&&fs.readdirSync(dest).length)throw Error('Output directory not empty');
fs.mkdirSync(dest,{recursive:true});
const txt=f=>fs.readFileSync(f,'utf8');
const data=(p,mime)=>'data:'+mime+';base64,'+fs.readFileSync(p).toString('base64');
const icon=data('out/alpha-icon.svg','image/svg+xml');
const links=[...txt('out/index.html').matchAll(/rel="stylesheet" href="([^"]+)"/g)];
if(!links.length)throw Error('Missing CSS');
const css=links.map(([,file])=>txt('out'+file)).join('\n').replace(/\/fonts\/[\w-]+\.woff2/g,src=>data('out'+src,'font/woff2'));
const result=await build({
 stdin:{contents:"import {createRoot} from 'react-dom/client'; import Home from './app/page'; createRoot(document.getElementById('root')).render(<Home/>);",loader:'tsx',resolveDir:process.cwd()},
 platform:'browser',format:'iife',target:['es2020'],write:false,bundle:true,minify:true,
 jsx:'automatic',define:{'process.env.NODE_ENV':'"production"'},loader:{'.css':'empty'},legalComments:'inline'
});
const js=result.outputFiles[0].text.replaceAll('./alpha-icon.svg',icon).replaceAll('./cases.html','?view=cases').replaceAll(/<\/script/ig,'<\\/script');
const notices=['public/fonts/LICENSE.txt','node_modules/react/LICENSE','node_modules/react-dom/LICENSE','node_modules/lucide-react/LICENSE'].map(f=>txt(f)).join('\n\n').replaceAll('--','–');
const online=process.argv.includes('--online');
const feeds=['wzytrade-daily-public/daily.json','wzytrade-live-public/market.json','wzytrade-live-public/close.json']
  .map(path=>'https://yrxbzteencnzfxtiwvwf.supabase.co/storage/v1/object/public/'+path);
const frames=online?"'self' https://www.tradingview-widget.com":"'self'";
for(const name of ['health.json','forward.json','trends.json','charts.json','risk.json','performance.json','manifest.json','history/'])
  feeds.push(feeds[2].replace('close.json',name));
feeds.push('https://yrxbzteencnzfxtiwvwf.supabase.co/functions/v1/wzy-notify-v31');
const reads=online?feeds.join(' '):"'none'";
const out=`<!doctype html><html lang="zh-Hant-TW"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; img-src data: blob: 'self'; manifest-src 'self'; worker-src 'self'; font-src data:; frame-src ${frames}; connect-src ${reads}; base-uri 'none'; form-action 'none'">
<meta name="apple-mobile-web-app-capable" content="yes"><meta name="apple-mobile-web-app-title" content="WzyTrade"><meta name="apple-mobile-web-app-status-bar-style" content="black"><link rel="apple-touch-icon" href="`+data('out/apple-touch-icon.png','image/png')+`">
<meta name="theme-color" content="#0b1018"><meta name="color-scheme" content="dark"><link rel="icon" href="`+JSON.stringify(icon).slice(1,-1)+`">
<title>WzyTrade｜美股策略研究與模擬投組</title><meta name="description" content="互動式量化研究作品，查看美股行情、盤後統計、逐年驗證和模擬投組。">
<style>`+css+`</style></head><body><div id="root"><noscript>請開啟 JavaScript 使用互動式研究工作台。</noscript></div>
<script>if(location.protocol==='https:'){
const link=document.createElement('link');link.rel='manifest';link.href='./manifest.webmanifest';document.head.append(link);
}
if(new URLSearchParams(location.search).get('view')==='cases'){
const view=document.createElement('iframe');view.title="工程案例集";view.style="position:fixed;inset:0;width:100%;height:100%;border:0";view.srcdoc=`+JSON.stringify(txt('public/cases.html')).replaceAll('<','\\u003c')+`;document.body.append(view);
}else{`+js+`}</script><!--\n`+notices+`\n--></body></html>`;
const checked=feeds.reduce((html,url)=>html.replaceAll(url,''),out);
if(/\/_next\/|alphaswing-15-desk|supabase\.co|service_role|chatgpt\.site|\/api\/desk|\/fonts\/geist|\.\/cases\.html|\.\/alpha-icon\.svg|eyJhbG/.test(checked))throw Error('Check embedded assets');
fs.writeFileSync(path.join(dest,'index.html'),out,{flag:'wx'});
console.log('Single-file export',Buffer.byteLength(out),'bytes');
