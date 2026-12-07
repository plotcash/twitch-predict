// Manual performance measurement of a real URL. Run it by hand, never in CI.
// Usage: npm run perf -- <url> [--samples N]
// Prints a "Página" table (two network/CPU profiles) and an "API" table (latency of four public endpoints).
import {parseArgs as parseNodeArgs} from 'node:util';
import {pathToFileURL} from 'node:url';
import type {Browser,Request} from '@playwright/test';

export const USAGE='Uso: npm run perf -- <url> [--samples N]   (N entre 1 y 100, por defecto 8)';
export type PerfArgs={url:URL;samples:number};

const defaultSamples=8;
const maxSamples=100;

export function parseArgs(argv:string[]):{ok:true;args:PerfArgs}|{ok:false;error:string}{
  let parsed;
  try{parsed=parseNodeArgs({args:argv,allowPositionals:true,options:{samples:{type:'string'}}});}
  catch(error){return {ok:false,error:error instanceof Error?error.message:'Argumentos inválidos'};}
  const [target,...extra]=parsed.positionals;
  if(!target)return {ok:false,error:'Falta la URL.'};
  if(extra.length)return {ok:false,error:`Sobran argumentos: ${extra.join(' ')}`};
  let url:URL;
  try{url=new URL(target);}catch{return {ok:false,error:`URL inválida: ${target}`};}
  if(url.protocol!=='http:'&&url.protocol!=='https:')return {ok:false,error:`La URL tiene que ser http: o https: (recibí ${url.protocol})`};
  const raw=parsed.values.samples;
  let samples=defaultSamples;
  if(raw!==undefined){
    samples=/^\d+$/.test(raw)?Number(raw):NaN;
    if(!Number.isInteger(samples)||samples<1||samples>maxSamples)return {ok:false,error:`--samples tiene que ser un entero entre 1 y ${maxSamples} (recibí ${raw})`};
  }
  return {ok:true,args:{url,samples}};
}

/** Nearest-rank: values[ceil(p/100*n)-1] over the sorted copy. Throws if values is empty. */
export function percentile(values:number[],p:number):number{
  if(!values.length)throw new Error('percentile needs at least one value');
  const sorted=[...values].sort((a,b)=>a-b);
  return sorted[Math.min(sorted.length,Math.max(1,Math.ceil(p/100*sorted.length)))-1];
}

/** Plain text: columns aligned with padEnd, a one-line separator made of '-'. */
export function formatTable(title:string,headers:string[],rows:string[][]):string{
  const widths=headers.map((header,column)=>Math.max(header.length,...rows.map(row=>(row[column]??'').length)));
  const line=(cells:string[])=>cells.map((cell,column)=>cell.padEnd(widths[column])).join('  ').trimEnd();
  return [title,line(headers),line(widths.map(width=>'-'.repeat(width))),...rows.map(line)].join('\n');
}

export type Profile='sin límite'|'4G lenta + CPU ×4';
export const profiles:readonly Profile[]=['sin límite','4G lenta + CPU ×4'];
export type PageMetrics={profile:Profile;ttfbMs?:number;fcpMs?:number;lcpMs?:number;firstApiMs?:number;cls?:number;requests:number;transferBytes:number}|{profile:Profile;error:string};
export type ApiLatency={path:string;status:number;samples:number;p50Ms:number;p95Ms:number}|{path:string;error:string};
export const apiPaths=['/live','/api/health','/api/plot/v1/markets','/api/plot/v1/config'] as const;
export type PerfDeps={
  measurePage(url:URL,profile:Profile):Promise<PageMetrics>;
  measureApi(origin:string,path:string,samples:number):Promise<ApiLatency>;
  log(text:string):void;error(text:string):void;
};

const dash='—';
const ms=(value:number|undefined)=>value===undefined?dash:String(Math.round(value));
const kb=(bytes:number)=>(bytes/1024).toFixed(1);

function pageRow(metrics:PageMetrics):string[]{
  if('error' in metrics)return [`${metrics.profile} error: ${metrics.error}`,dash,dash,dash,dash,dash,dash,dash];
  return [metrics.profile,ms(metrics.ttfbMs),ms(metrics.fcpMs),ms(metrics.lcpMs),ms(metrics.firstApiMs),metrics.cls===undefined?dash:metrics.cls.toFixed(3),String(metrics.requests),kb(metrics.transferBytes)];
}

function apiRow(latency:ApiLatency):string[]{
  if('error' in latency)return [latency.path,`error: ${latency.error}`,dash,dash,dash];
  return [latency.path,String(latency.status),String(latency.samples),ms(latency.p50Ms),ms(latency.p95Ms)];
}

/** Returns the exit code: 2 for bad arguments, 1 if any row is an error, 0 otherwise. */
export async function main(argv=process.argv.slice(2),deps:PerfDeps=defaultDeps()):Promise<number>{
  const parsed=parseArgs(argv);
  if(!parsed.ok){deps.error(parsed.error);deps.error(USAGE);return 2;}
  const {url,samples}=parsed.args;
  const pages:PageMetrics[]=[];
  for(const profile of profiles)pages.push(await deps.measurePage(url,profile));
  const apis:ApiLatency[]=[];
  for(const path of apiPaths)apis.push(await deps.measureApi(url.origin,path,samples));
  deps.log(formatTable('Página',['perfil','TTFB (ms)','FCP (ms)','LCP (ms)','1er /api (ms)','CLS','requests','transferido (KB)'],pages.map(pageRow)));
  deps.log('');
  deps.log(formatTable('API',['endpoint','status','muestras','p50 (ms)','p95 (ms)'],apis.map(apiRow)));
  return [...pages,...apis].some(row=>'error' in row)?1:0;
}

const navigationTimeoutMs=30_000;
const settleMs=1000;
// Lighthouse's mobile devtools throttling: 562.5 ms RTT, 1474.56 kbps down, 675 kbps up, CPU x4.
const slow4g={offline:false,latency:562.5,downloadThroughput:184_320,uploadThroughput:84_375};
// Kept as strings: functions serialized by Playwright would carry the transpiler's helpers into the page.
const observers=`(()=>{
  const state=window.__perf={lcp:undefined,cls:0};
  new PerformanceObserver(list=>{for(const entry of list.getEntries())state.lcp=entry.startTime;}).observe({type:'largest-contentful-paint',buffered:true});
  new PerformanceObserver(list=>{for(const entry of list.getEntries())if(!entry.hadRecentInput)state.cls+=entry.value;}).observe({type:'layout-shift',buffered:true});
})()`;
const readMetrics=`(()=>{
  const navigation=performance.getEntriesByType('navigation')[0];
  const fcp=performance.getEntriesByName('first-contentful-paint')[0];
  const api=performance.getEntriesByType('resource').filter(entry=>{try{const url=new URL(entry.name);return url.origin===location.origin&&url.pathname.startsWith('/api/');}catch{return false;}});
  return {ttfbMs:navigation?navigation.responseStart:undefined,fcpMs:fcp?fcp.startTime:undefined,lcpMs:window.__perf.lcp,firstApiMs:api.length?Math.min(...api.map(entry=>entry.startTime)):undefined,cls:window.__perf.cls};
})()`;

const messageOf=(error:unknown):string=>{
  if(!(error instanceof Error))return String(error);
  const cause=error.cause instanceof Error?` (${error.cause.message})`:'';
  return `${error.message.split('\n')[0]}${cause}`;
};

async function measurePage(url:URL,profile:Profile):Promise<PageMetrics>{
  let browser:Browser|undefined;
  try{
    const {chromium,devices}=await import('@playwright/test');
    browser=await chromium.launch();
    const context=await browser.newContext({...devices['Pixel 8'],viewport:{width:360,height:740}});
    const page=await context.newPage();
    await page.addInitScript(observers);
    let requests=0;
    const sizes:Promise<number>[]=[];
    page.on('request',()=>{requests++;});
    page.on('requestfinished',(request:Request)=>{
      sizes.push(request.sizes().then(size=>Math.max(0,size.responseBodySize)+Math.max(0,size.responseHeadersSize),()=>0));
    });
    if(profile==='4G lenta + CPU ×4'){
      const cdp=await context.newCDPSession(page);
      await cdp.send('Network.enable');
      await cdp.send('Network.emulateNetworkConditions',slow4g);
      await cdp.send('Emulation.setCPUThrottlingRate',{rate:4});
    }
    await page.goto(url.href,{waitUntil:'networkidle',timeout:navigationTimeoutMs});
    await page.waitForTimeout(settleMs);
    const metrics=await page.evaluate(readMetrics) as {ttfbMs?:number;fcpMs?:number;lcpMs?:number;firstApiMs?:number;cls?:number};
    const transferBytes=(await Promise.all(sizes)).reduce((sum,size)=>sum+size,0);
    return {profile,...metrics,requests,transferBytes};
  }catch(error){
    return {profile,error:messageOf(error)};
  }finally{
    await browser?.close().catch(()=>undefined);
  }
}

async function measureApi(origin:string,path:string,samples:number):Promise<ApiLatency>{
  const times:number[]=[];
  let status=0;
  try{
    for(let sample=0;sample<samples;sample++){
      const start=performance.now();
      const response=await fetch(origin+path,{signal:AbortSignal.timeout(navigationTimeoutMs),cache:'no-store'});
      times.push(performance.now()-start);
      status=response.status;
      await response.arrayBuffer();
    }
    return {path,status,samples,p50Ms:percentile(times,50),p95Ms:percentile(times,95)};
  }catch(error){
    return {path,error:messageOf(error)};
  }
}

function defaultDeps():PerfDeps{
  return {measurePage,measureApi,log:text=>console.log(text),error:text=>console.error(text)};
}

if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href)process.exit(await main());
