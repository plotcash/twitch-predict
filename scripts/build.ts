import { build } from 'esbuild';
import { cp, mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {execFileSync} from 'node:child_process';
// Lazy screens (the Crossmint SDK) land in public/chunks; it is rebuilt from scratch each time.
await rm('public/chunks',{recursive:true,force:true});
// Crossmint's SDK imports Node's crypto on Node-only paths; browsers get a WebCrypto shim.
await build({entryPoints:{'lol-operator':'src/ui/lol-operator.tsx'},outdir:'public',platform:'browser',format:'esm',bundle:true,minify:true,define:{'process.env.NODE_ENV':'"production"'}});
await build({entryPoints:{'landing':'src/ui/landing.tsx'},outdir:'public',splitting:true,chunkNames:'chunks/[name]-[hash]',platform:'browser',alias:{crypto:'./src/ui/shims/node-crypto.ts'},format:'esm',bundle:true,minify:true,define:{'process.env.NODE_ENV':'"production"'}});
await build({entryPoints:{'brand-ui':'src/ui/static-brand.ts'},outdir:'public',splitting:true,chunkNames:'chunks/[name]-[hash]',platform:'browser',alias:{crypto:'./src/ui/shims/node-crypto.ts'},format:'esm',bundle:true,minify:true});
await build({entryPoints:{'streamer-ui':'src/ui/streamer-app.tsx'},outdir:'public',splitting:true,chunkNames:'chunks/[name]-[hash]',platform:'browser',alias:{crypto:'./src/ui/shims/node-crypto.ts'},format:'esm',bundle:true,minify:true,define:{'process.env.NODE_ENV':'"production"'}});
await build({entryPoints:{'plot-markets':'src/ui/plot-market-entry.tsx'},outdir:'public',splitting:true,chunkNames:'chunks/[name]-[hash]',platform:'browser',alias:{crypto:'./src/ui/shims/node-crypto.ts'},format:'esm',bundle:true,minify:true,define:{'process.env.NODE_ENV':'"production"'}});
await build({entryPoints:{'shared-market-preview':'src/ui/shared-market-entry.tsx'},outdir:'public',splitting:true,chunkNames:'chunks/[name]-[hash]',platform:'browser',alias:{crypto:'./src/ui/shims/node-crypto.ts'},format:'esm',bundle:true,minify:true,define:{'process.env.NODE_ENV':'"production"'}});
await build({entryPoints:{'mobile-app':'src/ui/mobile-entry.tsx'},outdir:'public',splitting:true,chunkNames:'chunks/[name]-[hash]',platform:'browser',alias:{crypto:'./src/ui/shims/node-crypto.ts'},format:'esm',bundle:true,minify:true,define:{'process.env.NODE_ENV':'"production"'}});
await build({entryPoints:{'navbar-options':'src/ui/navbar-options.tsx'},outdir:'public',splitting:true,chunkNames:'chunks/[name]-[hash]',platform:'browser',alias:{crypto:'./src/ui/shims/node-crypto.ts'},format:'esm',bundle:true,minify:true,define:{'process.env.NODE_ENV':'"production"'}});
await build({entryPoints:{'catalog':'src/ui/catalog.tsx'},outdir:'public',splitting:true,chunkNames:'chunks/[name]-[hash]',platform:'browser',alias:{crypto:'./src/ui/shims/node-crypto.ts'},format:'esm',bundle:true,minify:true,define:{'process.env.NODE_ENV':'"production"'}});
await build({entryPoints:{'resolution':'src/ui/resolution.tsx'},outdir:'public',splitting:true,chunkNames:'chunks/[name]-[hash]',platform:'browser',alias:{crypto:'./src/ui/shims/node-crypto.ts'},format:'esm',bundle:true,minify:true,define:{'process.env.NODE_ENV':'"production"'}});
await build({entryPoints:{'payout-showcase':'src/ui/payout-showcase.tsx'},outdir:'public',splitting:true,chunkNames:'chunks/[name]-[hash]',platform:'browser',alias:{crypto:'./src/ui/shims/node-crypto.ts'},format:'esm',bundle:true,minify:true,define:{'process.env.NODE_ENV':'"production"'}});
execFileSync('./node_modules/.bin/tailwindcss',['-i','src/ui/theme.css','-o','public/points-ui.css','--minify'],{stdio:'inherit'});
await build({entryPoints:{'surfaces':'src/ui/surfaces.tsx'},outdir:'public',splitting:true,chunkNames:'chunks/[name]-[hash]',platform:'browser',alias:{crypto:'./src/ui/shims/node-crypto.ts'},format:'esm',bundle:true,minify:true,define:{'process.env.NODE_ENV':'"production"'}});
await cp('node_modules/@paper-design/shaders/LICENSE','public/brand/Paper-Shaders-LICENSE.txt');
await cp('node_modules/@paper-design/shaders/NOTICE','public/brand/Paper-Shaders-NOTICE.txt');
await cp('src/ui/components/LICENSE.materials','public/brand/Materials-LICENSE.txt');
await cp('src/ui/vendor/opaline/LICENSE','public/brand/Opaline-LICENSE.txt');
await cp('src/ui/resolution-card.css','public/resolution-card.css');
// Replace the release tree so deleted assets cannot persist between builds.
await rm('dist', { recursive: true, force: true });
await mkdir('dist', { recursive: true });
await build({ entryPoints: ['src/server.ts'], outfile: 'dist/server.js', platform: 'node', format: 'esm', packages: 'external', bundle: true });
await cp('public', 'dist/public', { recursive: true });

await build({entryPoints:['src/cloud/server.ts','src/cloud/worker.ts','src/cloud/probe.ts'],outdir:'dist/cloud',platform:'node',format:'esm',packages:'external',bundle:true});

await cp('public','dist/web',{recursive:true});
// Keep the public privacy policy in the web release.
const privacyPolicy=await readFile('dist/web/privacy.html','utf8');
if(!privacyPolicy.includes('<h1>Privacidad de plot BETA</h1>'))throw new Error('Missing privacy policy in web release');
await cp('public/index.html','dist/web/app.html');
await cp('public/landing.html','dist/web/index.html');

// Scripts and styles are cached for hours, so each page asks for them by content: a deploy is seen at once.
const versions=new Map<string,string>();
for(const tree of ['dist/web','dist/public'])for(const name of (await readdir(tree)).filter(file=>file.endsWith('.html'))){
 const html=await readFile(`${tree}/${name}`,'utf8');
 for(const [,asset] of html.matchAll(/(?:href|src)="\/([\w./-]+\.(?:css|js))(?:\?v=[^"]*)?"/g)){
  if(!versions.has(asset))versions.set(asset,await readFile(`dist/web/${asset}`).then(bytes=>createHash('sha256').update(bytes).digest('hex').slice(0,12),()=>''));
 }
 await writeFile(`${tree}/${name}`,html.replace(/((?:href|src)="\/)([\w./-]+\.(?:css|js))(?:\?v=[^"]*)?"/g,(link,start:string,asset:string)=>versions.get(asset)?`${start}${asset}?v=${versions.get(asset)}"`:link));
}
