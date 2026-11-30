import { build } from 'esbuild';
import { cp, mkdir, readFile, rm } from 'node:fs/promises';
import {execFileSync} from 'node:child_process';
await build({entryPoints:['src/ui/points-ui.tsx'],outfile:'public/points-ui.js',platform:'browser',format:'esm',bundle:true,minify:true,define:{'process.env.NODE_ENV':'"production"'}});
await build({entryPoints:['src/ui/landing.tsx'],outfile:'public/landing.js',platform:'browser',format:'esm',bundle:true,minify:true,define:{'process.env.NODE_ENV':'"production"'}});
await build({entryPoints:['src/ui/consoles.tsx'],outfile:'public/consoles.js',platform:'browser',format:'esm',bundle:true,minify:true,define:{'process.env.NODE_ENV':'"production"'}});
await build({entryPoints:['src/ui/byte-ui.tsx'],outfile:'public/byte-ui.js',platform:'browser',format:'esm',bundle:true,minify:true,define:{'process.env.NODE_ENV':'"production"'}});
await build({entryPoints:['src/ui/static-brand.ts'],outfile:'public/brand-ui.js',platform:'browser',format:'esm',bundle:true,minify:true});
await build({entryPoints:['src/ui/streamer-app.tsx'],outfile:'public/streamer-ui.js',platform:'browser',format:'esm',bundle:true,minify:true,define:{'process.env.NODE_ENV':'"production"'}});
await build({entryPoints:['src/ui/plot-market-entry.tsx'],outfile:'public/plot-markets.js',platform:'browser',format:'esm',bundle:true,minify:true,define:{'process.env.NODE_ENV':'"production"'}});
await cp('node_modules/@pollar/react/dist/index.css','public/pollar-react.css');
await build({entryPoints:['src/ui/shared-market-entry.tsx'],outfile:'public/shared-market-preview.js',platform:'browser',format:'esm',bundle:true,minify:true,define:{'process.env.NODE_ENV':'"production"'}});
await build({entryPoints:['src/ui/mobile-entry.tsx'],outfile:'public/mobile-app.js',platform:'browser',format:'esm',bundle:true,minify:true,define:{'process.env.NODE_ENV':'"production"'}});
await build({entryPoints:['src/ui/navbar-options.tsx'],outfile:'public/navbar-options.js',platform:'browser',format:'esm',bundle:true,minify:true,define:{'process.env.NODE_ENV':'"production"'}});
await build({entryPoints:['src/ui/catalog.tsx'],outfile:'public/catalog.js',platform:'browser',format:'esm',bundle:true,minify:true,define:{'process.env.NODE_ENV':'"production"'}});
await build({entryPoints:['src/ui/resolution.tsx'],outfile:'public/resolution.js',platform:'browser',format:'esm',bundle:true,minify:true,define:{'process.env.NODE_ENV':'"production"'}});
await build({entryPoints:['src/ui/payout-showcase.tsx'],outfile:'public/payout-showcase.js',platform:'browser',format:'esm',bundle:true,minify:true,define:{'process.env.NODE_ENV':'"production"'}});
execFileSync('./node_modules/.bin/tailwindcss',['-i','src/ui/theme.css','-o','public/points-ui.css','--minify'],{stdio:'inherit'});
await build({entryPoints:['src/ui/surfaces.tsx'],outfile:'public/surfaces.js',platform:'browser',format:'esm',bundle:true,minify:true,define:{'process.env.NODE_ENV':'"production"'}});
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
