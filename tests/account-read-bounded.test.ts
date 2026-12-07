import {test} from 'node:test';
import assert from 'node:assert/strict';
import {Keypair,PublicKey} from '@solana/web3.js';
import {cloudApp} from '../src/cloud/app.js';
import type {Database} from '../src/cloud/database.js';
import {twitchMarketHash} from '../src/cloud/plot/identity.js';
import {plotMarketQueries} from '../src/cloud/plot/market-queries.js';
import {SolanaPlotAdapter,plotAddresses,token2022Ata,type PlotSolanaTransport} from '../src/cloud/plot/solana.js';
import {sqlOptions,testDatabaseUrl,withDatabase} from './fixtures/database.js';
import {withServer} from './fixtures/http.js';
import {fixtureProvider} from './fixtures/provider.js';
import {plotChain,seedPlotMarkets,type PlotChain} from './fixtures/plot-chain.js';

/** The adapter as the runtime builds it: bindings and markets from the database, accounts from the chain. */
function adapterFor(db:Database,chain:PlotChain,o:{transport?:PlotSolanaTransport;markets?:boolean}={}){
 const queries=plotMarketQueries(db.pool,db.namespace),lookups={markets:0};
 const markets=o.markets===false?undefined:(identities:string[])=>{lookups.markets++;return queries.markets(identities);};
 const adapter=new SolanaPlotAdapter(o.transport??chain.transport,{program:chain.program,mint:chain.mint,paymentAuthority:chain.payment,resolver:chain.resolver,binding:queries.binding,markets});
 return {adapter,lookups};
}
const byMarket=<T extends {marketId:string}>(positions:T[])=>[...positions].sort((a,b)=>a.marketId.localeCompare(b.marketId));
const marketAddress=(chain:PlotChain,ref:{broadcaster:string;prediction:string})=>plotAddresses(chain.program).market(twitchMarketHash(ref.broadcaster,ref.prediction)).toBase58();

/** 40 markets with chain accounts; the viewer won and claimed, lost, got a refund and holds an open bet. */
async function scenario(db:Database){
 const chain=plotChain(),viewer=Keypair.generate().publicKey,rows=await seedPlotMarkets(db,{count:40});
 for(const row of rows)chain.addMarket({...row,state:row.phase,winner:0,totals:[600n,400n],net:960n});
 const [won,lost]=rows.filter(row=>row.phase==='resolved'),canceled=rows.find(row=>row.phase==='canceled')!,open=rows.find(row=>row.phase==='open')!;
 chain.addPosition({...won,owner:viewer,option:0,stake:100n,claimed:true,sequence:3n});
 chain.addPosition({...lost,owner:viewer,option:1,stake:100n,claimed:true,sequence:4n});
 chain.addPosition({...canceled,owner:viewer,option:1,stake:50n,sequence:5n});
 chain.addPosition({...open,owner:viewer,option:0,stake:25n,sequence:6n});
 for(const [index,row] of rows.entries())chain.addPosition({...row,owner:Keypair.generate().publicKey,option:index%2,stake:10n});
 chain.setBalance(viewer,1_000n);
 return {chain,viewer,rows,mine:[won,lost,canceled,open]};
}

test('PLOT account lists claimed, lost, canceled and open positions exactly as the full-history read',sqlOptions,()=>withDatabase(async db=>{
 const {chain,viewer,rows,mine}=await scenario(db),{adapter}=adapterFor(db,chain);
 const full=await adapter.account(viewer.toBase58(),rows);
 chain.reset();
 const found=await adapter.account(viewer.toBase58());
 assert.equal(found.balance,'1000');assert.equal(found.readStatus,'finalized');
 assert.deepEqual(byMarket(found.positions),byMarket(full.positions),'same positions, field by field');
 assert.deepEqual(byMarket(found.positions).map(p=>[p.marketId,p.chainStatus,p.stake,p.payout,p.claimed]),byMarket([
  {marketId:`${mine[0].broadcaster}:${mine[0].prediction}`,chainStatus:'resolved',stake:'100',payout:'160',claimed:true},
  {marketId:`${mine[1].broadcaster}:${mine[1].prediction}`,chainStatus:'resolved',stake:'100',payout:'0',claimed:true},
  {marketId:`${mine[2].broadcaster}:${mine[2].prediction}`,chainStatus:'canceled',stake:'50',payout:'50',claimed:false},
  {marketId:`${mine[3].broadcaster}:${mine[3].prediction}`,chainStatus:'open',stake:'25',payout:null,claimed:false},
 ]).map(p=>[p.marketId,p.chainStatus,p.stake,p.payout,p.claimed]));
 // Only the viewer's own markets are read: no Market or Position of the other 36.
 assert.equal(chain.calls.getProgramAccounts,1);
 assert.deepEqual(chain.calls.batches.map(batch=>[...batch].sort()),[[token2022Ata(viewer,chain.mint).toBase58(),...mine.map(ref=>marketAddress(chain,ref))].sort()]);
 assert.deepEqual(chain.calls.singles,[],'the config was verified by the first read');
}));

test('a position whose market is not in this namespace is ignored',sqlOptions,()=>withDatabase(async db=>{
 const {chain,viewer,mine}=await scenario(db),{adapter}=adapterFor(db,chain);
 const elsewhere={broadcaster:'999',prediction:'plot-elsewhere',outcomes:['yes','no']};
 chain.addMarket({...elsewhere,state:'open',totals:[10n,0n]});
 chain.addPosition({...elsewhere,owner:viewer,option:0,stake:10n});
 const found=await adapter.account(viewer.toBase58());
 assert.deepEqual(found.positions.map(p=>p.marketId).sort(),mine.map(ref=>`${ref.broadcaster}:${ref.prediction}`).sort());
}));

test('PLOT account of a wallet without positions reads only its balance',sqlOptions,()=>withDatabase(async db=>{
 const {chain}=await scenario(db),{adapter,lookups}=adapterFor(db,chain),lonely=Keypair.generate().publicKey;
 chain.setBalance(lonely,42n);
 await adapter.account(Keypair.generate().publicKey.toBase58(),[]);chain.reset();
 assert.deepEqual(await adapter.account(lonely.toBase58()),{wallet:lonely.toBase58(),balance:'42',positions:[],readStatus:'finalized'});
 assert.equal(chain.calls.getProgramAccounts,1);
 assert.deepEqual(chain.calls.batches,[[token2022Ata(lonely,chain.mint).toBase58()]]);
 assert.equal(lookups.markets,0,'no market query');
 // Without a token account the balance is zero, as today.
 const empty=Keypair.generate().publicKey;
 assert.deepEqual(await adapter.account(empty.toBase58()),{wallet:empty.toBase58(),balance:'0',positions:[],readStatus:'finalized'});
}));

test('PLOT account discovery fails closed without its transport, its market lookup or with a foreign position',sqlOptions,()=>withDatabase(async db=>{
 const {chain,viewer,mine}=await scenario(db),wallet=viewer.toBase58();
 await assert.rejects(adapterFor(db,chain,{transport:{...chain.transport,positions:undefined}}).adapter.account(wallet),{message:'Account discovery unavailable'});
 await assert.rejects(adapterFor(db,chain,{markets:false}).adapter.account(wallet),{message:'Account discovery unavailable'});
 // With a list it still reads exactly that list, as today.
 assert.equal((await adapterFor(db,chain,{markets:false}).adapter.account(wallet,mine)).positions.length,4);
 const answering=(edit:(found:Awaited<ReturnType<typeof chain.transport.positions>>)=>Awaited<ReturnType<typeof chain.transport.positions>>)=>({...chain.transport,positions:async(program:PublicKey,owner:PublicKey)=>edit(await chain.transport.positions(program,owner))});
 const stranger=Keypair.generate().publicKey;chain.addPosition({...mine[0],owner:stranger,option:0,stake:1n});
 const foreign=(await chain.transport.positions(chain.program,stranger))[0];
 await assert.rejects(adapterFor(db,chain,{transport:answering(found=>[...found,foreign])}).adapter.account(wallet),{message:'Invalid position'});
 await assert.rejects(adapterFor(db,chain,{transport:answering(found=>[{...found[0],pubkey:found[1].pubkey},...found.slice(1)])}).adapter.account(wallet),{message:'Invalid position'});
 await assert.rejects(adapterFor(db,chain,{transport:{...chain.transport,positions:async()=>{throw new Error('429');}}}).adapter.account(wallet),{message:'429'});
}));

// pg's pool.query checks out a client through pool.connect synchronously; that inner connect is the same query.
const countQueries=(db:Database)=>{
 const counter={queries:0},query=db.pool.query.bind(db.pool),connect=db.pool.connect.bind(db.pool);let inQuery=false;
 db.pool.query=((...args:Parameters<typeof query>)=>{counter.queries++;inQuery=true;try{return query(...args);}finally{inQuery=false;}}) as typeof db.pool.query;
 db.pool.connect=((...args:Parameters<typeof connect>)=>{if(!inQuery)counter.queries++;return connect(...args);}) as typeof db.pool.connect;
 return counter;
};
/** The real router and session in front of the PLOT adapter: only the provider object is assembled here. */
const plotProvider=(adapter:SolanaPlotAdapter)=>fixtureProvider({config:{id:'solana-devnet',network:'test',asset:{id:'plot',symbol:'PLOT',decimals:0},execution:'solana'},marketIdentity:twitchMarketHash,
 account:(wallet,only)=>adapter.account(wallet,only)});
const serveAccount=async(db:Database,adapter:SolanaPlotAdapter,work:(get:(token?:string)=>Promise<{status:number;body:unknown}>)=>Promise<void>)=>
 withServer(cloudApp(db,{AUTH_ORIGIN:'https://plot.example',DATABASE_URL:testDatabaseUrl},plotProvider(adapter)),base=>work(async token=>{
  const response=await fetch(`${base}/api/plot/v1/account`,{headers:token?{authorization:`Bearer ${token}`}:{}});
  return {status:response.status,body:await response.json()};
 }));

/** One account request over `count` markets (all on chain), 300 positions of other wallets and 2 of the viewer. */
async function boundedRead(count:number){
 return withDatabase(async(db,accounts)=>{
  const chain=plotChain(),viewer=Keypair.generate().publicKey,rows=await seedPlotMarkets(db,{count});
  for(const row of rows)chain.addMarket({...row,state:row.phase,winner:0,totals:[600n,400n],net:960n});
  for(let i=0;i<300;i++)chain.addPosition({...rows[i%rows.length],owner:Keypair.generate().publicKey,option:i%2,stake:10n});
  const mine=[rows.find(row=>row.phase==='resolved')!,rows.find(row=>row.phase==='open')!];
  chain.addPosition({...mine[0],owner:viewer,option:0,stake:100n,claimed:true});chain.addPosition({...mine[1],owner:viewer,option:1,stake:20n});
  chain.setBalance(viewer,500n);
  const {token}=await accounts.walletLogin(viewer.toBase58()),{adapter}=adapterFor(db,chain),counter=countQueries(db);
  let result:{status:number;body:unknown;sql:number}|undefined;
  await serveAccount(db,adapter,async get=>{
   assert.equal((await get(token)).status,200,'warm-up: the config is verified and cached');
   chain.reset();counter.queries=0;
   const read=await get(token);result={...read,sql:counter.queries};
  });
  return {...result!,chain:{...chain.calls,batches:chain.calls.batches.map(batch=>[...batch])},expected:[token2022Ata(viewer,chain.mint).toBase58(),...mine.map(ref=>marketAddress(chain,ref))],mine};
 });
}

test('GET /account with 200 markets and 2 positions makes 1 getProgramAccounts, 1 batch of 3 keys and the same SQL as with 20',sqlOptions,async()=>{
 const large=await boundedRead(200),small=await boundedRead(20);
 for(const read of [large,small]){
  assert.equal(read.status,200);
  const body=read.body as {balance:string;positions:{marketId:string}[]};
  assert.equal(body.balance,'500');
  assert.deepEqual(body.positions.map(p=>p.marketId).sort(),read.mine.map(ref=>`${ref.broadcaster}:${ref.prediction}`).sort());
  assert.equal(read.chain.getProgramAccounts,1);
  assert.equal(read.chain.batches.length,1);
  assert.equal(read.chain.batches[0][0],read.expected[0],'the balance first');
  assert.deepEqual([...read.chain.batches[0]].sort(),[...read.expected].sort());
  assert.equal(read.chain.getAccountInfo,0,'no Position read by address');
 }
 assert.equal(large.sql,small.sql,'the SQL per request does not grow with the markets');
 assert.equal(large.sql,2,'the session and one market query');
});

test('GET /account fails closed: discovery unavailable, RPC error or foreign position answer 503, and session errors keep their status',sqlOptions,()=>withDatabase(async(db,accounts)=>{
 const {chain,viewer,mine}=await scenario(db),{token}=await accounts.walletLogin(viewer.toBase58()),unavailable={error:'Account unavailable'};
 const stranger=Keypair.generate().publicKey;chain.addPosition({...mine[0],owner:stranger,option:0,stake:1n});
 const foreign=(await chain.transport.positions(chain.program,stranger))[0];
 const cases:{name:string;transport?:PlotSolanaTransport;markets?:boolean}[]=[
  {name:'no market lookup',markets:false},
  {name:'no positions transport',transport:{...chain.transport,positions:undefined}},
  {name:'positions RPC fails',transport:{...chain.transport,positions:async()=>{throw new Error('429 Too Many Requests');}}},
  {name:'batched read fails',transport:{...chain.transport,accounts:async()=>{throw new Error('timeout');}}},
  {name:'foreign position',transport:{...chain.transport,positions:async(program:PublicKey,owner:PublicKey)=>[...await chain.transport.positions(program,owner),foreign]}},
  {name:'position at another address',transport:{...chain.transport,positions:async(program:PublicKey,owner:PublicKey)=>{const found=await chain.transport.positions(program,owner);return [{...found[0],pubkey:found[1].pubkey},...found.slice(1)];}}},
 ];
 for(const c of cases){
  const {adapter}=adapterFor(db,chain,c);
  await serveAccount(db,adapter,async get=>{
   const read=await get(token);
   assert.equal(read.status,503,c.name);assert.deepEqual(read.body,unavailable,c.name);
  });
 }
 const google=await accounts.loginWithGoogle({id:'google-no-wallet',displayName:'No wallet',linkedAt:new Date().toISOString()});
 await serveAccount(db,adapterFor(db,chain).adapter,async get=>{
  const anonymous=await get();assert.equal(anonymous.status,401);assert.deepEqual(anonymous.body,unavailable);
  // As before #132: the router answers 503 for a session without a wallet (its catch maps only SessionError and ZodError).
  const walletless=await get(google.token);assert.equal(walletless.status,503);assert.deepEqual(walletless.body,unavailable);
  assert.equal((await get(token)).status,200);
 });
}));
