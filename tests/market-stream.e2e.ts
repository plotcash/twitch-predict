import {expect,test,type Page} from '@playwright/test';
import {createServer} from 'node:http';
import type {AddressInfo} from 'node:net';
import {cloudApp} from '../src/cloud/app.js';
import type {Database} from '../src/cloud/database.js';
import {twitchMarketHash} from '../src/cloud/plot/identity.js';
import {MarketProviders} from '../src/markets/registry.js';
import {marketViewRefresher} from '../src/markets/views.js';
import type {MarketView,MarketViewRead} from '../src/markets/provider.js';
import {withDatabase,testDatabaseUrl} from './fixtures/database.js';
import {fixtureProvider} from './fixtures/provider.js';

const plotConfig={id:'solana-devnet',network:'devnet',asset:{id:'BTvdvF5UUeL7Et8VDH9WfaWfrAcAVSoKkD6rfZNPpVQE',symbol:'PLOT',decimals:0},execution:'solana' as const,program:'6sj6Mq8obPN8yBbsU2fd68aNoVpjjXF8UPhsT3QQxr3C',mint:'BTvdvF5UUeL7Et8VDH9WfaWfrAcAVSoKkD6rfZNPpVQE'};
const insert=(database:Database,prediction:string,title:string)=>database.query(
 `INSERT INTO plot_private.plot_twitch_markets(namespace,broadcaster,prediction,wallet,outcomes,closes_at,timeout_at,title,outcome_labels,provider_id)
  VALUES($1,'chan',$2,'streamer-wallet','["yes","no"]'::jsonb,now()+interval '1 hour',now()+interval '2 hours',$3,'{"yes":"Yes","no":"No"}'::jsonb,'solana-devnet')`,[database.namespace,prediction,title]);

/**
 * The real server with its own database, and the view worker run every second over a fake chain: `chain` sets what each
 * market reads, and `changedAt` is when the source first returned what the test changed.
 */
async function serve(database:Database,work:(o:{base:string;chain:Map<string,{status:string;stakes:[string,string]}>;changedAt:(prediction:string)=>number|undefined})=>Promise<void>){
 const chain=new Map<string,{status:string;stakes:[string,string]}>(),returned=new Map<string,{key:string;at:number}>();
 const view=(status:string,[yes,no]:[string,string]):MarketView=>({chainStatus:status,options:[{id:'yes',optionIndex:0,stake:yes},{id:'no',optionIndex:1,stake:no}],streamerBps:200,treasuryBps:200,streamerFee:null,treasuryFee:null});
 const provider=fixtureProvider({config:plotConfig,marketIdentity:twitchMarketHash,marketViews:async refs=>refs.map((ref):MarketViewRead=>{
  const state=chain.get(ref.prediction);
  if(!state)return {status:'unavailable'};
  const key=JSON.stringify(state);
  if(returned.get(ref.prediction)?.key!==key)returned.set(ref.prediction,{key,at:Date.now()});
  return {status:'view',view:view(state.status,state.stakes)};
 })});
 const providers=new MarketProviders(provider),refresh=marketViewRefresher(database,providers);
 const worker=setInterval(()=>void refresh().catch(()=>{}),1000);
 const server=createServer();
 await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));
 const base=`http://127.0.0.1:${(server.address() as AddressInfo).port}`;
 server.on('request',cloudApp(database,{AUTH_ORIGIN:base,DATABASE_URL:testDatabaseUrl,PLOT_SERVE_WEB:'true',PLOT_WEB_ROOT:'dist/web',PLOT_E2E_LOCAL_ORIGIN:'true',PLOT_TEST_NETWORK:'localnet'},providers));
 try{await work({base,chain,changedAt:prediction=>returned.get(prediction)?.at});}
 finally{clearInterval(worker);server.closeAllConnections();await new Promise(resolve=>server.close(resolve));}
}
/** A signed-in viewer (the session is faked); config, markets and the stream come from the real server. */
async function openApp(page:Page,base:string){
 const viewer='11111111111111111111111111111112';
 await page.setViewportSize({width:360,height:740});
 await page.addInitScript(()=>localStorage.setItem('pointsToken','a'.repeat(64)));
 await page.route('**/api/managed-wallet/config',route=>route.fulfill({status:503,json:{}}));
 await page.route('**/api/account/me',route=>route.fulfill({json:{id:'fixture',wallet:viewer,name:'Fixture',balance:0,bets:[],streamerChannels:[]}}));
 await page.route(/\/api\/plot\/v1\/account(\?|$)/,route=>route.fulfill({json:{wallet:viewer,balance:'3000',readStatus:'finalized',positions:[]}}));
 await page.goto(base+'/app#markets');
}
/** The worker has written the market's first view, so the app opens on a feed that lists it. */
const listed=(base:string,id:string)=>expect.poll(async()=>((await (await fetch(`${base}/api/plot/v1/markets`)).json()).markets as {id:string;chainStatus:string|null}[]).find(market=>market.id===id)?.chainStatus??null,{timeout:5000}).toBe('open');
/** Milliseconds from the source returning the change until `shown` holds in the page. */
async function reflected(changedAt:()=>number|undefined,shown:()=>Promise<void>){
 await expect.poll(changedAt,{timeout:5000}).toBeDefined();
 await shown();
 return Date.now()-changedAt()!;
}

test('a pool change reaches an open app within 3 s',async({page})=>{
 test.skip(!testDatabaseUrl,'Requires disposable PostgreSQL');
 await withDatabase(database=>serve(database,async({base,chain,changedAt})=>{
  await insert(database,'live-0','First round');
  chain.set('live-0',{status:'open',stakes:['60','40']});
  await listed(base,'chan:live-0');
  const streams:string[]=[],errors:string[]=[];
  page.on('request',request=>{if(new URL(request.url()).pathname==='/api/plot/v1/markets/stream')streams.push(request.url());});
  page.on('pageerror',error=>errors.push(error.message));
  await openApp(page,base);
  const first=page.locator('.phone-market',{hasText:'First round'});
  await expect(first).toContainText('100 PLOT at stake');
  const timings:Record<string,number>={};
  // Someone else bets: the pool grows.
  chain.set('live-0',{status:'open',stakes:['90','40']});
  timings.pool=await reflected(()=>changedAt('live-0'),()=>expect(first).toContainText('130 PLOT at stake',{timeout:5000}));
  // A new market opens.
  await insert(database,'live-1','Second round');
  chain.set('live-1',{status:'open',stakes:['10','10']});
  const second=page.locator('.phone-market',{hasText:'Second round'});
  timings.created=await reflected(()=>changedAt('live-1'),()=>expect(second).toContainText('20 PLOT at stake',{timeout:5000}));
  // The first one resolves: it leaves the list of markets to bet on.
  chain.set('live-0',{status:'resolved',stakes:['90','40']});
  timings.resolved=await reflected(()=>changedAt('live-0'),()=>expect(first).toHaveCount(0,{timeout:5000}));
  test.info().annotations.push({type:'stream-ms',description:JSON.stringify(timings)});
  for(const ms of Object.values(timings))expect(ms).toBeLessThanOrEqual(3000);
  expect(streams).toHaveLength(1);
  await expect(page.getByRole('alert')).toHaveCount(0);
  expect(errors).toEqual([]);
 }));
});

test('falls back to polling when the stream is blocked',async({page})=>{
 test.skip(!testDatabaseUrl,'Requires disposable PostgreSQL');
 await withDatabase(database=>serve(database,async({base,chain,changedAt})=>{
  await insert(database,'live-0','First round');
  chain.set('live-0',{status:'open',stakes:['60','40']});
  await listed(base,'chan:live-0');
  await page.route('**/api/plot/v1/markets/stream*',route=>route.abort());
  await openApp(page,base);
  const first=page.locator('.phone-market',{hasText:'First round'});
  await expect(first).toContainText('100 PLOT at stake');
  chain.set('live-0',{status:'open',stakes:['90','40']});
  const ms=await reflected(()=>changedAt('live-0'),()=>expect(first).toContainText('130 PLOT at stake',{timeout:15_000}));
  test.info().annotations.push({type:'polling-ms',description:String(ms)});
  expect(ms).toBeLessThanOrEqual(12_000);
  await expect(page.getByRole('alert')).toHaveCount(0);
 }));
});
