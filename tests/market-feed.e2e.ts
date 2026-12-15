import {expect,test,type Page} from '@playwright/test';
import {build} from 'esbuild';
import {Keypair} from '@solana/web3.js';
import {mkdir} from 'node:fs/promises';
import {readFileSync} from 'node:fs';
import {createServer} from 'node:http';
import type {AddressInfo} from 'node:net';
import {cloudApp} from '../src/cloud/app.js';
import {twitchMarketHash} from '../src/cloud/plot/identity.js';
import {reconcileTwitchMarkets,sweepNeverCreatedMarkets} from '../src/cloud/plot/twitch.js';
import {MarketProviders} from '../src/markets/registry.js';
import {marketViewRefresher} from '../src/markets/views.js';
import {ProviderError,type MarketView,type MarketViewRead} from '../src/markets/provider.js';
import {withDatabase,testDatabaseUrl} from './fixtures/database.js';
import {fixtureProvider} from './fixtures/provider.js';

const shots='test-results/issue';
const noHorizontalScroll=(page:Page)=>page.evaluate(()=>document.documentElement.scrollWidth<=document.documentElement.clientWidth);
const plotConfig={id:'solana-devnet',network:'devnet',asset:{id:'BTvdvF5UUeL7Et8VDH9WfaWfrAcAVSoKkD6rfZNPpVQE',symbol:'PLOT',decimals:0},execution:'solana' as const,program:'6sj6Mq8obPN8yBbsU2fd68aNoVpjjXF8UPhsT3QQxr3C',mint:'BTvdvF5UUeL7Et8VDH9WfaWfrAcAVSoKkD6rfZNPpVQE'};

test('the feed is served from the stored view: 2 h window, no network in the request, last view kept when the source is down',async({page})=>{
 test.skip(!testDatabaseUrl,'Requires disposable PostgreSQL');
 await mkdir(shots,{recursive:true});
 await withDatabase(async(database)=>{
  // 17 live, 1 resolved 30 min ago and 82 canceled 1 day ago. Plain SQL: the lifecycle is not under test.
  const seed=(rows:string,settled:string,phase:string,winner:string|null,closes:string,prefix:string,count:number)=>database.query(
   `INSERT INTO plot_private.plot_twitch_markets(namespace,broadcaster,prediction,wallet,outcomes,closes_at,timeout_at,title,outcome_labels,provider_id,phase,winner,chain_settled_at,created_at)
    SELECT $1,'chan-'||(n%5),$3::text||'-'||n,'streamer-wallet','["yes","no"]'::jsonb,${closes},${closes}+interval '1 hour',$3::text||' market '||n,'{"yes":"Yes","no":"No"}'::jsonb,'solana-devnet',$4,$5,${settled},now()-n*interval '1 second'-$6::int*interval '1 hour'
    FROM generate_series(0,$2::int-1) n`,[database.namespace,count,prefix,phase,winner,rows]);
  await seed('0',"NULL",'open',null,"now()+interval '1 hour'",'live',17);
  await seed('0',"NULL",'open',null,"now()-interval '2 hours'",'expired',1);
  await seed('0',"now()-interval '30 minutes'",'resolved','yes',"now()-interval '30 minutes'",'recent',1);
  await seed('24',"now()-interval '1 day'",'canceled',null,"now()-interval '1 day'",'old',82);

  let stakes:[string,string]=['60','40'],source:'up'|'down'='up';
  const calls={marketView:0,marketViews:0};
  const view=(chainStatus:string,[yes,no]:[string,string]):MarketView=>({chainStatus,options:[{id:'yes',optionIndex:0,stake:yes},{id:'no',optionIndex:1,stake:no}],streamerBps:200,treasuryBps:200,streamerFee:null,treasuryFee:null});
  const provider=fixtureProvider({
   config:plotConfig,marketIdentity:twitchMarketHash,
   marketView:async()=>{calls.marketView++;throw new Error('A viewer request must not read the network');},
   marketViews:async refs=>{
    calls.marketViews++;
    if(source==='down')return refs.map(():MarketViewRead=>({status:'unavailable'}));
    return refs.map((ref):MarketViewRead=>({status:'view',view:ref.prediction.startsWith('live-')||ref.prediction.startsWith('expired-')?view('open',stakes):ref.prediction.startsWith('recent-')?view('resolved',['150','50']):view('canceled',['0','0'])}));
   },
  });
  const providers=new MarketProviders(provider);
  const refresh=marketViewRefresher(database,providers);
  await refresh();
  // One batch per commitment: the live markets in confirmed, the settled ones in finalized.
  expect(calls.marketViews).toBe(2);

  const server=createServer();
  await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));
  const base=`http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  server.on('request',cloudApp(database,{AUTH_ORIGIN:base,DATABASE_URL:testDatabaseUrl,PLOT_SERVE_WEB:'true',PLOT_WEB_ROOT:'dist/web',PLOT_E2E_LOCAL_ORIGIN:'true',PLOT_TEST_NETWORK:'localnet'},providers));
  const errors:string[]=[];
  page.on('pageerror',error=>errors.push(error.message));
  type Item={id:string;chainStatus:string|null;options:{stake:string|null}[]};
  const feed=async(path='')=>(await (await fetch(`${base}/api/plot/v1/markets${path}`)).json()).markets as Item[];
  try{
   calls.marketView=0;calls.marketViews=0;
   // CA-5: every live market plus what settled within 2 h, nothing older.
   const items=await feed();
   expect(items).toHaveLength(18);
   expect(items.filter(item=>item.id.includes(':old-'))).toHaveLength(0);
   expect(items.filter(item=>item.id.includes(':expired-'))).toHaveLength(0);
   expect(items.filter(item=>item.chainStatus==='open')).toHaveLength(17);
   expect(items.find(item=>item.id.includes(':recent-'))?.chainStatus).toBe('resolved');
   // CA-13/CA-7: ?ids= brings an old market with no window.
   const old=await feed('?ids='+encodeURIComponent('chan-0:old-0'));
   expect(old).toHaveLength(1);
   expect(old[0]).toMatchObject({id:'chan-0:old-0',chainStatus:'canceled'});
   // An expired open market is out of the public feed but still found by its id for the bet's result.
   const expired=await feed('?ids='+encodeURIComponent('chan-0:expired-0'));
   expect(expired).toHaveLength(1);
   expect(expired[0]).toMatchObject({id:'chan-0:expired-0',chainStatus:'open'});

   // CA-1: p95 of 20 cold requests (more than the 1 s cache apart) under 300 ms.
   const times:number[]=[];
   for(let i=0;i<20;i++){
    const started=performance.now();
    const response=await fetch(`${base}/api/plot/v1/markets`);
    times.push(performance.now()-started); // fetch resolves with the headers: time to first byte
    expect(response.status).toBe(200);await response.arrayBuffer();
    await new Promise(resolve=>setTimeout(resolve,1100));
   }
   const p95=[...times].sort((a,b)=>a-b)[18];
   console.log(`market-feed: ${items.length} of 100 markets, 20 cold GET, TTFB p95 ${p95.toFixed(1)} ms, max ${Math.max(...times).toFixed(1)} ms`);
   expect(p95).toBeLessThan(300);
   // CA-2: no viewer request touched a provider.
   expect(calls).toEqual({marketView:0,marketViews:0});

   // CA-10: with the source down, a cycle keeps the last view.
   stakes=['999','1'];source='down';
   await refresh();
   expect(calls.marketViews).toBe(1);
   await new Promise(resolve=>setTimeout(resolve,1100));
   const kept=(await feed()).find(item=>item.id==='chan-0:live-0')!;
   expect(kept.chainStatus).toBe('open');
   expect(kept.options.map(option=>option.stake)).toEqual(['60','40']);
   // ...and when it answers again the feed follows.
   source='up';await refresh();
   await new Promise(resolve=>setTimeout(resolve,1100));
   expect((await feed()).find(item=>item.id==='chan-0:live-0')!.options.map(option=>option.stake)).toEqual(['999','1']);

   // CA-17: the app shows a live card with its pool, without horizontal scroll, at 360 and 320 px.
   calls.marketView=0;calls.marketViews=0;
   // A signed-in viewer (the session is faked); config and markets come from the real server.
   const viewer='11111111111111111111111111111112';
   await page.addInitScript(()=>localStorage.setItem('pointsToken','a'.repeat(64)));
   await page.route('**/api/managed-wallet/config',route=>route.fulfill({status:503,json:{}}));
   await page.route('**/api/account/me',route=>route.fulfill({json:{id:'fixture',wallet:viewer,name:'Fixture',balance:0,bets:[],streamerChannels:[]}}));
   await page.route('**/api/plot/v1/account',route=>route.fulfill({json:{wallet:viewer,balance:'3000',readStatus:'finalized',positions:[]}}));
   for(const width of [360,320]){
    await page.setViewportSize({width,height:740});
    await page.goto(base+'/app#markets');
    const card=page.locator('.phone-market').filter({hasText:'live market 0'});
    await expect(card).toBeVisible();
    await expect(card).toContainText(/1,?000 PLOT at stake/);
    // Active lists only the 17 open ones; the market resolved 30 min ago is a result, not a bet to place.
    await expect(page.locator('.phone-market')).toHaveCount(17);
    await expect(page.getByText('old market 0')).toHaveCount(0);
    expect(await noHorizontalScroll(page)).toBe(true);
    await page.screenshot({path:`${shots}/feed-${width}.png`});
   }
   expect(calls).toEqual({marketView:0,marketViews:0});
   expect(errors).toEqual([]);
  // The page keeps the market stream open: close it too, or close() waits for it forever.
  }finally{server.closeAllConnections();await new Promise(resolve=>server.close(resolve));}
 });
});

test('My bets shows the result of a market that is not in the feed, asking for it once',async({page})=>{
 const bundle=await build({entryPoints:['tests/fixtures/plot-market-harness.tsx'],bundle:true,platform:'browser',format:'esm',write:false,alias:{crypto:'./src/ui/shims/node-crypto.ts'},define:{'process.env.NODE_ENV':'"production"'}});
 await mkdir(shots,{recursive:true});
 const wallet=Keypair.generate().publicKey.toBase58();
 const market=(id:string,title:string,chainStatus:'open'|'resolved',stakes:[string,string],closesAt:string)=>({id:`chan:${id}`,broadcasterId:'chan',broadcasterLogin:'chan',predictionId:id,marketIdentity:id.repeat(64).slice(0,64),title,gameId:null,gameName:null,options:[{id:'yes',label:'Yes',optionIndex:0,stake:stakes[0]},{id:'no',label:'No',optionIndex:1,stake:stakes[1]}],twitchStatus:chainStatus,chainStatus,winnerId:chainStatus==='resolved'?'yes':null,treasuryBps:200,streamerBps:200,streamerFee:'4',treasuryFee:'4',closesAt,timeoutAt:'2100-01-02T00:00:00Z'});
 const live=market('a','Wins the live round?','open',['60','40'],'2100-01-01T00:00:00Z');
 const old=market('b','Won the old round?','resolved',['150','50'],new Date(Date.now()-3*24*3600_000).toISOString());
 const requests={feed:0,ids:[] as string[]};
 await page.route('**/plot-test-harness.js',route=>route.fulfill({contentType:'application/javascript',body:bundle.outputFiles[0].text}));
 await page.route('**/plot-test-harness?*',route=>route.fulfill({contentType:'text/html',body:'<!doctype html><meta name="viewport" content="width=device-width"><link rel="stylesheet" href="/style.css"><link rel="stylesheet" href="/points-ui.css"><link rel="stylesheet" href="/mobile-app.css"><div class="phone-app theme-ember"><div class="phone-content" id="root"></div></div><script type="module" src="/plot-test-harness.js"></script>'}));
 await page.route(/\/api\/plot\/v1\//,route=>{
  const url=new URL(route.request().url());
  // No stream here: the feed is polled, so the counts below stay those of the polling.
  if(url.pathname.endsWith('/markets/stream'))return route.abort();
  if(url.pathname.endsWith('/account'))return route.fulfill({json:{wallet,balance:'900',readStatus:'finalized',positions:url.searchParams.has('providerId')?[]:[{marketId:old.id,optionId:'yes',optionIndex:0,sequence:'1',stake:'100',payout:'150',claimed:true,chainStatus:'resolved'}]}});
  if(url.pathname.endsWith('/markets')){
   const ids=url.searchParams.get('ids');
   if(ids===null){requests.feed++;return route.fulfill({json:{markets:[live]}});}
   requests.ids.push(ids);
   return route.fulfill({json:{markets:ids.split(',').includes(old.id)?[old]:[]}});
  }
  return route.fallback();
 });
 for(const width of [360,320]){
  requests.feed=0;requests.ids.length=0;
  await page.setViewportSize({width,height:740});
  await page.goto(`/plot-test-harness?wallet=${wallet}`);
  // "Active": only the feed, never the old market.
  await expect(page.locator('.phone-market')).toHaveCount(1);
  await expect(page.locator('.phone-market')).toContainText('Wins the live round?');
  await expect(page.getByText('Won the old round?')).toHaveCount(0);
  const tabs=page.getByRole('group',{name:'View bets'}).getByRole('button');
  for(const height of await tabs.evaluateAll(nodes=>nodes.map(node=>node.getBoundingClientRect().height)))expect(height).toBeGreaterThanOrEqual(44);
  await page.getByRole('button',{name:'My bets',exact:true}).click();
  const card=page.getByRole('article',{name:'Resolution of Won the old round?'});
  await expect(card).toBeVisible();
  // Winner and loser, apart from the personal result, with units.
  await expect(card.getByLabel('Market result')).toContainText('Yes');
  await expect(card.locator('.resolution-outcome.winner')).toContainText('Yes');
  await expect(card.locator('.resolution-outcome.loser')).toContainText('No');
  await expect(card.getByText('Official result: Yes')).toBeVisible();
  await expect(card.getByLabel('Your result')).toContainText('Your net profit');
  await expect(card.getByLabel('Net +50 PLOT')).toBeVisible();
  await expect(card.locator('dd',{hasText:'100 PLOT'})).toBeVisible();
  await expect(card.locator('dd',{hasText:'150 PLOT'})).toBeVisible();
  await expect(card.locator('dd',{hasText:'+50 PLOT'})).toBeVisible();
  expect(await noHorizontalScroll(page)).toBe(true);
  await page.screenshot({path:`${shots}/my-bets-${width}.png`});
  // Still one ?ids= request after two more polls (10 s each).
  if(width===360)await expect.poll(()=>requests.feed,{timeout:25000}).toBeGreaterThanOrEqual(3);
  expect(requests.ids).toEqual([old.id]);
  await expect(card).toBeVisible();
  await page.getByRole('button',{name:'Active',exact:true}).click();
  await expect(page.getByText('Won the old round?')).toHaveCount(0);
 }
});

test('a market never created on its provider is not in the feed and the streamer console shows Not created',async({page})=>{
 test.skip(!testDatabaseUrl,'Requires disposable PostgreSQL');
 await mkdir(shots,{recursive:true});
 const bundle=await build({entryPoints:['tests/fixtures/plot-manager-harness.tsx'],bundle:true,platform:'browser',format:'esm',write:false,alias:{crypto:'./src/ui/shims/node-crypto.ts'}});
 await withDatabase(async(database)=>{
  // Plain SQL: the lifecycle is not under test. Byte markets have no provider_market_id, as when their create never landed.
  const seed=(prediction:string,providerId:string,closes:string,title:string)=>database.query(
   `INSERT INTO plot_private.plot_twitch_markets(namespace,broadcaster,prediction,wallet,outcomes,closes_at,timeout_at,title,outcome_labels,provider_id,phase,created_at)
    VALUES($1,'123',$2,'streamer-wallet','["yes","no"]'::jsonb,${closes},${closes}+interval '1 hour',$4,'{"yes":"Yes","no":"No"}'::jsonb,$3,'open',${closes}-interval '1 hour')`,[database.namespace,prediction,providerId,title]);
  await seed('plot-live','solana-devnet',"now()+interval '1 hour'",'Live market');
  await seed('plot-byte-expired','byte-usdc-devnet',"now()-interval '3 hours'",'Expired Byte market');
  await seed('plot-byte-fresh','byte-usdc-devnet',"now()+interval '10 minutes'",'Fresh Byte market');
  const view=(chainStatus:string):MarketView=>({chainStatus,options:[{id:'yes',optionIndex:0,stake:'60'},{id:'no',optionIndex:1,stake:'40'}],streamerBps:200,treasuryBps:200,streamerFee:null,treasuryFee:null});
  const plot=fixtureProvider({config:plotConfig,marketIdentity:twitchMarketHash,marketViews:async refs=>refs.map(():MarketViewRead=>({status:'view',view:view('open')}))});
  const byte=fixtureProvider({config:{id:'byte-usdc-devnet',network:'devnet',asset:{id:'usdc',symbol:'USDC',decimals:6},execution:'server'},marketViews:async refs=>refs.map(():MarketViewRead=>({status:'absent'}))});
  const providers=new MarketProviders(plot,[byte]);
  await marketViewRefresher(database,providers)();
  // The reconciler cannot reach the Byte provider (unregistered in this process): the fresh market keeps failing, the expired one ends canceled.
  await expect(reconcileTwitchMarkets(database.pool,database.namespace,()=>{throw new ProviderError('Market provider unavailable',503);})).rejects.toMatchObject({status:503});

  const server=createServer();
  await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));
  const base=`http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  server.on('request',cloudApp(database,{AUTH_ORIGIN:base,DATABASE_URL:testDatabaseUrl,PLOT_SERVE_WEB:'true',PLOT_WEB_ROOT:'dist/web',PLOT_E2E_LOCAL_ORIGIN:'true',PLOT_TEST_NETWORK:'localnet'},providers));
  const errors:string[]=[];
  page.on('pageerror',error=>errors.push(error.message));
  type Item={predictionId:string;chainStatus:string|null;twitchStatus:string;venue:unknown};
  const feed=async(path='')=>(await (await fetch(`${base}/api/plot/v1/markets${path}`)).json()).markets as Item[];
  try{
   // CA-1: the public feed lists only the market with a stored view.
   expect((await feed()).map(item=>item.predictionId)).toEqual(['plot-live']);
   // CA-3: the streamer scope shows the real status of the other two.
   const own=await feed('?plotBroadcaster=123');
   expect(own.map(item=>item.predictionId).sort()).toEqual(['plot-byte-expired','plot-byte-fresh','plot-live']);
   expect(own.find(item=>item.predictionId==='plot-byte-expired')).toMatchObject({twitchStatus:'canceled',chainStatus:null,venue:null});
   expect(own.find(item=>item.predictionId==='plot-byte-fresh')).toMatchObject({twitchStatus:'open',chainStatus:null,venue:null});

   // CA-5: the console, with the real JSON of the streamer scope.
   const json=await (await fetch(`${base}/api/plot/v1/markets?plotBroadcaster=123`)).text();
   await page.route('**/manager-harness.js',route=>route.fulfill({contentType:'application/javascript',body:bundle.outputFiles[0].text}));
   await page.route('**/manager-harness',route=>route.fulfill({contentType:'text/html',body:'<meta name="viewport" content="width=device-width"><link rel="stylesheet" href="/points-ui.css"><link rel="stylesheet" href="/mobile-app.css"><div id="root"></div><script type="module" src="/manager-harness.js"></script>'}));
   await page.route(url=>url.pathname==='/api/plot/v1/markets'&&url.searchParams.get('plotBroadcaster')==='123',route=>route.fulfill({contentType:'application/json',body:json}));
   for(const width of [360,320]){
    await page.setViewportSize({width,height:740});
    await page.goto(base+'/manager-harness');
    const expired=page.getByRole('article',{name:'Expired Byte market: Not created'});
    await expect(expired).toBeVisible();
    await expect(expired).toContainText('Not created');
    await expect(expired).toContainText('This market was not created.');
    await expect(expired.getByRole('button')).toHaveCount(0);
    await expect(page.getByRole('article',{name:/Fresh Byte market/})).toContainText('Creating');
    expect(await noHorizontalScroll(page)).toBe(true);
    const create=await page.getByRole('button',{name:'Create market',exact:true}).boundingBox();
    expect(create!.height).toBeGreaterThanOrEqual(44);expect(create!.width).toBeGreaterThanOrEqual(44);
    await expired.scrollIntoViewIfNeeded();
    await expired.screenshot({path:`${shots}/never-created-${width}.png`,animations:'disabled'});
   }
   expect(errors).toEqual([]);
  }finally{await new Promise(resolve=>server.close(resolve));}
 });
});

test('expired Byte markets without pm_ end canceled and no longer hide the channel markets that are still open',async()=>{
 test.skip(!testDatabaseUrl,'Requires disposable PostgreSQL');
 await withDatabase(async(database)=>{
  // Plain SQL: 105 Byte markets that closed hours ago and never got a pm_, plus a PLOT market that is still open.
  const seed=(prediction:string,providerId:string,closes:string,created:string)=>database.query(
   `INSERT INTO plot_private.plot_twitch_markets(namespace,broadcaster,prediction,wallet,outcomes,closes_at,timeout_at,title,outcome_labels,provider_id,phase,created_at)
    VALUES($1,'123',$2,'streamer-wallet','["yes","no"]'::jsonb,${closes},${closes}+interval '1 hour',$2,'{"yes":"Yes","no":"No"}'::jsonb,$3,'open',${created})`,[database.namespace,prediction,providerId]);
  for(let i=0;i<105;i++)await seed(`plot-byte-stale-${i}`,'byte-usdc-devnet',"now()-interval '30 hours'","now()-interval '1 day'");
  await seed('plot-open','solana-devnet',"now()+interval '1 hour'","now()-interval '2 days'");
  const byte=fixtureProvider({config:{id:'byte-usdc-devnet',network:'devnet',asset:{id:'usdc',symbol:'USDC',decimals:6},execution:'server'}});
  const providers=new MarketProviders(fixtureProvider({config:plotConfig,marketIdentity:twitchMarketHash}),[byte]);
  const server=createServer();
  await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));
  const base=`http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  server.on('request',cloudApp(database,{AUTH_ORIGIN:base,DATABASE_URL:testDatabaseUrl,PLOT_E2E_LOCAL_ORIGIN:'true',PLOT_TEST_NETWORK:'localnet'},providers));
  type Item={predictionId:string;twitchStatus:string};
  const list=async(query:string)=>(await (await fetch(`${base}/api/plot/v1/markets?${query}`)).json()).markets as Item[];
  const own=()=>list('plotBroadcaster=123');
  try{
   // The open market stays in the 100 kept even while the expired ones are still unsettled.
   const before=await own();
   expect(before).toHaveLength(100);
   expect(before.map(item=>item.predictionId)).toContain('plot-open');
   // CA-1 and CA-2: one pass of the sweep, with Byte's lifecycle answering that no pm_ exists.
   const neverCreated=()=>({exists:async()=>false,create:async()=>{throw new Error('create must not be sent');},read:async()=>{throw new Error('read must not be asked');},lock:async()=>{},resolve:async()=>{},cancel:async()=>{}});
   await sweepNeverCreatedMarkets(database.pool,database.namespace,neverCreated);
   const {rows}=await database.query<{open:string}>("SELECT count(*)::text AS open FROM plot_private.plot_twitch_markets WHERE namespace=$1 AND provider_id='byte-usdc-devnet' AND chain_settled_at IS NULL",[database.namespace]);
   expect(rows[0].open).toBe('0');
   const ids=['plot-open',...Array.from({length:99},(_,i)=>`plot-byte-stale-${i}`)].map(id=>`123:${id}`).join(',');
   const after=await list(`ids=${encodeURIComponent(ids)}`);
   expect(after).toHaveLength(100);
   expect(after.filter(item=>item.predictionId.startsWith('plot-byte-stale-')).every(item=>item.twitchStatus==='canceled')).toBe(true);
   expect(after.find(item=>item.predictionId==='plot-open')).toMatchObject({twitchStatus:'open'});
  }finally{await new Promise(resolve=>server.close(resolve));}
 });
});

test('markets the release before #136 settled but left open end canceled, through the migration and through the sweep',async()=>{
 test.skip(!testDatabaseUrl,'Requires disposable PostgreSQL');
 await withDatabase(async(database)=>{
  const seed=(prediction:string,providerId:string,providerMarketId:string|null)=>database.query(
   `INSERT INTO plot_private.plot_twitch_markets(namespace,broadcaster,prediction,wallet,outcomes,closes_at,timeout_at,title,outcome_labels,provider_id,provider_market_id,phase,chain_settled_at,payouts_settled_at,created_at)
    VALUES($1,'123',$2,'streamer-wallet','["yes","no"]'::jsonb,now()-interval '30 hours',now()-interval '29 hours',$2,'{"yes":"Yes","no":"No"}'::jsonb,$3,$4,'open',now()-interval '30 hours'+interval '65 seconds',now()-interval '30 hours'+interval '65 seconds',now()-interval '31 hours')`,[database.namespace,prediction,providerId,providerMarketId]);
  const finalView=(prediction:string)=>database.query('INSERT INTO plot_private.plot_market_views(namespace,broadcaster,prediction,view,final) VALUES($1,$2,$3,NULL,true)',[database.namespace,'123',prediction]);
  // Left as the previous release wrote them: settled and paid, phase still open.
  await seed('legacy-byte','byte-usdc-devnet',null);
  await seed('legacy-solana','solana-devnet',null);await finalView('legacy-solana');
  await seed('legacy-linked','byte-usdc-devnet','pm_linked');
  const byte=fixtureProvider({config:{id:'byte-usdc-devnet',network:'devnet',asset:{id:'usdc',symbol:'USDC',decimals:6},execution:'server'}});
  const providers=new MarketProviders(fixtureProvider({config:plotConfig,marketIdentity:twitchMarketHash}),[byte]);
  const server=createServer();
  await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));
  const base=`http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  server.on('request',cloudApp(database,{AUTH_ORIGIN:base,DATABASE_URL:testDatabaseUrl,PLOT_E2E_LOCAL_ORIGIN:'true',PLOT_TEST_NETWORK:'localnet'},providers));
  const status=async(id:string)=>{
   const markets=(await (await fetch(`${base}/api/plot/v1/markets?ids=${encodeURIComponent(`123:${id}`)}&t=${Math.random()}`)).json()).markets as {twitchStatus:string}[];
   return markets[0]?.twitchStatus??'unlisted';
  };
  const phases=async()=>Object.fromEntries((await database.query<{prediction:string;phase:string}>('SELECT prediction,phase FROM plot_private.plot_twitch_markets WHERE namespace=$1',[database.namespace])).rows.map(r=>[r.prediction,r.phase]));
  try{
   expect(await phases()).toEqual({'legacy-byte':'open','legacy-solana':'open','legacy-linked':'open'});
   // The migration takes the one with a final empty view; the sweep, with the provider answering that nothing exists, takes the other.
   await database.query(readFileSync('migrations/030-settled-open-markets.sql','utf8'));
   expect(await phases()).toEqual({'legacy-byte':'open','legacy-solana':'canceled','legacy-linked':'open'});
   const neverCreated=()=>({exists:async()=>false,create:async()=>{throw new Error('create must not be sent');},read:async()=>{throw new Error('read must not be asked');},lock:async()=>{},resolve:async()=>{},cancel:async()=>{}});
   await sweepNeverCreatedMarkets(database.pool,database.namespace,neverCreated);
   expect(await phases()).toEqual({'legacy-byte':'canceled','legacy-solana':'canceled','legacy-linked':'open'});
   const {rows}=await database.query<{settled:boolean}>("SELECT chain_settled_at=closes_at+interval '65 seconds' AS settled FROM plot_private.plot_twitch_markets WHERE namespace=$1 AND prediction='legacy-byte'",[database.namespace]);
   expect(rows[0].settled).toBe(true);
   expect(await status('legacy-byte')).toBe('canceled');
   expect(await status('legacy-solana')).toBe('canceled');
  }finally{await new Promise(resolve=>server.close(resolve));}
 });
});

test('the sweep skips an expired Solana market without any lifecycle call and still ends the Byte one',async()=>{
 test.skip(!testDatabaseUrl,'Requires disposable PostgreSQL');
 await withDatabase(async(database)=>{
  const seed=(prediction:string,providerId:string)=>database.query(
   `INSERT INTO plot_private.plot_twitch_markets(namespace,broadcaster,prediction,wallet,outcomes,closes_at,timeout_at,title,outcome_labels,provider_id,phase,created_at)
    VALUES($1,'123',$2,'streamer-wallet','["yes","no"]'::jsonb,now()-interval '30 hours',now()-interval '29 hours',$2,'{"yes":"Yes","no":"No"}'::jsonb,$3,'open',now()-interval '31 hours')`,[database.namespace,prediction,providerId]);
  await seed('plot-solana-expired','solana-devnet');
  await seed('plot-byte-expired','byte-usdc-devnet');
  const calls:string[]=[];
  const spy=()=>({exists:async()=>{calls.push('exists');throw new Error('RPC read');},create:async()=>{calls.push('create');throw new Error('create');},read:async()=>{calls.push('read');throw new Error('RPC read');},lock:async()=>{},resolve:async()=>{},cancel:async()=>{}});
  const neverCreated=()=>({exists:async()=>false,create:async()=>{throw new Error('create must not be sent');},read:async()=>{throw new Error('read must not be asked');},lock:async()=>{},resolve:async()=>{},cancel:async()=>{}});
  const lifecycleIds:string[]=[];
  await sweepNeverCreatedMarkets(database.pool,database.namespace,id=>{lifecycleIds.push(id);return id==='solana-devnet'?spy():neverCreated();});
  expect(calls).toEqual([]);
  expect(lifecycleIds).toEqual(['byte-usdc-devnet']);
  const {rows}=await database.query<{prediction:string;phase:string;settled:boolean}>('SELECT prediction,phase,chain_settled_at IS NOT NULL AS settled FROM plot_private.plot_twitch_markets WHERE namespace=$1 ORDER BY prediction',[database.namespace]);
  expect(rows).toEqual([{prediction:'plot-byte-expired',phase:'canceled',settled:true},{prediction:'plot-solana-expired',phase:'open',settled:false}]);
 });
});

test('desynced rows from #172 end in their chain state through migration 034 and the sweep',async()=>{
 test.skip(!testDatabaseUrl,'Requires disposable PostgreSQL');
 await withDatabase(async(database)=>{
  const seed=async(prediction:string,providerId:string,extra:{pm?:string|null;phase?:string;settled?:boolean;closes?:string;view?:MarketView|null;final?:boolean}={})=>{
   const phase=extra.phase??'open',settled=extra.settled===false?null:new Date();
   await database.query(`INSERT INTO plot_private.plot_twitch_markets(namespace,broadcaster,prediction,wallet,outcomes,closes_at,timeout_at,title,outcome_labels,provider_id,provider_market_id,phase,chain_settled_at,payouts_settled_at,payouts_attempts,payouts_retry_at,created_at)
    VALUES($1,'123',$2,'streamer-wallet','["yes","no"]'::jsonb,${extra.closes??"now()-interval '3 hours'"},now()-interval '2 hours',$2,'{"yes":"Yes","no":"No"}'::jsonb,$3,$4,$5,$6,$7,$8,$9,now()-interval '4 hours')`,
   [database.namespace,prediction,providerId,extra.pm??null,phase,settled,null,extra.settled===false?0:4,extra.settled===false?null:new Date(Date.now()+6*3600_000)]);
   if(extra.view)await database.query('INSERT INTO plot_private.plot_market_views(namespace,broadcaster,prediction,view,final) VALUES($1,$2,$3,$4,$5)',[database.namespace,'123',prediction,JSON.stringify(extra.view),extra.final??true]);
  };
  const view=(chainStatus:string):MarketView=>({chainStatus,options:[{id:'yes',optionIndex:0,stake:'5'},{id:'no',optionIndex:1,stake:'5'}],streamerBps:100,treasuryBps:200,streamerFee:null,treasuryFee:null});
  await seed('plot-invalid-pm','byte-usdc-devnet',{pm:'void',view:view('locked')});
  await seed('plot-chain-resolved','solana-devnet',{view:view('resolved')});
  await seed('plot-chain-canceled','solana-devnet',{phase:'resolved',view:view('canceled')});
  await seed('plot-byte-expired','byte-usdc-devnet',{settled:false});
  await seed('plot-unpaid','byte-usdc-devnet',{pm:'pm_unpaid'});
  await database.query(readFileSync('migrations/034-market-state-cleanup.sql','utf8'));
  const providers=new MarketProviders(fixtureProvider({config:plotConfig,marketIdentity:twitchMarketHash}));
  const server=createServer();
  await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));
  const base=`http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  server.on('request',cloudApp(database,{AUTH_ORIGIN:base,DATABASE_URL:testDatabaseUrl,PLOT_E2E_LOCAL_ORIGIN:'true',PLOT_TEST_NETWORK:'localnet'},providers));
  type Item={predictionId:string;twitchStatus:string;chainStatus:string|null;venue:unknown};
  const feed=async()=>(await (await fetch(`${base}/api/plot/v1/markets?plotBroadcaster=123`)).json()).markets as Item[];
  try{
   const own=await feed();
   const byId=Object.fromEntries(own.map(item=>[item.predictionId,item]));
   expect(byId['plot-invalid-pm']).toMatchObject({twitchStatus:'canceled',chainStatus:null,venue:null});
   expect(byId['plot-chain-resolved']).toMatchObject({twitchStatus:'resolved',chainStatus:'resolved'});
   expect(byId['plot-chain-canceled']).toMatchObject({twitchStatus:'canceled',chainStatus:'canceled'});
   expect(byId['plot-byte-expired']).toMatchObject({twitchStatus:'canceled',chainStatus:null});
   const unpaid=(await database.query<{payouts_retry_at:Date|null}>("SELECT payouts_retry_at FROM plot_private.plot_twitch_markets WHERE namespace=$1 AND prediction='plot-unpaid'",[database.namespace])).rows[0];
   expect(unpaid.payouts_retry_at).toBeNull();
  }finally{await new Promise(resolve=>server.close(resolve));}
 });
});
