import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import type {Metafile} from 'esbuild';
import {assertReleaseRefs,assetsMetaTag,hashedName,imagePreloadTag,injectHead,modulePreloadTag,rewriteCssUrls,initialClosure,rewriteHtmlRefs,staticClosure} from '../scripts/static-release.js';

const bytes=new TextEncoder().encode('inter bytes');
const hash=createHash('sha256').update(bytes).digest('hex').slice(0,12);
const published=(map:Record<string,string>)=>(path:string)=>map[path];

test('hashedName puts 12 hex of the content before the extension and keeps the directory',()=>{
 assert.equal(hashedName('/fonts/inter.woff2',bytes),`/fonts/inter.${hash}.woff2`);
 assert.equal(hashedName('/landing.js',bytes),`/landing.${hash}.js`);
 assert.equal(hashedName('/a/b.c/d.min.css',bytes),`/a/b.c/d.min.${hash}.css`);
 assert.notEqual(hashedName('/x.css',new TextEncoder().encode('other')),hashedName('/x.css',bytes));
});

test('rewriteCssUrls resolves relative and absolute urls and leaves the rest',()=>{
 const publish=published({'/fonts/inter.woff2':'/fonts/inter.aaaaaaaaaaaa.woff2','/explorations/fraunces.woff2':'/explorations/fraunces.bbbbbbbbbbbb.woff2','/brand/mascot-watching.webp':'/brand/mascot-watching.cccccccccccc.webp'});
 const css=[
  "@font-face{src:url('./fonts/inter.woff2') format('woff2')}",
  '@font-face{src:url("/fonts/inter.woff2")}',
  '.a{background:url(/brand/mascot-watching.webp)}',
  '.b{background:url( "/brand/mascot-watching.webp?x=1#f" )}',
  '.c{background:url(data:image/svg+xml;base64,AAAA)}',
  '.d{background:url(https://example.com/a.png)}',
  '.e{mask:url(#clip)}',
  '.f{background:url(/missing.png)}',
 ].join('\n');
 assert.equal(rewriteCssUrls(css,'/points-ui.css',publish),[
  "@font-face{src:url('/fonts/inter.aaaaaaaaaaaa.woff2') format('woff2')}",
  '@font-face{src:url("/fonts/inter.aaaaaaaaaaaa.woff2")}',
  '.a{background:url(/brand/mascot-watching.cccccccccccc.webp)}',
  '.b{background:url( "/brand/mascot-watching.cccccccccccc.webp?x=1#f" )}',
  '.c{background:url(data:image/svg+xml;base64,AAAA)}',
  '.d{background:url(https://example.com/a.png)}',
  '.e{mask:url(#clip)}',
  '.f{background:url(/missing.png)}',
 ].join('\n'));
 // Relative to the stylesheet that declares it.
 assert.equal(rewriteCssUrls('@font-face{src:url(fraunces.woff2)}','/explorations/21st-concepts.css',publish),'@font-face{src:url(/explorations/fraunces.bbbbbbbbbbbb.woff2)}');
});

test('rewriteHtmlRefs publishes absolute asset refs, drops ?v= and leaves relative and external ones',()=>{
 const publish=published({'/landing.js':'/landing.111111111111.js','/points-ui.css':'/points-ui.222222222222.css','/fonts/inter.woff2':'/fonts/inter.333333333333.woff2','/brand/plot-logo.webp':'/brand/plot-logo.444444444444.webp'});
 const html=[
  '<link rel="stylesheet" href="/points-ui.css?v=loading-20261204">',
  '<script type="module" src="/landing.js?v=english-1"></script>',
  '<link rel="preload" href="/fonts/inter.woff2" as="font" type="font/woff2" crossorigin>',
  '<img src="/brand/plot-logo.webp" alt="">',
  '<link rel="stylesheet" href="points-ui.css">',
  '<script src="https://static.cloudflareinsights.com/beacon.min.js"></script>',
  '<link rel="preload" as="image" imagesrcset="/brand/plot-logo.webp 480w, /brand/other.webp?v=3 960w">',
  '<a href="/app?v=1">app</a>',
  '<link rel="icon" href="/brand/unlisted.svg?v=2">',
 ].join('\n');
 assert.equal(rewriteHtmlRefs(html,publish),[
  '<link rel="stylesheet" href="/points-ui.222222222222.css">',
  '<script type="module" src="/landing.111111111111.js"></script>',
  '<link rel="preload" href="/fonts/inter.333333333333.woff2" as="font" type="font/woff2" crossorigin>',
  '<img src="/brand/plot-logo.444444444444.webp" alt="">',
  '<link rel="stylesheet" href="points-ui.css">',
  '<script src="https://static.cloudflareinsights.com/beacon.min.js"></script>',
  '<link rel="preload" as="image" imagesrcset="/brand/plot-logo.444444444444.webp 480w, /brand/other.webp 960w">',
  '<a href="/app?v=1">app</a>',
  '<link rel="icon" href="/brand/unlisted.svg">',
 ].join('\n'));
});

const metafile={inputs:{},outputs:{
 'public/mobile-app.js':{bytes:1,inputs:{},exports:[],imports:[
  {path:'public/chunks/a-AAAAAAAA.js',kind:'import-statement'},
  {path:'public/chunks/b-BBBBBBBB.js',kind:'import-statement'},
  {path:'public/chunks/lazy-LLLLLLLL.js',kind:'dynamic-import'},
  {path:'node:fs',kind:'require-call',external:true},
 ]},
 'public/chunks/a-AAAAAAAA.js':{bytes:1,inputs:{},exports:[],imports:[{path:'public/chunks/c-CCCCCCCC.js',kind:'import-statement'},{path:'public/chunks/b-BBBBBBBB.js',kind:'import-statement'}]},
 'public/chunks/b-BBBBBBBB.js':{bytes:1,inputs:{},exports:[],imports:[{path:'public/chunks/c-CCCCCCCC.js',kind:'import-statement'}]},
 'public/chunks/c-CCCCCCCC.js':{bytes:1,inputs:{},exports:[],imports:[{path:'public/chunks/lazy-LLLLLLLL.js',kind:'dynamic-import'}]},
 'public/chunks/lazy-LLLLLLLL.js':{bytes:1,inputs:{},exports:[],imports:[{path:'public/chunks/only-lazy-ZZZZZZZZ.js',kind:'import-statement'}]},
 'public/landing.js':{bytes:1,inputs:{},exports:[],imports:[]},
}} as unknown as Metafile;

test('staticClosure follows only import-statement',()=>{
 assert.deepEqual(staticClosure(metafile,'public/mobile-app.js'),['/chunks/a-AAAAAAAA.js','/chunks/c-CCCCCCCC.js','/chunks/b-BBBBBBBB.js']);
 assert.deepEqual(staticClosure(metafile,'public/landing.js'),[]);
});

const appMetafile={inputs:{},outputs:{
 'public/mobile-app.js':{bytes:1,inputs:{},exports:[],imports:[
  {path:'public/chunks/shared-SSSSSSSS.js',kind:'import-statement'},
  {path:'public/chunks/crossmint-CCCCCCCC.js',kind:'dynamic-import'},
  {path:'public/chunks/mobile-main-MMMMMMMM.js',kind:'dynamic-import'},
 ]},
 'public/chunks/shared-SSSSSSSS.js':{bytes:1,inputs:{},exports:[],imports:[]},
 'public/chunks/crossmint-CCCCCCCC.js':{bytes:1,inputs:{},exports:[],entryPoint:'src/ui/crossmint-runtime.tsx',imports:[{path:'public/chunks/only-crossmint-XXXXXXXX.js',kind:'import-statement'}]},
 'public/chunks/mobile-main-MMMMMMMM.js':{bytes:1,inputs:{},exports:[],entryPoint:'src/ui/mobile-main.tsx',imports:[
  {path:'public/chunks/react-RRRRRRRR.js',kind:'import-statement'},
  {path:'public/chunks/shared-SSSSSSSS.js',kind:'import-statement'},
  {path:'public/chunks/later-LLLLLLLL.js',kind:'dynamic-import'},
 ]},
 'public/chunks/react-RRRRRRRR.js':{bytes:1,inputs:{},exports:[],imports:[]},
}} as unknown as Metafile;

test('initialClosure adds the unconditional startup chunk and its static closure, and nothing lazy',()=>{
 assert.deepEqual(initialClosure(appMetafile,'public/mobile-app.js','src/ui/mobile-main.tsx'),['/chunks/shared-SSSSSSSS.js','/chunks/mobile-main-MMMMMMMM.js','/chunks/react-RRRRRRRR.js']);
 assert.throws(()=>initialClosure(appMetafile,'public/mobile-app.js','src/ui/gone.tsx'),/does not import src\/ui\/gone\.tsx/);
 assert.throws(()=>initialClosure(metafile,'public/landing.js','src/ui/mobile-main.tsx'),/does not import/);
});

test('injectHead puts one tag per line before </head> and needs a head',()=>{
 const tags=[modulePreloadTag('/chunks/a-AAAAAAAA.js'),assetsMetaTag({'/a.webp':"/a.'1.webp"})];
 assert.equal(injectHead('<html><head><title>x</title></head><body></body></html>',tags),`<html><head><title>x</title>\n${tags.join('\n')}\n</head><body></body></html>`);
 assert.equal(tags[0],'<link rel="modulepreload" href="/chunks/a-AAAAAAAA.js">');
 assert.equal(tags[1],`<meta name="plot-assets" content='{"/a.webp":"/a.&#39;1.webp"}'>`);
 assert.throws(()=>injectHead('<html></html>',tags),/head/);
 assert.equal(imagePreloadTag({srcSet:'/w-525.webp 525w, /w-1050.webp 1050w',sizes:'(min-width: 432px) 640px, calc(160vw - 51px)'}),'<link rel="preload" as="image" imagesrcset="/w-525.webp 525w, /w-1050.webp 1050w" imagesizes="(min-width: 432px) 640px, calc(160vw - 51px)" fetchpriority="high">');
});

test('assertReleaseRefs rejects ?v= and missing assets',()=>{
 const exists=(path:string)=>['/landing.111111111111.js','/points-ui.css'].includes(path);
 assertReleaseRefs('<link href="/points-ui.css"><script src="/landing.111111111111.js"></script><a href="/app">','index.html',exists);
 assert.throws(()=>assertReleaseRefs('<link href="/points-ui.css?v=1">','index.html',exists),/index\.html: .*\?v=/);
 assert.throws(()=>assertReleaseRefs('<script src="/gone.222222222222.js"></script>','app.html',exists),/app\.html: \/gone\.222222222222\.js/);
 assert.throws(()=>assertReleaseRefs('<link rel="preload" as="image" imagesrcset="/landing.111111111111.js 1x, /nope.webp 2x">','app.html',exists),/app\.html: \/nope\.webp/);
 // Relative and external refs are not release assets.
 assertReleaseRefs('<link href="relative.css"><script src="https://example.com/x.js"></script>','x.html',exists);
});

type Brand=typeof import('../src/brand.js');
/** A fresh copy of src/brand.ts: assetUrl reads the page's meta once, so each case needs its own module. */
const brandWith=async(content:string|undefined,tag:string)=>{
 const globals=globalThis as {document?:unknown};
 const before=globals.document;
 globals.document=content===undefined?undefined:{querySelector:(selector:string)=>selector==='meta[name="plot-assets"]'?{content}:null};
 try{return await import(`../src/brand.js?${tag}`) as Brand;}finally{globals.document=before;}
};

test('assetUrl returns the plain path without the meta',async()=>{
 const brand=await brandWith(undefined,'plain');
 assert.equal(brand.assetUrl('/brand/plot-logo.webp'),'/brand/plot-logo.webp');
 assert.equal(brand.plotBrand.logo,'/brand/plot-logo.webp');
 const noMeta=await brandWith('',`empty`);
 assert.equal(noMeta.assetUrl('/brand/plot-logo.webp'),'/brand/plot-logo.webp');
 assert.equal(brand.plotBrand.wordmark.src,'/brand/plot-wordmark-1050.webp');
 assert.equal(brand.plotBrand.wordmark.srcSet,'/brand/plot-wordmark-525.webp 525w, /brand/plot-wordmark-1050.webp 1050w, /brand/plot-wordmark-1575.webp 1575w');
});

test('assetUrl reads the published name from the meta',async()=>{
 const names=Object.fromEntries(['/brand/plot-logo.webp','/brand/plot-wordmark-525.webp','/brand/plot-wordmark-1050.webp','/brand/plot-wordmark-1575.webp','/brand/mascot-watching.webp','/brand/lol/victory.webp','/brand/lol/kills.webp','/brand/lol/assists.webp','/brand/lol/defeat.webp'].map((path,index)=>[path,path.replace('.webp',`.${String(index+1).repeat(12)}.webp`)]));
 const brand=await brandWith(JSON.stringify(names),'meta');
 assert.equal(brand.assetUrl('/brand/plot-logo.webp'),'/brand/plot-logo.111111111111.webp');
 assert.equal(brand.assetUrl('/brand/unlisted.webp'),'/brand/unlisted.webp');
 assert.equal(brand.plotBrand.logo,'/brand/plot-logo.111111111111.webp');
 assert.deepEqual(brand.brandAssetPaths,Object.keys(names));
 assert.deepEqual(brand.plotBrand.wordmark,{src:names['/brand/plot-wordmark-1050.webp'],srcSet:`${names['/brand/plot-wordmark-525.webp']} 525w, ${names['/brand/plot-wordmark-1050.webp']} 1050w, ${names['/brand/plot-wordmark-1575.webp']} 1575w`,sizes:'(min-width: 432px) 640px, calc(160vw - 51px)',width:1575,height:886});
});
