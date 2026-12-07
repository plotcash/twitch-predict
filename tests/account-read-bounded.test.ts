import {test} from 'node:test';
import assert from 'node:assert/strict';
import {Keypair,PublicKey} from '@solana/web3.js';
import type {Database} from '../src/cloud/database.js';
import {twitchMarketHash} from '../src/cloud/plot/identity.js';
import {plotMarketQueries} from '../src/cloud/plot/market-queries.js';
import {SolanaPlotAdapter,plotAddresses,token2022Ata,type PlotSolanaTransport} from '../src/cloud/plot/solana.js';
import {sqlOptions,withDatabase} from './fixtures/database.js';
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
