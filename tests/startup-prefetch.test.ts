import test from 'node:test';
import assert from 'node:assert/strict';
import {createStartupFetch,hasCrossmintSession,managedConfig} from '../src/ui/lib/startup-prefetch.js';
import type {PlotStartup,StartupRead} from '../src/ui/lib/startup-types.js';

const origin='https://plot.test';
const json=(body:unknown,status=200)=>new Response(JSON.stringify(body),{status,headers:{'content-type':'application/json'}});
const read=(path:string,token:string|null,response:Promise<Response>):StartupRead=>({path,token,response});
const setup=(reads:StartupRead[])=>{
  const calls:string[]=[];
  const network=(async(input:RequestInfo|URL)=>{calls.push(String(input));return json({from:'network'});}) as typeof fetch;
  const startup:PlotStartup={reads,crossmintSession:false};
  return {calls,fetcher:createStartupFetch(startup,origin,network)};
};
const body=async(response:Response)=>(await response.json()) as {from:string};

test('sirve el read que coincide una sola vez y la segunda llamada va a la red', async()=>{
  const {calls,fetcher}=setup([read('/api/plot/v1/markets',null,Promise.resolve(json({from:'early'})))]);
  assert.equal((await body(await fetcher(`${origin}/api/plot/v1/markets`))).from,'early');
  assert.equal((await body(await fetcher(`${origin}/api/plot/v1/markets`))).from,'network');
  assert.deepEqual(calls,[`${origin}/api/plot/v1/markets`]);
});

test('acepta rutas relativas, URL y Request, y GET explícito', async()=>{
  const reads=['/a','/b','/c','/d'].map(path=>read(path,null,Promise.resolve(json({from:'early'}))));
  const {calls,fetcher}=setup(reads);
  assert.equal((await body(await fetcher('/a'))).from,'early');
  assert.equal((await body(await fetcher(new URL('/b',origin)))).from,'early');
  assert.equal((await body(await fetcher(new Request(`${origin}/c`)))).from,'early');
  assert.equal((await body(await fetcher('/d',{method:'get'}))).from,'early');
  assert.deepEqual(calls,[]);
});

test('el token Bearer tiene que coincidir', async()=>{
  const {calls,fetcher}=setup([read('/api/account/me','tok-1',Promise.resolve(json({from:'early'})))]);
  assert.equal((await body(await fetcher('/api/account/me',{headers:{Authorization:'Bearer tok-2'}}))).from,'network');
  assert.equal((await body(await fetcher('/api/account/me'))).from,'network');
  assert.equal(calls.length,2);
  assert.equal((await body(await fetcher('/api/account/me',{headers:{Authorization:'Bearer tok-1'}}))).from,'early');
});

test('un read sin token no se sirve a una llamada con token', async()=>{
  const {fetcher}=setup([read('/api/plot/v1/markets',null,Promise.resolve(json({from:'early'})))]);
  assert.equal((await body(await fetcher('/api/plot/v1/markets',{headers:{Authorization:'Bearer tok'}}))).from,'network');
  assert.equal((await body(await fetcher('/api/plot/v1/markets'))).from,'early');
});

test('otra query, un POST u otro origin van a la red', async()=>{
  const {calls,fetcher}=setup([read('/api/plot/v1/markets',null,Promise.resolve(json({from:'early'})))]);
  assert.equal((await body(await fetcher('/api/plot/v1/markets?game=1'))).from,'network');
  assert.equal((await body(await fetcher('/api/plot/v1/markets',{method:'POST'}))).from,'network');
  assert.equal((await body(await fetcher('https://other.test/api/plot/v1/markets'))).from,'network');
  assert.equal(calls.length,3);
  assert.equal((await body(await fetcher('/api/plot/v1/markets'))).from,'early');
});

test('el read con query exige la misma query', async()=>{
  const {fetcher}=setup([read('/api/x?a=1',null,Promise.resolve(json({from:'early'})))]);
  assert.equal((await body(await fetcher('/api/x'))).from,'network');
  assert.equal((await body(await fetcher('/api/x?a=1'))).from,'early');
});

test('si el request temprano rechaza, se usa la red', async()=>{
  const failed=Promise.reject(new Error('offline'));
  const {calls,fetcher}=setup([read('/api/plot/v1/config',null,failed)]);
  assert.equal((await body(await fetcher('/api/plot/v1/config'))).from,'network');
  assert.deepEqual(calls,['/api/plot/v1/config']);
});

test('una lectura temprana lenta rechaza con el motivo del abort del llamador', {timeout:2000}, async()=>{
  const {calls,fetcher}=setup([read('/api/account/me','tok',new Promise<Response>(()=>{}))]);
  const controller=new AbortController();
  const reason=new DOMException('The operation timed out.','TimeoutError');
  const pending=fetcher('/api/account/me',{headers:{Authorization:'Bearer tok'},signal:controller.signal});
  controller.abort(reason);
  await assert.rejects(pending,error=>error===reason);
  assert.deepEqual(calls,[]);
});

test('el abort llega por el signal de un Request y por AbortSignal.timeout', {timeout:2000}, async()=>{
  const {fetcher}=setup([read('/a',null,new Promise<Response>(()=>{})),read('/b',null,new Promise<Response>(()=>{}))]);
  const controller=new AbortController();
  const viaRequest=fetcher(new Request(`${origin}/a`,{signal:controller.signal}));
  controller.abort();
  await assert.rejects(viaRequest,{name:'AbortError'});
  await assert.rejects(fetcher('/b',{signal:AbortSignal.timeout(20)}),{name:'TimeoutError'});
});

test('si la respuesta llega antes que el abort se entrega entera, y un abort posterior no la toca', async()=>{
  const {fetcher}=setup([read('/api/account/me',null,Promise.resolve(json({from:'early'})))]);
  const controller=new AbortController();
  const response=await fetcher('/api/account/me',{signal:controller.signal});
  controller.abort();
  assert.equal((await body(response)).from,'early');
});

test('un signal ya abortado va a la red y no gasta la lectura temprana', async()=>{
  const {calls,fetcher}=setup([read('/api/account/me',null,Promise.resolve(json({from:'early'})))]);
  const controller=new AbortController();controller.abort();
  assert.equal((await body(await fetcher('/api/account/me',{signal:controller.signal}))).from,'network');
  assert.equal(calls.length,1);
  assert.equal((await body(await fetcher('/api/account/me'))).from,'early');
});

test('sin plotStartup todo va a la red', async()=>{
  const calls:string[]=[];
  const fetcher=createStartupFetch(undefined,origin,(async(input:RequestInfo|URL)=>{calls.push(String(input));return json({from:'network'});}) as typeof fetch);
  assert.equal((await body(await fetcher('/api/plot/v1/markets'))).from,'network');
  assert.deepEqual(calls,['/api/plot/v1/markets']);
});

// managedConfig and hasCrossmintSession read the real globals; each test sets and restores them.
const withGlobals=async(startup:PlotStartup|undefined,run:()=>Promise<void>)=>{
  const saved={startup:globalThis.plotStartup,location:Object.getOwnPropertyDescriptor(globalThis,'location')};
  globalThis.plotStartup=startup;
  Object.defineProperty(globalThis,'location',{value:{origin},configurable:true});
  try{await run();}finally{
    globalThis.plotStartup=saved.startup;
    if(saved.location)Object.defineProperty(globalThis,'location',saved.location);else delete (globalThis as {location?:unknown}).location;
  }
};
// startupFetch caches its resolver on first use, so each managedConfig case runs in its own module instance.
const freshManagedConfig=async(n:number)=>(await import(`../src/ui/lib/startup-prefetch.js?case=${n}`)) as {managedConfig:typeof managedConfig};

test('managedConfig acepta una clave ck_', async()=>{
  const {managedConfig:load}=await freshManagedConfig(1);
  await withGlobals({reads:[read('/api/managed-wallet/config',null,Promise.resolve(json({clientApiKey:'ck_staging_abc'})))],crossmintSession:false},async()=>{
    assert.deepEqual(await load(),{clientApiKey:'ck_staging_abc'});
  });
});

test('managedConfig da null con 503, sin prefijo o con JSON inválido', async()=>{
  const cases:Array<[number,Response]>=[[2,json({error:'off'},503)],[3,json({clientApiKey:'sk_live_x'})],[4,new Response('not json',{status:200})],[5,json({})]];
  for(const [n,response] of cases){
    const {managedConfig:load}=await freshManagedConfig(n);
    await withGlobals({reads:[read('/api/managed-wallet/config',null,Promise.resolve(response))],crossmintSession:false},async()=>{
      assert.equal(await load(),null,`caso ${n}`);
    });
  }
});

test('managedConfig da null si el request falla', async()=>{
  const {managedConfig:load}=await freshManagedConfig(6);
  const saved=globalThis.fetch;
  globalThis.fetch=(async()=>{throw new Error('offline');}) as typeof fetch;
  try{
    await withGlobals({reads:[read('/api/managed-wallet/config',null,Promise.reject(new Error('offline')))],crossmintSession:false},async()=>{
      assert.equal(await load(),null);
    });
  }finally{globalThis.fetch=saved;}
});

test('hasCrossmintSession lee la bandera de la entrada', async()=>{
  await withGlobals(undefined,async()=>assert.equal(hasCrossmintSession(),false));
  await withGlobals({reads:[],crossmintSession:true},async()=>assert.equal(hasCrossmintSession(),true));
});
