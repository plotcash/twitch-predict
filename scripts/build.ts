import { build } from 'esbuild';
import { cp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import {cpSync,existsSync,readdirSync,readFileSync,statSync} from 'node:fs';
import {execFileSync} from 'node:child_process';
import {brandAssetPaths,wordmarkImage} from '../src/brand.js';
import {ALREADY_HASHED,PUBLISHED_EXTENSIONS,assertReleaseRefs,assetsMetaTag,hashedName,imagePreloadTag,initialClosure,injectHead,modulePreloadTag,rewriteCssUrls,rewriteHtmlRefs,staticClosure} from './static-release.js';
// Lazy screens (the Crossmint SDK) land in public/chunks; it is rebuilt from scratch each time.
await rm('public/chunks',{recursive:true,force:true});
// Chunks each entry needs before it starts (static imports only), for the modulepreload tags of the pages that load it.
const closures=new Map<string,string[]>();
// /app's entry is tiny and imports the app (mobile-main) with an unconditional import(): that chunk is the initial JS, so the page declares it too.
const APP_STARTUP_INPUT='src/ui/mobile-main.tsx';
async function bundle(name:string,entry:string,options:Parameters<typeof build>[0],startupInput?:string){
 const {metafile}=await build({entryPoints:{[name]:entry},outdir:'public',splitting:true,metafile:true,...options});
 closures.set(`/${name}.js`,startupInput?initialClosure(metafile!,`public/${name}.js`,startupInput):staticClosure(metafile!,`public/${name}.js`));
}
// Crossmint's SDK imports Node's crypto on Node-only paths; browsers get a WebCrypto shim.
await build({entryPoints:{'lol-operator':'src/ui/lol-operator.tsx'},outdir:'public',platform:'browser',format:'esm',bundle:true,minify:true,define:{'process.env.NODE_ENV':'"production"'}});
await build({entryPoints:{'trading-operator':'src/ui/trading-operator.tsx'},outdir:'public',platform:'browser',format:'esm',bundle:true,minify:true,define:{'process.env.NODE_ENV':'"production"'}});
await bundle('landing','src/ui/landing.tsx',{chunkNames:'chunks/[name]-[hash]',platform:'browser',alias:{crypto:'./src/ui/shims/node-crypto.ts'},format:'esm',bundle:true,minify:true,define:{'process.env.NODE_ENV':'"production"'}});
await bundle('brand-ui','src/ui/static-brand.ts',{chunkNames:'chunks/[name]-[hash]',platform:'browser',alias:{crypto:'./src/ui/shims/node-crypto.ts'},format:'esm',bundle:true,minify:true});
await bundle('streamer-ui','src/ui/streamer-app.tsx',{chunkNames:'chunks/[name]-[hash]',platform:'browser',alias:{crypto:'./src/ui/shims/node-crypto.ts'},format:'esm',bundle:true,minify:true,define:{'process.env.NODE_ENV':'"production"'}});
await bundle('shared-market-preview','src/ui/shared-market-entry.tsx',{chunkNames:'chunks/[name]-[hash]',platform:'browser',alias:{crypto:'./src/ui/shims/node-crypto.ts'},format:'esm',bundle:true,minify:true,define:{'process.env.NODE_ENV':'"production"'}});
await bundle('mobile-app','src/ui/mobile-entry.tsx',{chunkNames:'chunks/[name]-[hash]',platform:'browser',alias:{crypto:'./src/ui/shims/node-crypto.ts'},format:'esm',bundle:true,minify:true,define:{'process.env.NODE_ENV':'"production"'}},APP_STARTUP_INPUT);
await bundle('navbar-options','src/ui/navbar-options.tsx',{chunkNames:'chunks/[name]-[hash]',platform:'browser',alias:{crypto:'./src/ui/shims/node-crypto.ts'},format:'esm',bundle:true,minify:true,define:{'process.env.NODE_ENV':'"production"'}});
await bundle('catalog','src/ui/catalog.tsx',{chunkNames:'chunks/[name]-[hash]',platform:'browser',alias:{crypto:'./src/ui/shims/node-crypto.ts'},format:'esm',bundle:true,minify:true,define:{'process.env.NODE_ENV':'"production"'}});
await bundle('resolution','src/ui/resolution.tsx',{chunkNames:'chunks/[name]-[hash]',platform:'browser',alias:{crypto:'./src/ui/shims/node-crypto.ts'},format:'esm',bundle:true,minify:true,define:{'process.env.NODE_ENV':'"production"'}});
await bundle('payout-showcase','src/ui/payout-showcase.tsx',{chunkNames:'chunks/[name]-[hash]',platform:'browser',alias:{crypto:'./src/ui/shims/node-crypto.ts'},format:'esm',bundle:true,minify:true,define:{'process.env.NODE_ENV':'"production"'}});
execFileSync('./node_modules/.bin/tailwindcss',['-i','src/ui/theme.css','-o','public/points-ui.css','--minify'],{stdio:'inherit'});
await cp('node_modules/@paper-design/shaders/LICENSE','public/brand/Paper-Shaders-LICENSE.txt');
await cp('node_modules/@paper-design/shaders/NOTICE','public/brand/Paper-Shaders-NOTICE.txt');
await cp('src/ui/components/LICENSE.materials','public/brand/Materials-LICENSE.txt');
await cp('src/ui/vendor/opaline/LICENSE','public/brand/Opaline-LICENSE.txt');
await cp('src/ui/resolution-card.css','public/resolution-card.css');
// Replace the release tree so deleted assets cannot persist between builds.
await rm('dist', { recursive: true, force: true });
await mkdir('dist', { recursive: true });
await build({ entryPoints: ['src/server.ts'], outfile: 'dist/server.js', platform: 'node', format: 'esm', packages: 'external', bundle: true });

await build({entryPoints:['src/cloud/server.ts','src/cloud/worker.ts','src/cloud/probe.ts','src/cloud/healthcheck.ts'],outdir:'dist/cloud',platform:'node',format:'esm',packages:'external',bundle:true});

await cp('public','dist/web',{recursive:true});
// Keep the public privacy policy in the web release.
const privacyPolicy=await readFile('dist/web/privacy.html','utf8');
if(!privacyPolicy.includes('<h1>Privacidad de plot BETA</h1>'))throw new Error('Missing privacy policy in web release');
await cp('public/index.html','dist/web/app.html');
await cp('public/landing.html','dist/web/index.html');


// Every file a page or stylesheet references is published under a name that carries its content hash, so a browser keeps it for a year
// (src/cloud/static-cache.ts). The HTML is the only thing that is revalidated and it says which name is current.
// The plain names stay: old pages in a cache, smoke.sh and the E2E harness still ask for them.
const web='dist/web';
const files=(dir:string):string[]=>readdirSync(dir).flatMap(name=>statSync(`${dir}/${name}`).isDirectory()?files(`${dir}/${name}`):[`${dir}/${name}`]);
const webPath=(file:string)=>file.slice(web.length);
const publishable=new RegExp(`\\.(?:${PUBLISHED_EXTENSIONS.join('|')})$`);
const published=new Map<string,string|undefined>();
/** Hashed name of a file of the release; the copy is made the first time something references it, so unreferenced files are not duplicated. */
function publish(path:string){
 if(published.has(path))return published.get(path);
 const file=`${web}${path}`;
 const name=!publishable.test(path)||path.startsWith('/chunks/')||ALREADY_HASHED.test(path)||!existsSync(file)?undefined:hashedName(path,readFileSync(file));
 if(name)cpSync(file,`${web}${name}`);
 published.set(path,name);
 return name;
}
// Stylesheets first: their urls are rewritten before they are hashed, because their own hash has to reflect the final content.
for(const file of files(web).filter(name=>name.endsWith('.css')&&!ALREADY_HASHED.test(name)))
 await writeFile(file,rewriteCssUrls(await readFile(file,'utf8'),webPath(file),path=>path.endsWith('.css')?undefined:publish(path)));
const assets=Object.fromEntries(brandAssetPaths.map(path=>[path,publish(path)??(()=>{throw new Error(`Missing brand asset ${path}`);})()]));
for(const file of files(web).filter(name=>name.endsWith('.html'))){
 let html=await readFile(file,'utf8');
 const name=file.slice(web.length+1);
 const entries=[...html.matchAll(/<script\b[^>]*\btype="module"[^>]*>/g)].map(([tag])=>tag.match(/\bsrc="([^"?#]+)/)?.[1]);
 const tags=[...new Set(entries.flatMap(entry=>entry?closures.get(entry)??[]:[]))].map(modulePreloadTag);
 if(name==='index.html'||name==='landing.html')tags.push(imagePreloadTag(wordmarkImage(path=>assets[path])));
 if(entries.length)tags.push(assetsMetaTag(assets));
 if(tags.length)html=injectHead(html,tags);
 html=rewriteHtmlRefs(html,publish);
 assertReleaseRefs(html,name,path=>existsSync(`${web}${path}`));
 await writeFile(file,html);
}
