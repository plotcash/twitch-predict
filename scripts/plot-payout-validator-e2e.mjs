// Test-only: the payout worker against the real program on an isolated validator, with ephemeral keys.
// Build the program and install programs/plot/tests first, then:
//   PLOT_TEST_DATABASE_URL=postgres://…(disposable) npx tsx scripts/plot-payout-validator-e2e.mjs
import {createRequire} from 'node:module';
import {spawn} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {mkdtempSync,readFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import net from 'node:net';
import assert from 'node:assert/strict';
import {Connection,Keypair,PublicKey,SystemProgram} from '@solana/web3.js';
import {Database} from '../src/cloud/database.ts';
import {SolanaPlotAdapter,TOKEN_2022,plotAddresses,testRpcTransport,token2022Ata} from '../src/cloud/plot/solana.ts';
import {twitchMarketHash,twitchOutcomeHash} from '../src/cloud/plot/identity.ts';
import {TwitchProjection,payFinishedMarkets,reconcileTwitchMarkets} from '../src/cloud/plot/twitch.ts';
const root=resolve('programs/plot'),url=process.env.PLOT_TEST_DATABASE_URL;
if(!url||!['localhost','127.0.0.1','[::1]'].includes(new URL(url).hostname))throw new Error('PLOT_TEST_DATABASE_URL must be a disposable local PostgreSQL');
const require=createRequire(join(root,'tests/package.json')),anchor=require('@coral-xyz/anchor'),spl=require('@solana/spl-token');
const idl=JSON.parse(readFileSync(join(root,'idl/plot.json'),'utf8')),programId=new PublicKey(idl.address),{config,mintAuthority,market:marketPda,position}=plotAddresses(programId);
const [admin,payment,resolver,streamer,mint,loser]=Array.from({length:6},()=>Keypair.generate()),winners=Array.from({length:8},()=>Keypair.generate());
const freePort=()=>new Promise((done,fail)=>{const s=net.createServer();s.on('error',fail);s.listen(0,'127.0.0.1',()=>{const {port}=s.address();s.close(()=>done(port));});});
const sleep=ms=>new Promise(done=>setTimeout(done,ms));
const ledger=mkdtempSync(join(tmpdir(),'plot-payout-')),port=await freePort();
// The validator serves websockets on port+1.
const apart=async()=>{for(;;){const other=await freePort();if(Math.abs(other-port)>1)return other;}},faucet=await apart(),gossip=await apart();
const validator=spawn('solana-test-validator',['--ledger',ledger,'--rpc-port',String(port),'--faucet-port',String(faucet),'--gossip-port',String(gossip),'--upgradeable-program',programId.toBase58(),join(root,'onchain/target/deploy/plot.so'),admin.publicKey.toBase58(),'--quiet'],{stdio:'ignore'});
const db=new Database(url,`payout-e2e-${randomUUID()}`,{env:{}});
try{
 const rpc=`http://127.0.0.1:${port}`,connection=new Connection(rpc,'confirmed');
 for(let i=0;;i++){try{await connection.getLatestBlockhash();break;}catch(error){if(i>120||validator.exitCode!==null)throw error;await sleep(500);}}
 for(const k of [admin,payment,resolver])await connection.confirmTransaction(await connection.requestAirdrop(k.publicKey,2e9),'confirmed');
 const program=new anchor.Program(idl,new anchor.AnchorProvider(connection,new anchor.Wallet(admin),{commitment:'confirmed'})),BN=anchor.BN;
 const programData=PublicKey.findProgramAddressSync([programId.toBuffer()],new PublicKey('BPFLoaderUpgradeab1e11111111111111111111111'))[0];
 await program.methods.initializeConfig(payment.publicKey,resolver.publicKey,admin.publicKey,200,200).accountsStrict({admin:admin.publicKey,program:programId,programData,config,systemProgram:SystemProgram.programId}).rpc();
 await program.methods.initializeMint(0).accountsStrict({admin:admin.publicKey,config,mint:mint.publicKey,mintAuthority,tokenProgram:TOKEN_2022,systemProgram:SystemProgram.programId}).signers([mint]).rpc();
 const transport=await testRpcTransport({url:rpc,network:'localnet',expectedLocalGenesis:await connection.getGenesisHash(),payment,resolver});
 const binding=async(b,p)=>({identity:twitchMarketHash(b,p),optionHashes:Object.fromEntries(['yes','no'].map(id=>[id,twitchOutcomeHash(b,p,id)]))});
 const chain=new SolanaPlotAdapter(transport,{program:programId,mint:mint.publicKey,paymentAuthority:payment.publicKey,resolver:resolver.publicKey,binding});
 // Resolve creates the treasury and streamer token accounts itself, idempotently; neither exists yet.
 const finalized=async work=>{for(let i=0;i<120;i++){try{if(await work())return;}catch{/* not finalized yet */}await sleep(500);}throw new Error('Timed out');};
 const credit=async(k,amount,n)=>{const signature=await chain.submitCredit({key:n.toString(16).padStart(64,'0'),wallet:k.publicKey.toBase58(),amount});await connection.confirmTransaction(signature,'confirmed');};
 await finalized(async()=>{await chain.findPaymentReceipt('f'.repeat(64));return true;});
 let n=1;for(const k of [...winners,loser])await credit(k,'200',n++);

 await db.migrate();const projection=new TwitchProjection(db.pool,db.namespace);
 const start=Math.floor(Date.now()/1000),close=start+45;
 for(const prediction of ['won','void'])await projection.register({wallet:streamer.publicKey.toBase58(),twitch:{id:'b'}},{broadcaster:'b',prediction,outcomes:['yes','no'],closesAt:new Date(close*1000).toISOString(),timeoutAt:new Date((close+600)*1000).toISOString()});
 await reconcileTwitchMarkets(db.pool,db.namespace,chain);
 for(const prediction of ['won','void'])await finalized(()=>chain.exists('b',prediction));
 const bet=(k,prediction,option)=>{const market=marketPda(twitchMarketHash('b',prediction));return program.methods.placePrediction(option,new BN(100),new BN(0)).accountsStrict({owner:k.publicKey,payer:admin.publicKey,config,market,position:position(market,k.publicKey),mint:mint.publicKey,source:token2022Ata(k.publicKey,mint.publicKey),tokenProgram:TOKEN_2022,systemProgram:SystemProgram.programId}).signers([k]).rpc();};
 for(const prediction of ['won','void'])await Promise.all([...winners.map(k=>bet(k,prediction,0)),bet(loser,prediction,1)]);
 // One winner closes the empty token account before being paid.
 const closer=winners[7];await spl.closeAccount(connection,admin,token2022Ata(closer.publicKey,mint.publicKey),admin.publicKey,closer,[],{commitment:'confirmed'},TOKEN_2022);
 await projection.ingest({id:'r',broadcaster:'b',prediction:'won',kind:'resolve',winner:'yes',source:'streamer'});
 await projection.ingest({id:'c',broadcaster:'b',prediction:'void',kind:'cancel',source:'streamer'});
 const unsettled=async()=>(await db.query('SELECT 1 FROM plot_private.plot_twitch_markets WHERE namespace=$1 AND chain_settled_at IS NULL',[db.namespace])).rowCount;
 while(await unsettled()){await reconcileTwitchMarkets(db.pool,db.namespace,chain).catch(()=>{});await sleep(1000);}

 const tokenAmount=async key=>(await connection.getTokenAccountBalance(token2022Ata(key.publicKey,mint.publicKey),'confirmed')).value.amount;
 for(const key of [streamer,admin])assert.equal(await tokenAmount(key),'18','resolve created the missing fee token account');
 const before=await connection.getBalance(resolver.publicKey,'confirmed'),settledAt=Date.now();
 const markets=async()=>(await db.query('SELECT prediction,payouts_settled_at IS NOT NULL AS paid,payouts_attempts AS attempts FROM plot_private.plot_twitch_markets WHERE namespace=$1 ORDER BY prediction DESC',[db.namespace])).rows;
 const due=()=>db.query('UPDATE plot_private.plot_twitch_markets SET payouts_retry_at=now() WHERE namespace=$1',[db.namespace]);
 const balance=async k=>(await connection.getTokenAccountBalance(token2022Ata(k.publicKey,mint.publicKey),'confirmed')).value.amount;
 await payFinishedMarkets(db.pool,db.namespace,chain);
 // Sent again right away, before the first payouts finalize: nobody may be paid twice.
 await due();await payFinishedMarkets(db.pool,db.namespace,chain).catch(()=>{});
 // Gross 900, 2% + 2% fees of 18 each: net 864 for eight equal winners, plus the 100 refund of the canceled market.
 await finalized(async()=>(await Promise.all(winners.slice(0,7).map(balance))).every(value=>value==='208'));
 console.log(`paid ${winners.length-1} winners and their refunds in ${Date.now()-settledAt} ms, ${before-await connection.getBalance(resolver.publicKey,'confirmed')} lamports`);
 assert.equal(await balance(loser),'100');
 await sleep(20_000);await due();await payFinishedMarkets(db.pool,db.namespace,chain);
 assert.deepEqual((await markets()).map(m=>m.paid),[false,false],'the closed account is still owed');
 // Buying PLOT again recreates the account; the next try pays what was owed.
 await credit(closer,'1',n++);await sleep(20_000);await due();await payFinishedMarkets(db.pool,db.namespace,chain);
 await finalized(async()=>await balance(closer)==='209');
 await sleep(20_000);await due();await payFinishedMarkets(db.pool,db.namespace,chain);
 assert.deepEqual((await markets()).map(m=>m.paid),[true,true]);
 assert.deepEqual(await Promise.all(winners.slice(0,7).map(balance)),Array(7).fill('208'));
 console.log('PASS: winners and refunds are paid once, in batches, without any owner signature');
}finally{
 await db.query('DELETE FROM plot_private.plot_chain_commands WHERE namespace=$1',[db.namespace]).catch(()=>{});await db.query('DELETE FROM plot_private.plot_twitch_events WHERE namespace=$1',[db.namespace]).catch(()=>{});await db.query('DELETE FROM plot_private.plot_twitch_markets WHERE namespace=$1',[db.namespace]).catch(()=>{});await db.close();
 if(validator.exitCode===null){validator.kill('SIGTERM');await new Promise(done=>validator.once('exit',done));}
 rmSync(ledger,{recursive:true,force:true});
}
