import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {Pool} from 'pg';
import {Keypair,PublicKey,Transaction} from '@solana/web3.js';
import {Analytics,analyticsFromEnv,operationUuid,reportMarketCreated} from '../src/cloud/analytics.js';
import {parseIntentEvent} from '../src/analytics/events.js';
import {houseBotWallets,operationReporter,placedPrediction} from '../src/cloud/plot/operation-analytics.js';
import {initializeManagedIntents} from '../src/cloud/plot/managed-intents.js';
import {PlotSponsor,type SponsorPolicy,type SponsorDependencies} from '../src/plot/sponsor.js';
import {buildIdlPlotInstruction,type PlotIdl} from '../src/plot/instructions.js';
import {twitchMarketHash} from '../src/cloud/plot/identity.js';
import {TwitchProjection,payFinishedMarkets,reconcileTwitchMarkets} from '../src/cloud/plot/twitch.js';
import {cloudApp} from '../src/cloud/app.js';
import {requestLimits} from '../src/cloud/request-limits.js';
import {failureCode} from '../src/ui/lib/analytics.js';
import type {MarketActor} from '../src/markets/provider.js';
import type {Database} from '../src/cloud/database.js';
import {sqlOptions,testDatabaseUrl,withDatabase} from './fixtures/database.js';
import {withServer} from './fixtures/http.js';
import {fixtureProvider} from './fixtures/provider.js';

type Sent={event:string;uuid:string;timestamp:string;properties:Record<string,unknown>};
function recorder(reply:()=>Promise<Response>=async()=>Response.json({status:1})){
 const sent:Sent[]=[];let requests=0;
 const analytics=new Analytics({key:'phc_test',common:{network:'devnet'},internalAccounts:['team']},async(_url,init)=>{requests++;const response=await reply();if(response.ok)sent.push(...(JSON.parse(String(init?.body)) as {batch:Sent[]}).batch);return response;});
 return {analytics,sent,requests:()=>requests,names:()=>sent.map(item=>item.event)};
}
const visit=()=>`anon-${randomUUID()}`;

test('events accept only their own fields, so private data has nowhere to travel',()=>{
 const anonymousId=visit();
 assert.equal(parseIntentEvent({anonymousId,event:'signed_in',properties:{method:'phantom'}}).event,'signed_in');
 for(const extra of [{email:'a@b.co'},{wallet:'x'},{token:'x'},{$current_url:'https://plot.cash/app?google_ticket=x'},{$set:{a:1}}])
  assert.throws(()=>parseIntentEvent({anonymousId,event:'signed_in',properties:{method:'phantom',...extra}}));
 assert.throws(()=>parseIntentEvent({anonymousId,event:'action_failed',properties:{action:'bet',stage:'sign',code:'Wallet 9xQ failed'}}));
 // Facts belong to the server, and an account id is never a visit id.
 assert.throws(()=>parseIntentEvent({anonymousId,event:'bet_placed',properties:{}}));
 assert.throws(()=>parseIntentEvent({anonymousId:randomUUID(),event:'landing_viewed',properties:{}}));
});

test('failures become a fixed code',()=>{
 assert.equal(failureCode({code:4001}),'canceled');
 assert.equal(failureCode(new TypeError('Failed to fetch')),'network');
 assert.equal(failureCode(new Error('PLOT request pending or rejected (503).')),'unavailable');
 assert.equal(failureCode(new Error('PLOT request pending or rejected (409).')),'rejected');
 assert.equal(failureCode(Object.assign(new Error('no'),{status:401})),'rejected');
 assert.equal(failureCode(undefined),'other');
});

test('a slow, failing or missing PostHog never blocks or throws, and memory stays bounded',async()=>{
 const off=new Analytics({},async()=>{throw new Error('must not send');});
 off.fact('waitlist_joined',{});await off.close();
 const down=recorder(async()=>{throw new TypeError('offline');});
 for(let i=0;i<3000;i++)down.analytics.fact('waitlist_joined',{});
 await down.analytics.close();assert.ok(down.requests()<=6);
 const slow=recorder(()=>new Promise(()=>{}));slow.analytics.fact('waitlist_joined',{});
 const started=Date.now();await slow.analytics.close(50);assert.ok(Date.now()-started<1000);
 // A later report of an operation that was dropped is sent.
 let fail=true;const flaky=recorder(async()=>fail?new Response(null,{status:503}):Response.json({}));
 const report=()=>flaky.analytics.fact('account_created',{method:'phantom'},{person:'a',operation:'a'});
 report();await flaky.analytics.flush();assert.equal(flaky.requests(),2);
 fail=false;report();report();await flaky.analytics.flush();assert.deepEqual(flaky.names(),['account_created']);
});

test('a wrong key turns analytics off instead of stopping the API',()=>{
 assert.equal(analyticsFromEnv({}).enabled,false);
 assert.equal(analyticsFromEnv({POSTHOG_KEY:'phx_personal'}).enabled,false);
 assert.equal(analyticsFromEnv({POSTHOG_KEY:'phc_x',POSTHOG_HOST:'http://evil.example'}).enabled,false);
 assert.equal(analyticsFromEnv({POSTHOG_KEY:'phc_x',POSTHOG_HOST:'https://eu.i.posthog.com/'}).enabled,true);
});

test('the session decides who an event belongs to, and signing in joins the visit to the account',sqlOptions,()=>withDatabase(async(db,accounts)=>{
 const {analytics,sent,names}=recorder(),login=await accounts.walletLogin('analytics-wallet'),anonymousId=visit();
 const app=cloudApp(db,{AUTH_ORIGIN:'https://plot.example',DATABASE_URL:testDatabaseUrl},fixtureProvider(),{analytics});
 await withServer(app,async base=>{
  const post=(path:string,body:unknown,token?:string)=>fetch(base+path,{method:'POST',headers:{'Content-Type':'application/json',...(token?{Authorization:`Bearer ${token}`}:{})},body:JSON.stringify(body)});
  assert.equal((await post('/api/events',{anonymousId,event:'app_opened',properties:{entry:'direct',signed_in:false}})).status,204);
  assert.equal((await post('/api/events',{anonymousId,event:'signed_in',properties:{method:'phantom'}},login.token)).status,204);
  assert.equal((await post('/api/events',{anonymousId,event:'signed_in',properties:{method:'phantom',email:'a@b.co'}},login.token)).status,400);
  assert.equal((await post('/api/events',{anonymousId,event:'landing_viewed',properties:{}},'invalid')).status,204);
  for(let i=0;i<2;i++)assert.equal((await post('/api/waitlist',{email:'Person@example.com',anonymousId})).status,200);
 });
 await analytics.close();
 assert.deepEqual(names(),['app_opened','$identify','signed_in','landing_viewed','waitlist_joined']);
 const [opened,identify,signedIn,invalid]=sent;
 assert.equal(opened.properties.distinct_id,anonymousId);assert.equal(opened.properties.$process_person_profile,false);
 assert.equal(identify.properties.distinct_id,login.account.id);assert.equal(identify.properties.$anon_distinct_id,anonymousId);
 assert.equal(signedIn.properties.distinct_id,login.account.id);assert.equal(signedIn.properties.$process_person_profile,undefined);
 assert.equal(invalid.properties.distinct_id,anonymousId);
 assert.doesNotMatch(JSON.stringify(sent),/example\.com|analytics-wallet/i);
}));

test('a full events limit drops events without touching the app limit',sqlOptions,()=>withDatabase(async db=>{
 const {analytics,sent}=recorder(),limits=requestLimits();
 while(limits.take('events').allowed)continue;
 await withServer(cloudApp(db,{AUTH_ORIGIN:'https://plot.example',DATABASE_URL:testDatabaseUrl},fixtureProvider(),{analytics,requestLimits:limits}),async base=>{
  assert.equal((await fetch(base+'/api/events',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({anonymousId:visit(),event:'landing_viewed',properties:{}})})).status,204);
 });
 await analytics.close();assert.equal(sent.length,0);
 for(let i=0;i<1200;i++)assert.equal(limits.take('public').allowed,true);
}));

const idl=JSON.parse(readFileSync('programs/plot/idl/plot.json','utf8')) as PlotIdl,program=new PublicKey(idl.address),mint=Keypair.generate().publicKey;
const market={broadcaster:'12345',prediction:'plot-fixture'};
const bet=(owner:PublicKey,payer:PublicKey)=>buildIdlPlotInstruction(idl,program,{operation:'place_prediction',owner,payer,mint,marketIdentity:Buffer.from(twitchMarketHash(market.broadcaster,market.prediction),'hex'),existingPosition:true,allowOwnerPayer:true,option:1,amount:250n,sequence:3n});

test('the reported bet is the one stored in the instruction',()=>{
 const owner=Keypair.generate().publicKey;
 assert.deepEqual(placedPrediction(bet(owner,owner).data),{option:1,amount_plot:250});
 assert.throws(()=>placedPrediction(Buffer.alloc(8)));
});

/** A sponsor pool and database that only count queries: a filtered wallet must not reach them. */
function countingPools(){
 const queries:string[]=[];
 const pool={query:async(sql:string)=>{queries.push(sql);return {rows:[]};}} as unknown as Pool;
 return {pool,database:{pool,namespace:'test'} as unknown as Database,queries};
}

test('house bot wallets are not reported as bets',async()=>{
 const bot=Keypair.generate().publicKey.toBase58(),viewer=Keypair.generate().publicKey.toBase58();
 const {analytics,sent}=recorder(),{pool,database,queries}=countingPools();
 const report=operationReporter(analytics,database,pool,program,houseBotWallets({PLOT_HOUSE_BOT_WALLETS:` ${bot} ,`}));
 const actor=(wallet:string):MarketActor=>({id:randomUUID(),wallet,twitch:null,isStreamer:false});
 await report('intent.reconcile',actor(bot),{id:randomUUID(),managed:true,body:{}},{status:'confirmed'});
 await report('intent.submit',actor(bot),{id:randomUUID(),managed:true,body:{}},{status:'submitted'});
 assert.deepEqual(queries,[],'a house bot bet never looks up its intent');
 await report('intent.reconcile',actor(viewer),{id:randomUUID(),managed:true,body:{}},{status:'confirmed'});
 assert.equal(queries.length,1,'any other wallet is looked up as before');
 await analytics.close();assert.equal(sent.length,0);
});

test('house bot wallets ignore entries that are not public keys',()=>{
 const a=Keypair.generate().publicKey.toBase58(),b=Keypair.generate().publicKey.toBase58();
 assert.deepEqual([...houseBotWallets({PLOT_HOUSE_BOT_WALLETS:`${a}, ,not-a-key,${b},0x1234,,`})],[a,b]);
 assert.equal(houseBotWallets({}).size,0);
 assert.equal(houseBotWallets({PLOT_HOUSE_BOT_WALLETS:''}).size,0);
});

test('bets and purchases are reported once verified, with a stable id and date',sqlOptions,()=>withDatabase(async db=>{
 const schema=`sponsor_${randomUUID().replaceAll('-','')}`;await db.query(`CREATE SCHEMA ${schema}`);
 const pool=new Pool({connectionString:testDatabaseUrl,options:`-c search_path=${schema}`});
 try{
  await initializeManagedIntents(pool);
  await new PlotSponsor(pool,Keypair.generate(),{maxFee:0n,maxRent:0n,maxPerUser:0n,maxGlobal:0n,maxNewAccounts:0,maxAccountsPerUser:0,maxAccountsGlobal:0,maxRequestsPerHour:1} as SponsorPolicy,{} as SponsorDependencies).initialize();
  const owner=Keypair.generate().publicKey,wallet=owner.toBase58(),actor:MarketActor={id:randomUUID(),wallet,twitch:null,isStreamer:false};
  await new TwitchProjection(db.pool,db.namespace).register({wallet,twitch:{id:market.broadcaster,login:'streamer'}},{...market,outcomes:['0','1'],closesAt:'2030-01-01T00:00:00Z',timeoutAt:'2030-01-02T00:00:00Z'});
  const created=new Date('2026-12-01T23:59:00Z'),managedId=randomUUID(),phantomId=randomUUID(),ix=bet(owner,owner);
  await pool.query(`INSERT INTO plot_managed_intents(id,user_id,idempotency_key,request_hash,wallet,operation,program_id,instruction,accounts,created_at,expires_at,status) VALUES($1,'u','k','h',$2,'place_prediction',$3,$4,$5,$6,$6,'submitted')`,[managedId,wallet,program.toBase58(),ix.data.toString('base64'),JSON.stringify(ix.keys.map(key=>({pubkey:key.pubkey.toBase58()}))),created]);
  const sponsor=Keypair.generate().publicKey,tx=new Transaction({feePayer:sponsor,recentBlockhash:PublicKey.default.toBase58()}).add(bet(owner,sponsor));
  await pool.query(`INSERT INTO plot_sponsor_intents(id,user_id,idempotency_key,request_hash,wallet,operation,message,unsigned_tx,block_height,fee,rent,new_accounts,status,created_at) VALUES($1,'u','k','h',$2,'place_prediction','',$3,1,0,0,0,'submitted',$4)`,[phantomId,wallet,tx.serialize({requireAllSignatures:false}),created]);
  await db.query(`INSERT INTO plot_private.plot_payment_orders(namespace,id,provider,environment,wallet,amount,receipt_key,status) VALUES($1,'order','usdc','test',$2,1000,'receipt','finalized')`,[db.namespace,wallet]);
  await db.query(`INSERT INTO plot_private.plot_usdc_payments(namespace,id,wallet,amount,recipient,mint,units,created_at,expires_at) VALUES($1,'order',$2,'1000','r','m','1',$3,$3)`,[db.namespace,wallet,created]);

  // Two processes: each reports the same operations, as after a deploy.
  const runs=await Promise.all([recorder(),recorder()].map(async run=>{
   const report=operationReporter(run.analytics,db,pool,program);
   await report('intent.submit',actor,{id:phantomId,body:{}},{status:'submitted'});
   await report('order.confirm',actor,{id:'order',currency:'USDC',body:{}},{key:'receipt',finalized:false});
   await run.analytics.flush();assert.equal(run.sent.length,0,'a broadcast or an unfinished credit is not a fact');
   for(let i=0;i<3;i++)await report('intent.reconcile',actor,{id:managedId,managed:true,body:{}},{status:i?'confirmed':'submitted'});
   for(let i=0;i<2;i++)await report('order.reconcile',actor,{id:'order',currency:'USDC',body:{}},{key:'receipt',finalized:true});
   // Another wallet cannot claim the operation.
   await report('intent.reconcile',{...actor,id:'other',wallet:'other'},{id:managedId,managed:true,body:{}},{status:'confirmed'});
   await run.analytics.close();return run;
  }));
  for(const run of runs){
   assert.deepEqual(run.names(),['bet_placed','points_purchased']);
   const [placed,bought]=run.sent;
   assert.equal(placed.uuid,operationUuid('bet_placed',managedId));assert.equal(placed.timestamp,created.toISOString());
   assert.equal(placed.properties.distinct_id,actor.id);assert.equal(placed.properties.market_id,'12345:plot-fixture');assert.equal(placed.properties.channel,'streamer');
   assert.equal(placed.properties.option,1);assert.equal(placed.properties.amount_plot,250);assert.equal(placed.properties.wallet_kind,'managed');
   assert.equal(bought.properties.amount_plot,1000);assert.equal(bought.timestamp,created.toISOString());
   assert.ok(!JSON.stringify(run.sent).includes(wallet));
  }
  assert.deepEqual(runs[0].sent.map(item=>item.uuid),runs[1].sent.map(item=>item.uuid));

  await pool.query("UPDATE plot_sponsor_intents SET status='confirmed'");
  const phantom=recorder();await operationReporter(phantom.analytics,db,pool,program)('intent.reconcile',actor,{id:phantomId,body:{}},{status:'confirmed'});await phantom.analytics.close();
  assert.equal(phantom.sent[0].properties.amount_plot,250);assert.equal(phantom.sent[0].properties.wallet_kind,'phantom');assert.equal(phantom.sent[0].properties.channel,'streamer');
 }finally{await pool.end();await db.query(`DROP SCHEMA ${schema} CASCADE`);}
}));

test('a market reports its creation, its end and its payouts once',sqlOptions,()=>withDatabase(async db=>{
 const {analytics,sent}=recorder();
 await new TwitchProjection(db.pool,db.namespace).register({wallet:'w',twitch:{id:market.broadcaster,login:'streamer'}},{...market,outcomes:['0','1'],closesAt:'2030-01-01T00:00:00Z',timeoutAt:'2030-01-02T00:00:00Z'});
 for(let i=0;i<2;i++)await reportMarketCreated(analytics,db,market.broadcaster,market.prediction,'lol');
 const ended:string[]=[],chain={read:async()=>({phase:'canceled' as const}),lock:async()=>{},resolve:async()=>{},cancel:async()=>{}};
 const cycle=()=>reconcileTwitchMarkets(db.pool,db.namespace,chain,Date.now(),undefined,(row,result)=>ended.push(`${row.prediction}:${result}`));
 await Promise.all([cycle(),cycle()]);await cycle();
 assert.deepEqual(ended,['plot-fixture:canceled']);
 let owed=2;const paid:number[]=[],pay=()=>payFinishedMarkets(db.pool,db.namespace,{...chain,payOut:async()=>owed},undefined,undefined,(_row,attempts)=>paid.push(attempts));
 await pay();assert.deepEqual(paid,[],'payouts still owed');
 owed=0;await db.query('UPDATE plot_private.plot_twitch_markets SET payouts_retry_at=now() WHERE namespace=$1',[db.namespace]);await Promise.all([pay(),pay()]);await pay();
 assert.deepEqual(paid,[1]);
 await analytics.close();assert.equal(sent.length,1);
 assert.equal(sent[0].properties.distinct_id,'system');assert.equal(sent[0].properties.channel,'streamer');assert.equal(sent[0].properties.origin,'lol');
}));
