import {test,expect,devices} from '@playwright/test';
import type {BrowserContext,Page,Request} from '@playwright/test';
import {signIn} from './fixtures/phantom.js';
import {assetKinds,perfBudget} from './perf-budget.js';
import type {AssetKind,LoadBudget,Scenario} from './perf-budget.js';

test.use({...devices['Pixel 8'],viewport:{width:360,height:740}});

type LoadMeasure=LoadBudget;

/** Nueva página en `context`; registra listeners ANTES del goto. */
async function measureLoad(context:BrowserContext,path:'/'|'/app'):Promise<LoadMeasure>{
  const page=await context.newPage();
  const measure:LoadMeasure={requests:0,bytes:{script:0,stylesheet:0,font:0,image:0}};
  const pending:Promise<void>[]=[];
  page.on('request',request=>{
    measure.requests++;
    const kind=request.resourceType() as AssetKind;
    if(!assetKinds.includes(kind))return;
    pending.push((async()=>{
      const response=await request.response().catch(()=>null);
      if(!response)return;
      const {length}=await response.body().catch(()=>Buffer.alloc(0));
      measure.bytes[kind]+=length;
    })());
  });
  await page.goto(path,{waitUntil:'networkidle'});
  await Promise.all(pending);
  await page.close();
  return measure;
}

/**
 * Resuelve cuando hay 0 requests en vuelo durante 500 ms reales. Cuenta con request / requestfinished / requestfailed.
 * El stream de mercados (EventSource) queda abierto y nunca termina: no cuenta como en vuelo.
 */
function trackInFlight(page:Page){
  let inFlight=0;
  const counted=(request:Request)=>request.resourceType()!=='eventsource';
  page.on('request',request=>{if(counted(request))inFlight++;});
  const done=(request:Request)=>{if(counted(request))inFlight=Math.max(0,inFlight-1);};
  page.on('requestfinished',done);
  page.on('requestfailed',done);
  return {async quiet(){
    let quietSince=Date.now();
    while(Date.now()-quietSince<500){
      await new Promise(resolve=>setTimeout(resolve,50));
      if(inFlight>0)quietSince=Date.now();
    }
  }};
}

/** Login real con el Phantom falso en una página que se cierra; el pointsToken queda en localStorage del contexto. */
async function signedInContext(context:BrowserContext,page:Page){
  await signIn(page);
  await page.close();
  return context;
}

function assertWithin(scenario:Scenario,measure:LoadMeasure){
  const budget=perfBudget.load[scenario];
  const detail=`\n${scenario} ${JSON.stringify(measure)}`;
  expect.soft(measure.requests,`${scenario} requests: medido ${measure.requests} > presupuesto ${budget.requests}${detail}`).toBeLessThanOrEqual(budget.requests);
  for(const kind of assetKinds)expect.soft(measure.bytes[kind],`${scenario} bytes.${kind}: medido ${measure.bytes[kind]} > presupuesto ${budget.bytes[kind]}${detail}`).toBeLessThanOrEqual(budget.bytes[kind]);
}

test('landing sin sesión',async({context})=>{
  assertWithin('landingAnon',await measureLoad(context,'/'));
});

test('landing con sesión',async({context,page})=>{
  assertWithin('landingSession',await measureLoad(await signedInContext(context,page),'/'));
});

test('app sin sesión',async({context})=>{
  assertWithin('appAnon',await measureLoad(context,'/app'));
});

test('app con sesión',async({context,page})=>{
  assertWithin('appSession',await measureLoad(await signedInContext(context,page),'/app'));
});

test('app con sesión: /api/** en los primeros 30 s',async({context,page})=>{
  await signedInContext(context,page);
  const t0=new Date('2026-12-06T12:00:00Z');
  const app=await context.newPage();
  const flight=trackInFlight(app);
  const api:string[]=[];
  app.on('request',request=>{const {pathname}=new URL(request.url());if(pathname.startsWith('/api/'))api.push(`${request.method()} ${pathname}`);});
  await app.clock.install({time:t0});
  await app.clock.pauseAt(t0);
  await app.goto('/app',{waitUntil:'networkidle'});
  await flight.quiet();
  // El tercer poll sale a los 30 000 ms exactos: queda fuera de la ventana [0, 30 s).
  for(const step of [10_000,10_000,9_999]){
    await app.clock.runFor(step);
    await flight.quiet();
  }
  expect(api.length,`/api/** en [0,30s): ${api.length} > ${perfBudget.appSessionApiFirst30s}\n${api.join('\n')}`).toBeLessThanOrEqual(perfBudget.appSessionApiFirst30s);
});
