// Manual end-to-end receipt for the preview: one market created by hand resolves and pays on devnet.
// Runs on the preview VPS through receipt.sh, inside the build image, next to the running API and worker.
// Two throwaway viewers buy PLOT with devnet SOL through the API, bet on opposite sides and the market resolves to
// option 0; the preview's own worker then settles it on chain and pays the winner. Prints public data only.
import {createPrivateKey,randomUUID,sign} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {Connection,Keypair,LAMPORTS_PER_SOL,PublicKey,SystemProgram,Transaction,sendAndConfirmTransaction} from '@solana/web3.js';
import {Database} from '../../src/cloud/database.js';
import {registerOperatorMarket} from '../../src/cloud/create-market.js';
import {TwitchProjection} from '../../src/cloud/plot/twitch.js';
import {twitchMarketHash} from '../../src/cloud/plot/identity.js';
import {TOKEN_2022,createToken2022AtaInstruction} from '../../src/cloud/plot/solana.js';
import {ATA_PROGRAM} from '../../src/markets/byte/program.js';

const DEVNET_GENESIS='EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG';
const ATA=new PublicKey(ATA_PROGRAM);
const api=process.env.PREVIEW_API??'http://plot-api:3000',env=process.env;
const need=(name:string)=>{const value=env[name];if(!value)throw new Error(`Missing ${name}`);return value;};
const connection=new Connection(need('PLOT_TEST_RPC_URL'),'confirmed');
const program=new PublicKey(need('PLOT_PROGRAM_ID')),mint=new PublicKey(need('PLOT_MINT'));
const funder=Keypair.fromSecretKey(Uint8Array.from(JSON.parse(readFileSync(need('PLOT_PREVIEW_FUNDER'),'utf8')) as number[]));
const database=new Database(need('DATABASE_URL'),need('PLOT_NAMESPACE'));
const explorer=(kind:'tx'|'address',id:string)=>`https://explorer.solana.com/${kind}/${id}?cluster=devnet`;
const receipt:{program:string;mint:string;market?:Record<string,string>;wallets:Record<string,string>;steps:{stage:string;tx:string}[];balances?:Record<string,string>;result?:string}={program:explorer('address',program.toBase58()),mint:explorer('address',mint.toBase58()),wallets:{},steps:[]};
const step=(stage:string,signature:string)=>{receipt.steps.push({stage,tx:explorer('tx',signature)});console.error(`${stage}: ${signature}`);};
const sleep=(ms:number)=>new Promise(r=>setTimeout(r,ms));
async function until<T>(what:string,read:()=>Promise<T|undefined|null|false>,seconds=600){
 for(const end=Date.now()+seconds*1000;Date.now()<end;await sleep(3000)){const value=await read().catch(()=>undefined);if(value)return value;}
 throw new Error(`Timed out waiting for ${what}`);
}
const ata=(owner:PublicKey)=>PublicKey.findProgramAddressSync([owner.toBuffer(),TOKEN_2022.toBuffer(),mint.toBuffer()],ATA)[0];
const plot=async(owner:PublicKey)=>{try{return BigInt((await connection.getTokenAccountBalance(ata(owner),'finalized')).value.amount);}catch{return 0n;}};
async function call(path:string,token?:string,body?:unknown,headers:Record<string,string>={}){
 const res=await fetch(`${api}${path}`,{method:body===undefined?'GET':'POST',headers:{'content-type':'application/json',...(token?{authorization:`Bearer ${token}`}:{}),...headers},body:body===undefined?undefined:JSON.stringify(body)});
 const text=await res.text();if(!res.ok)throw new Error(`${path}: HTTP ${res.status} ${text.slice(0,200)}`);return text?JSON.parse(text):{};
}
async function login(wallet:Keypair){
 const challenge=await call('/api/auth/challenge',undefined,{address:wallet.publicKey.toBase58()});
 const key=createPrivateKey({key:Buffer.concat([Buffer.from('302e020100300506032b657004220420','hex'),Buffer.from(wallet.secretKey).subarray(0,32)]),format:'der',type:'pkcs8'});
 return (await call('/api/auth/verify',undefined,{challengeId:challenge.challengeId,signature:sign(null,Buffer.from(challenge.message),key).toString('base64')})).token as string;
}
async function buy(name:string,wallet:Keypair,token:string,pack:string){
 const order=`receipt-${name}-${randomUUID()}`;
 await call('/api/plot/v1/orders',token,{idempotencyKey:order,package:pack});
 const prepared=await call(`/api/plot/v1/orders/${order}/prepare`,token,{});
 const tx=Transaction.from(Buffer.from(prepared.transaction,'base64'));tx.partialSign(wallet);
 const signature=await connection.sendRawTransaction(tx.serialize());step(`${name}-pays-sol`,signature);
 await connection.confirmTransaction({signature,blockhash:tx.recentBlockhash!,lastValidBlockHeight:prepared.lastValidBlockHeight},'finalized');
 await until(`${name}'s payment to be accepted`,()=>call(`/api/plot/v1/orders/${order}/payment`,token,{signature}),180);
 await until(`${name}'s PLOT credit`,async()=>{await call(`/api/plot/v1/orders/${order}/reconcile`,token,{});return await plot(wallet.publicKey)>0n;});
}
async function bet(name:string,wallet:Keypair,token:string,identity:string,option:number,amount:string){
 const key=`receipt-bet-${name}-${randomUUID()}`,headers={'Idempotency-Key':key};
 const prepared=await call('/api/plot/v1/intents',token,{wallet:wallet.publicKey.toBase58(),operation:'place_prediction',parameters:{marketIdentity:identity,option,amount,sequence:'0'}},headers);
 const tx=Transaction.from(Buffer.from(prepared.transaction,'base64'));tx.partialSign(wallet);
 const sent=await call(`/api/plot/v1/intents/${prepared.id}/submit`,token,{transaction:tx.serialize({requireAllSignatures:false}).toString('base64')},headers);
 if(sent.signature)step(`${name}-bets-${amount}-on-option-${option}`,sent.signature);
}

try{
 if(await connection.getGenesisHash()!==DEVNET_GENESIS)throw new Error('Not devnet');
 const health=await call('/api/health');if(!health.ok)throw new Error('Preview API unhealthy');
 const alice=Keypair.generate(),bob=Keypair.generate(),streamer=Keypair.generate();
 Object.assign(receipt.wallets,{alice:alice.publicKey.toBase58(),bob:bob.publicKey.toBase58(),streamer:streamer.publicKey.toBase58()});
 const packages=(await call('/api/plot/v1/packages')).packages as {id:string;plot:string;lamports:number|null}[];
 const pack=packages.find(p=>p.plot==='1000'&&p.lamports);if(!pack)throw new Error('No SOL package for 1000 PLOT');
 // resolve_market pays the streamer's fee into its existing token account, so the operator creates it up front.
 const fund=new Transaction().add(...[alice,bob].map(k=>SystemProgram.transfer({fromPubkey:funder.publicKey,toPubkey:k.publicKey,lamports:Number(pack.lamports)+0.01*LAMPORTS_PER_SOL})),createToken2022AtaInstruction(funder.publicKey,streamer.publicKey,mint));
 step('fund-test-wallets-and-streamer-token-account',await sendAndConfirmTransaction(connection,fund,[funder],{commitment:'finalized'}));
 const tokens={alice:await login(alice),bob:await login(bob)};
 await buy('alice',alice,tokens.alice,pack.id);await buy('bob',bob,tokens.bob,pack.id);

 // The market an operator would declare by hand, on a placeholder channel: the preview has no Twitch app yet.
 const twitch={id:'990000001',login:'plot_preview',displayName:'Plot preview'};
 const prediction=await registerOperatorMarket(database,twitch,streamer.publicKey.toBase58(),{title:'Preview receipt: does option A win?',options:['A','B'],durationSeconds:150,intentId:randomUUID()},Date.now(),'solana-devnet');
 const identity=twitchMarketHash(twitch.id,prediction);
 const config=PublicKey.findProgramAddressSync([Buffer.from('config')],program)[0];
 const account=PublicKey.findProgramAddressSync([Buffer.from('market'),config.toBuffer(),Buffer.from(identity,'hex')],program)[0];
 receipt.market={broadcaster:twitch.id,prediction,account:explorer('address',account.toBase58())};
 await until('the worker to open the market on chain',()=>connection.getAccountInfo(account,'finalized'),300);
 await bet('alice',alice,tokens.alice,identity,0,'600');await bet('bob',bob,tokens.bob,identity,1,'400');
 await until('both bets on chain',async()=>await plot(alice.publicKey)===400n&&await plot(bob.publicKey)===600n,300);

 // The treasury collects from every market, so its fee is measured as a delta over this run.
 const treasury=new PublicKey(need('PLOT_SOL_RECIPIENT')),treasuryBefore=await plot(treasury);
 const projection=new TwitchProjection(database.pool,database.namespace);
 await projection.ingest({id:`receipt:${prediction}:lock`,broadcaster:twitch.id,prediction,kind:'lock',source:'streamer'});
 await until('the scheduled close',async()=>{const {rows}=await database.pool.query('SELECT closes_at<now() AS closed FROM plot_private.plot_twitch_markets WHERE namespace=$1 AND broadcaster=$2 AND prediction=$3',[database.namespace,twitch.id,prediction]);return rows[0]?.closed;},300);
 await projection.ingest({id:`receipt:${prediction}:resolve`,broadcaster:twitch.id,prediction,kind:'resolve',winner:'0',source:'streamer'});
 await until('the worker to settle and pay the winner',async()=>await plot(alice.publicKey)===400n+960n,900);
 const balances={alice:await plot(alice.publicKey),bob:await plot(bob.publicKey),streamerFee:await plot(streamer.publicKey),treasuryFee:await plot(treasury)-treasuryBefore};
 receipt.balances={alice:`${balances.alice} PLOT (kept 400, bet 600 of a 1000 pool and was paid 960: stake back plus 360 net)`,bob:`${balances.bob} PLOT (kept 600, lost the 400 bet)`,streamerFee:`${balances.streamerFee} PLOT`,treasuryFee:`${balances.treasuryFee} PLOT this run`};
 const expected={alice:1360n,bob:600n,streamerFee:20n,treasuryFee:20n};
 for(const [name,amount] of Object.entries(expected))if(balances[name as keyof typeof balances]!==amount)throw new Error(`${name} has ${balances[name as keyof typeof balances]} PLOT, expected ${amount}`);

 for(const tx of (await connection.getSignaturesForAddress(account,{limit:20},'finalized')).reverse())receipt.steps.push({stage:`market-account${tx.err?' (failed)':''}`,tx:explorer('tx',tx.signature)});
 receipt.result='PASS';
}catch(error){receipt.result=`INCOMPLETE: ${error instanceof Error?error.message:'unknown error'}`;process.exitCode=1;}
finally{await database.close().catch(()=>{});console.log(JSON.stringify(receipt,null,2));}
