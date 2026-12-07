import {readdir,readFile} from 'node:fs/promises';
import {test,expect} from '@playwright/test';
import type {APIRequestContext} from '@playwright/test';
import {HASHED_ASSET_PATTERN} from '../src/cloud/static-cache.js';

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

test('app modulepreloads equal the static closure of mobile-app.js',async({request})=>{
  const html=await text(request,'/app');
  const entry=entryScript(html);
  expect(entry).toMatch(/^\/mobile-app\.[0-9a-f]{12}\.js$/);
  const closure=new Set<string>(),queue=[entry];
  for(let path=queue.shift();path;path=queue.shift())for(const dependency of staticImports(await text(request,path),path))if(!closure.has(dependency)){closure.add(dependency);queue.push(dependency);}
  const preloads=modulePreloads(html);
  expect(closure.size).toBeGreaterThan(0);
  expect(new Set(preloads).size).toBe(preloads.length);
  expect([...preloads].sort()).toEqual([...closure].sort());
  // Crossmint arrives through import(): its chunks are not declared.
  expect(preloads.every(path=>hashed.test(path))).toBe(true);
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
