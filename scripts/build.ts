import { build } from 'esbuild';
import { cp, mkdir, readFile, rm } from 'node:fs/promises';
import {execFileSync} from 'node:child_process';
// Lazy screens (the Crossmint SDK) land in public/chunks; it is rebuilt from scratch each time.
await rm('public/chunks',{recursive:true,force:true});
// Crossmint's SDK imports Node's crypto on Node-only paths; browsers get a WebCrypto shim.
await build({entryPoints:{'points-ui':'src/ui/points-ui.tsx'},outdir:'public',splitting:true,chunkNames:'chunks/[name]-[hash]',platform:'browser',alias:{crypto:'./src/ui/shims/node-crypto.ts'},format:'esm',bundle:true,minify:true,define:{'process.env.NODE_ENV':'"production"'}});
await build({entryPoints:{'landing':'src/ui/landing.tsx'},outdir:'public',splitting:true,chunkNames:'chunks/[name]-[hash]',platform:'browser',alias:{crypto:'./src/ui/shims/node-crypto.ts'},format:'esm',bundle:true,minify:true,define:{'process.env.NODE_ENV':'"production"'}});
await build({entryPoints:{'consoles':'src/ui/consoles.tsx'},outdir:'public',splitting:true,chunkNames:'chunks/[name]-[hash]',platform:'browser',alias:{crypto:'./src/ui/shims/node-crypto.ts'},format:'esm',bundle:true,minify:true,define:{'process.env.NODE_ENV':'"production"'}});
await build({entryPoints:{'byte-ui':'src/ui/byte-ui.tsx'},outdir:'public',splitting:true,chunkNames:'chunks/[name]-[hash]',platform:'browser',alias:{crypto:'./src/ui/shims/node-crypto.ts'},format:'esm',bundle:true,minify:true,define:{'process.env.NODE_ENV':'"production"'}});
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
await cp('legacy-public', 'dist/legacy-public', { recursive: true });
await cp('public', 'dist/public', { recursive: true });

await build({entryPoints:['src/cloud/server.ts','src/cloud/worker.ts','src/cloud/probe.ts'],outdir:'dist/cloud',platform:'node',format:'esm',packages:'external',bundle:true});

await cp('public','dist/web',{recursive:true});
// Keep the public privacy policy in the web release.
const privacyPolicy=await readFile('dist/web/privacy.html','utf8');
if(!privacyPolicy.includes('<h1>Privacidad de plot BETA</h1>'))throw new Error('Missing privacy policy in web release');
await cp(process.env.PLOT_WEB_APP_MODE==='byte'?'public/byte.html':'public/index.html','dist/web/app.html');
await cp('public/landing.html','dist/web/index.html');
