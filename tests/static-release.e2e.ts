import {readdir,readFile} from 'node:fs/promises';
import {test,expect} from '@playwright/test';
import type {APIRequestContext} from '@playwright/test';
import {HASHED_ASSET_PATTERN,IMMUTABLE} from '../src/cloud/static-cache.js';

const hashed=new RegExp(HASHED_ASSET_PATTERN);
const pages=['/','/app'] as const;

const text=async(request:APIRequestContext,path:string)=>{
  const response=await request.get(path);
  expect(response.status(),path).toBe(200);
  return response.text();
};
const attributes=(html:string,tag:string,attribute:string)=>[...html.matchAll(new RegExp(`<${tag}\\b[^>]*>`,'g'))].flatMap(([element])=>{
  const value=element.match(new RegExp(`\\s${attribute}="([^"]*)"`))?.[1];
  return value===undefined?[]:[{element,value}];
});
const modulePreloads=(html:string)=>attributes(html,'link','href').filter(({element})=>/rel="modulepreload"/.test(element)).map(({value})=>value);
const entryScript=(html:string)=>attributes(html,'script','src').map(({value})=>value).find(value=>value.endsWith('.js'))!;

/** Files a module imports with static `import … from` / `export … from` / `import "x"`. `import("x")` is not a static import. */
const staticImports=(source:string,from:string)=>[...source.matchAll(/\b(?:import|export)\s*(?:[^"'();]*?\bfrom\s*)?["'](\.[^"']+)["']/g)].map(([,specifier])=>new URL(specifier,`http://x${from}`).pathname);

/** The unconditional `import("./mobile-main…js")` of the entry: the app code itself, which the entry requests right away. */
const startupChunk=(source:string,from:string)=>[...source.matchAll(/\bimport\(\s*["'](\.[^"']*\/mobile-main-[^"']+)["']\s*\)/g)].map(([,specifier])=>new URL(specifier,`http://x${from}`).pathname);

test('app modulepreloads equal the initial closure of mobile-app.js',async({request})=>{
  const html=await text(request,'/app');
  const entry=entryScript(html);
  expect(entry).toMatch(/^\/mobile-app\.[0-9a-f]{12}\.js$/);
  const entrySource=await text(request,entry);
  // The entry is tiny and starts the app with import(): that chunk and its static imports are the initial JS.
  const startup=startupChunk(entrySource,entry);
  expect(startup).toHaveLength(1);
  const closure=new Set<string>(startup),queue=[...startup,entry];
  for(let path=queue.shift();path;path=queue.shift())for(const dependency of staticImports(await text(request,path),path))if(!closure.has(dependency)){closure.add(dependency);queue.push(dependency);}
  const preloads=modulePreloads(html);
  expect(closure.size).toBeGreaterThan(1);
  expect(new Set(preloads).size).toBe(preloads.length);
  expect([...preloads].sort()).toEqual([...closure].sort());
  // Crossmint and the market panel arrive through conditional import(): their chunks are not declared.
  expect(preloads.some(path=>/crossmint|plot-market-panel/.test(path))).toBe(false);
  expect(preloads.every(path=>hashed.test(path))).toBe(true);
});

test('app without a session downloads the mascot once, under its hashed name',async({page})=>{
  const mascots:string[]=[];
  page.on('response',response=>{const {pathname}=new URL(response.url());if(/\/mascot-watching[^/]*\.webp$/.test(pathname))mascots.push(pathname);});
  await page.goto('/app',{waitUntil:'networkidle'});
  expect(mascots).toHaveLength(1);
  expect(mascots[0]).toMatch(hashed);
});

test('landing has no modulepreload',async({request})=>{
  expect(modulePreloads(await text(request,'/'))).toEqual([]);
});

test('every asset referenced by / and /app has a hashed name',async({request})=>{
  for(const path of pages){
    const html=await text(request,path);
    const references=[
      ...attributes(html,'link','href'),...attributes(html,'script','src'),...attributes(html,'img','src'),
    ].map(({value})=>value).filter(value=>value.startsWith('/')&&/\.(?:css|js|webp|png|jpg|svg|woff2|ico)$/.test(value));
    expect(references.length,path).toBeGreaterThan(3);
    for(const reference of references)expect(reference,`${path} references ${reference}`).toMatch(hashed);
    for(const {value} of attributes(html,'link','imagesrcset'))for(const candidate of value.split(','))expect(candidate.trim().split(/\s+/)[0]).toMatch(hashed);
    // The page tells its JS which names are current.
    const published=JSON.parse(html.match(/<meta name="plot-assets" content='([^']*)'>/)![1].replaceAll('&#39;',"'")) as Record<string,string>;
    expect(Object.keys(published)).toContain('/brand/plot-logo.webp');
    for(const [plain,name] of Object.entries(published))expect(name,plain).toMatch(hashed);
    // Stylesheets pull fonts and images by hashed name too.
    for(const sheet of attributes(html,'link','href').filter(({element})=>/rel="stylesheet"/.test(element)).map(({value})=>value))
      for(const [,url] of (await text(request,sheet)).matchAll(/url\(\s*["']?([^"')\s]+)["']?\s*\)/g))if(!url.startsWith('data:')&&!url.startsWith('#'))expect(url,`${sheet} references ${url}`).toMatch(hashed);
  }
});

test('no release html contains ?v=',async()=>{
  const walk=async(dir:string):Promise<string[]>=>(await Promise.all((await readdir(dir,{withFileTypes:true})).map(entry=>entry.isDirectory()?walk(`${dir}/${entry.name}`):[`${dir}/${entry.name}`]))).flat();
  const htmls=(await walk('dist/web')).filter(file=>file.endsWith('.html'));
  expect(htmls.length).toBeGreaterThan(10);
  for(const file of htmls)expect(await readFile(file,'utf8'),file).not.toContain('?v=');
});

test('the inter preload matches its font-face url on / and /app',async({request})=>{
  for(const path of pages){
    const html=await text(request,path);
    const preload=attributes(html,'link','href').filter(({element})=>/rel="preload"/.test(element)&&/as="font"/.test(element));
    expect(preload.map(({value})=>value),path).toHaveLength(1);
    expect(preload[0].element).toContain('type="font/woff2"');expect(preload[0].element).toContain('crossorigin');
    let declared:string|undefined;
    for(const {value:sheet} of attributes(html,'link','href').filter(({element})=>/rel="stylesheet"/.test(element))){
      const css=await text(request,sheet);
      for(const [,body] of css.matchAll(/@font-face\s*\{([^}]*)\}/g))if(/font-family:\s*["']?Inter["']?\s*[;,]/.test(body))declared=new URL(body.match(/url\(\s*["']?([^"')\s]+)/)![1],`http://x${sheet}`).pathname;
    }
    expect(declared,path).toBeDefined();
    expect(preload[0].value,path).toBe(declared);
    expect(preload[0].value).toMatch(/^\/fonts\/inter\.[0-9a-f]{12}\.woff2$/);
  }
});

const absoluteUrls=(html:string)=>[
  ...attributes(html,'link','href'),...attributes(html,'script','src'),...attributes(html,'img','src'),
].map(({value})=>value).filter(value=>value.startsWith('/')&&/\.(?:css|js|webp|png|jpg|svg|woff2|ico)$/.test(value));

test('every hashed asset of / and /app is 200 and immutable',async({request})=>{
  for(const path of pages){
    const html=await text(request,path);
    const urls=new Set(absoluteUrls(html));
    for(const {value} of attributes(html,'link','imagesrcset'))for(const candidate of value.split(','))urls.add(candidate.trim().split(/\s+/)[0]);
    // What the page's JS asks for through assetUrl, declared in the meta.
    const published=JSON.parse(html.match(/<meta name="plot-assets" content='([^']*)'>/)![1].replaceAll('&#39;',"'")) as Record<string,string>;
    for(const name of Object.values(published))urls.add(name);
    // And what its stylesheets load.
    for(const sheet of attributes(html,'link','href').filter(({element})=>/rel="stylesheet"/.test(element)).map(({value})=>value))
      for(const [,url] of (await text(request,sheet)).matchAll(/url\(\s*["']?([^"')\s]+)["']?\s*\)/g))if(!url.startsWith('data:')&&!url.startsWith('#'))urls.add(new URL(url,`http://x${sheet}`).pathname);
    expect(urls.size,path).toBeGreaterThan(8);
    for(const url of urls){
      const response=await request.get(url);
      expect(response.status(),`${path} → ${url}`).toBe(200);
      expect(response.headers()['cache-control'],`${path} → ${url}`).toBe(IMMUTABLE);
    }
  }
});

test('heavy files are out of the release',async({request})=>{
  for(const path of ['/brand/plot-logo-transparent.png','/brand/plot-logo.jpg','/brand/mascot-watching.png','/brand/plot-wordmark.jpg','/fonts/inter.ttf','/fonts/fraunces.ttf','/fonts/space-grotesk.ttf','/showcase-fonts/space-grotesk.ttf'])
    expect((await request.get(path)).status(),path).toBe(404);
});

test('bet-input-options fonts are served',async({request})=>{
  // Its inline <style> is blocked by the CSP, so a browser visit proves nothing: ask for the font files it names.
  const page='/bet-input-options.html',html=await text(request,page);
  const fonts=[...html.matchAll(/url\(\s*["']?([^"')\s]+\.(?:woff2|ttf))["']?\s*\)/g)].map(([,url])=>new URL(url,`http://x${page}`).pathname);
  expect(fonts.length).toBeGreaterThan(0);
  for(const font of fonts)expect((await request.get(font)).status(),font).toBe(200);
});

test('showcases and static pages load without 404s',async({page,baseURL})=>{
  for(const path of ['/payout-showcase.html','/explorations/21st-concepts.html','/pitch/index.html','/privacy.html','/beta.html']){
    const failures:string[]=[],images:string[]=[];
    const listener=(response:import('@playwright/test').Response)=>{
      const url=new URL(response.url());
      if(url.origin===new URL(baseURL!).origin&&response.status()>=400)failures.push(`${response.status()} ${url.pathname}`);
      if(/\.(?:png|jpg|webp)$/.test(url.pathname))images.push(url.pathname);
    };
    page.on('response',listener);
    await page.goto(path,{waitUntil:'networkidle'});
    page.off('response',listener);
    expect(failures,path).toEqual([]);
    if(path==='/privacy.html'){
      expect(images.filter(image=>/\.png$/.test(image)),path).toEqual([]);
      expect(images.some(image=>/^\/brand\/plot-logo\.[0-9a-f]{12}\.webp$/.test(image)),`${path} loads the webp logo`).toBe(true);
    }
  }
});
