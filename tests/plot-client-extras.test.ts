import {test} from 'node:test';
import assert from 'node:assert/strict';
import {Keypair} from '@solana/web3.js';
import {BYTE_PROVIDER_ID} from '../src/markets/byte/program.js';
import {PlotClientController} from '../src/plot/client-controller.js';

const token='ab'.repeat(32);
const future=new Date(Date.now()+3_600_000).toISOString(),past=new Date(Date.now()-86_400_000).toISOString();
const plotConfig={id:'solana-devnet',network:'devnet',asset:{id:'plot',symbol:'PLOT',decimals:0},execution:'solana',program:Keypair.generate().publicKey.toBase58(),mint:Keypair.generate().publicKey.toBase58()};
const live={id:'b0:plot-live',broadcasterId:'b0',predictionId:'plot-live',marketIdentity:'ef'.repeat(32),title:'Live',options:[{id:'a',label:'A',optionIndex:0,stake:'600'},{id:'b',label:'B',optionIndex:1,stake:'400'}],twitchStatus:'open',winnerId:null,chainStatus:'open',streamerBps:100,treasuryBps:100,streamerFee:null,treasuryFee:null,closesAt:future,timeoutAt:future};
/** Settled long ago: the feed no longer lists it. */
const old={...live,id:'b9:plot-old',broadcasterId:'b9',predictionId:'plot-old',marketIdentity:'cd'.repeat(32),title:'Old',twitchStatus:'resolved',winnerId:'a',chainStatus:'resolved',closesAt:past,timeoutAt:past};
const unconfirmed={...old,chainStatus:null,options:old.options.map(o=>({...o,optionIndex:null,stake:null})),streamerBps:null,treasuryBps:null};
const position=(marketId:string)=>({marketId,optionId:'a',optionIndex:0,sequence:'1',stake:'10',payout:null,claimed:false,chainStatus:'resolved'});
const OLD_IDS=`/api/plot/v1/markets?ids=${encodeURIComponent(old.id)}`;

/** `ids` answers each refresh in turn: a market list, an HTTP status, or 'network' for a failed request. */
/** `byteFailures` is how many Byte account reads fail before they answer. `feedHold` keeps the feed request pending until it resolves. */
function setup(o:{feed?:unknown[];positions?:string[];bytePositions?:string[];byteFailures?:number;ids?:(unknown[]|number|'network')[]}={}){
 const calls:string[]=[];
 const state={wallet:Keypair.generate().publicKey.toBase58(),positions:o.positions??[],bytePositions:o.bytePositions??[],feed:o.feed??[live],byteFailures:o.byteFailures??0,feedHold:null as Promise<void>|null};
 const ids=[...o.ids??[]];
 const fetchImpl=(async(url:string|URL|Request)=>{
  const {pathname,search}=new URL(String(url)),path=pathname+search;
  calls.push(path);
  const json=(value:unknown,status=200)=>new Response(JSON.stringify(value),{status});
  if(path==='/api/plot/v1/config')return json(plotConfig);
  if(path==='/api/plot/v1/markets'){await state.feedHold;return json({markets:state.feed});}
  if(path.startsWith('/api/plot/v1/markets?ids=')){
   const next=ids.shift()??500;
   if(next==='network')throw new TypeError('fetch failed');
   return typeof next==='number'?json({error:'Markets unavailable'},next):json({markets:next});
  }
  if(path==='/api/plot/v1/account')return json({wallet:state.wallet,balance:'1000',readStatus:'finalized',positions:state.positions.map(position)});
  if(path===`/api/plot/v1/account?providerId=${BYTE_PROVIDER_ID}`){
   if(state.byteFailures>0){state.byteFailures--;return json({error:'Account unavailable'},503);}
   return json({wallet:state.wallet,balance:'0',readStatus:'finalized',positions:state.bytePositions.map(position)});
  }
  return json({error:'not found'},404);
 }) as typeof fetch;
 const values=new Map<string,string>();
 const controller=new PlotClientController({base:'https://plot.test',stateStore:{getItem:async k=>values.get(k)??null,setItem:async(k,v)=>{values.set(k,v);}},randomId:()=>'key-1',fetchImpl});
 const login=()=>controller.loginWithSession({wallet:state.wallet,token});
 const idsCalls=()=>calls.filter(c=>c.startsWith('/api/plot/v1/markets?ids='));
 const byteReads=()=>calls.filter(c=>c===`/api/plot/v1/account?providerId=${BYTE_PROVIDER_ID}`).length;
 return {calls,state,controller,login,idsCalls,byteReads};
}
const ids=(markets:{id:string}[])=>markets.map(m=>m.id);

test('a final market of a position outside the feed is asked for once and shown, not bettable',async()=>{
 const {controller,login,idsCalls}=setup({positions:[old.id],ids:[[old]]});
 await login();
 const first=await controller.refresh();
 assert.deepEqual(idsCalls(),[OLD_IDS]);
 assert.deepEqual(ids(first.markets),[live.id,old.id]);
 assert.equal(first.markets[1].winnerId,'a');
 assert.equal(controller.predictionAvailable(old.id),false);
 const second=await controller.refresh();
 assert.deepEqual(idsCalls(),[OLD_IDS]);
 assert.deepEqual(ids(second.markets),[live.id,old.id]);
});

test('a market without a chain state yet is asked for again on the next refresh',async()=>{
 const {controller,login,idsCalls}=setup({positions:[old.id],ids:[[unconfirmed],[old]]});
 await login();
 assert.equal((await controller.refresh()).markets[1].chainStatus,null);
 const second=await controller.refresh();
 assert.deepEqual(idsCalls(),[OLD_IDS,OLD_IDS]);
 assert.equal(second.markets[1].chainStatus,'resolved');
});

for(const failure of [500,'network'] as const){
 test(`when ?ids= fails (${failure}) the rest is shown and it is asked again`,async()=>{
  const {controller,login,idsCalls}=setup({positions:[old.id,live.id],ids:[failure,[old]]});
  await login();
  const first=await controller.refresh();
  assert.deepEqual(ids(first.markets),[live.id]);
  assert.deepEqual(first.account?.positions.map(p=>p.marketId),[old.id,live.id]);
  const second=await controller.refresh();
  assert.deepEqual(idsCalls(),[OLD_IDS,OLD_IDS]);
  assert.deepEqual(ids(second.markets),[live.id,old.id]);
 });
}

test('a market already in the feed is not asked for',async()=>{
 const {controller,login,idsCalls}=setup({positions:[live.id]});
 await login();
 assert.deepEqual(ids((await controller.refresh()).markets),[live.id]);
 assert.deepEqual(idsCalls(),[]);
});

test('another wallet drops the markets of the previous one',async()=>{
 const {controller,state,login}=setup({positions:[old.id],ids:[[old]]});
 await login();
 assert.deepEqual(ids((await controller.refresh()).markets),[live.id,old.id]);
 state.wallet=Keypair.generate().publicKey.toBase58();state.positions=[];
 assert.deepEqual(ids((await login()).markets),[live.id]);
 assert.deepEqual(ids((await controller.refresh()).markets),[live.id]);
});

test('the Byte lane is read without Byte markets in the feed, and its markets outside the feed are asked for',async()=>{
 const {calls,controller,login,idsCalls}=setup({bytePositions:[old.id],ids:[[old]]});
 await login();
 const snapshot=await controller.refresh();
 assert.ok(calls.includes(`/api/plot/v1/account?providerId=${BYTE_PROVIDER_ID}`));
 assert.deepEqual(snapshot.accounts[BYTE_PROVIDER_ID]?.positions.map(p=>p.marketId),[old.id]);
 assert.deepEqual(idsCalls(),[OLD_IDS]);
 assert.deepEqual(ids(snapshot.markets),[live.id,old.id]);
});

test('without Byte markets or positions the Byte lane is read on the first refresh only, and again for another wallet',async()=>{
 const {controller,state,login,byteReads}=setup();
 await login();
 assert.deepEqual((await controller.refresh()).accounts[BYTE_PROVIDER_ID]?.positions,[]);
 assert.equal(byteReads(),1);
 await controller.refresh();
 assert.equal(byteReads(),1);
 state.wallet=Keypair.generate().publicKey.toBase58();state.bytePositions=[live.id];
 await login();
 assert.deepEqual((await controller.refresh()).accounts[BYTE_PROVIDER_ID]?.positions.map(p=>p.marketId),[live.id]);
 assert.equal(byteReads(),2);
});

test('the Byte lane is read again while it has positions, and stops once it has none',async()=>{
 const {controller,state,login,byteReads}=setup({bytePositions:[live.id]});
 await login();
 await controller.refresh();
 assert.equal((await controller.refresh()).accounts[BYTE_PROVIDER_ID]?.positions.length,1);
 assert.equal(byteReads(),2);
 state.bytePositions=[];
 assert.deepEqual((await controller.refresh()).accounts[BYTE_PROVIDER_ID]?.positions,[]);
 assert.equal(byteReads(),3);
 await controller.refresh();
 assert.equal(byteReads(),3);
});

test('the Byte lane is read on every refresh while the feed has Byte markets',async()=>{
 const byteLive={...live,id:'b1:byte-live',broadcasterId:'b1',predictionId:'byte-live',marketIdentity:'ab'.repeat(32),providerId:BYTE_PROVIDER_ID};
 const {controller,state,login,byteReads}=setup();
 await login();
 await controller.refresh();
 state.feed=[live,byteLive];
 await controller.refresh();
 await controller.refresh();
 assert.equal(byteReads(),3);
 state.feed=[live];
 await controller.refresh();
 await controller.refresh();
 // The refresh right after the feed loses its Byte markets still reads the lane once, because it no longer waits for the feed to decide.
 assert.equal(byteReads(),4);
});

test('the Byte lane is read alongside the feed when the previous feed had Byte markets',async()=>{
 const byteLive={...live,id:'b1:byte-live',broadcasterId:'b1',predictionId:'byte-live',marketIdentity:'ab'.repeat(32),providerId:BYTE_PROVIDER_ID};
 const {controller,state,login,byteReads}=setup({feed:[live,byteLive]});
 await login();
 assert.deepEqual((await controller.refresh()).accounts[BYTE_PROVIDER_ID]?.positions,[]);
 const before=byteReads();
 let release!:()=>void;
 state.feedHold=new Promise(resolve=>{release=resolve;});
 const second=controller.refresh();
 for(let i=0;i<50&&byteReads()===before;i++)await new Promise(resolve=>setImmediate(resolve));
 assert.equal(byteReads(),before+1,'the Byte account is asked for before the feed answers');
 release();
 assert.deepEqual((await second).accounts[BYTE_PROVIDER_ID]?.positions,[]);
 assert.equal(byteReads(),before+1);
});

test('a failed Byte lane read is tried again after 60 s, or right away when the feed has Byte markets',async t=>{
 let now=Date.now();
 t.mock.method(Date,'now',()=>now);
 const byteLive={...live,id:'b1:byte-live',broadcasterId:'b1',predictionId:'byte-live',marketIdentity:'ab'.repeat(32),providerId:BYTE_PROVIDER_ID};
 const {controller,state,login,byteReads}=setup({bytePositions:[live.id],byteFailures:2});
 await login();
 assert.equal((await controller.refresh()).accounts[BYTE_PROVIDER_ID],null);
 now+=59_999;
 await controller.refresh();
 assert.equal(byteReads(),1);
 now+=1;
 assert.equal((await controller.refresh()).accounts[BYTE_PROVIDER_ID],null);
 assert.equal(byteReads(),2);
 state.feed=[live,byteLive];
 assert.deepEqual((await controller.refresh()).accounts[BYTE_PROVIDER_ID]?.positions.map(p=>p.marketId),[live.id]);
 assert.equal(byteReads(),3);
});

test('a Byte lane with positions is read again on the next refresh after a failure',async()=>{
 const {controller,state,login,byteReads}=setup({bytePositions:[live.id]});
 await login();
 assert.equal((await controller.refresh()).accounts[BYTE_PROVIDER_ID]?.positions.length,1);
 state.byteFailures=1;
 assert.equal((await controller.refresh()).accounts[BYTE_PROVIDER_ID],null);
 assert.deepEqual((await controller.refresh()).accounts[BYTE_PROVIDER_ID]?.positions.map(p=>p.marketId),[live.id]);
 assert.equal(byteReads(),3);
});

test('without a session no extra markets are asked for',async()=>{
 const {controller,idsCalls}=setup({positions:[old.id]});
 assert.deepEqual(ids((await controller.refresh()).markets),[live.id]);
 assert.deepEqual(idsCalls(),[]);
});
