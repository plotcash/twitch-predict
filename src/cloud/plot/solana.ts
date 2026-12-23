/** Compatibility layer for Anchor program commit f6bb39d. Verify against generated IDL before deployment. */
import {createHash} from 'node:crypto';
import bs58 from 'bs58';
import {Connection,PublicKey,SendTransactionError,SystemProgram,Transaction,TransactionInstruction,type AccountInfo,type Keypair} from '@solana/web3.js';
import type {CreditReceipt,PlotChain} from './chain.js';
import {twitchMarketHash,twitchOutcomeHash} from './identity.js';
import {ResolveRejectedError,type ChainMarketState,type ReconciledPlotMarketChain} from './twitch.js';
import type {MarketReference,MarketView,MarketViewRead} from '../../markets/provider.js';
import type {PlotAccount} from '../../plot/plot-account-client.js';

export const TOKEN_2022=new PublicKey('TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb');
const ASSOCIATED_TOKEN=new PublicKey('ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL');
const hash=(s:string)=>createHash('sha256').update(s).digest().subarray(0,8);
const meta=(pubkey:PublicKey,isSigner=false,isWritable=false)=>({pubkey,isSigner,isWritable});
const seed=(hex:string)=>{if(!/^[0-9a-f]{64}$/.test(hex))throw new Error('Expected 32-byte lowercase hash');return Buffer.from(hex,'hex');};
const amountBytes=(value:string)=>{if(!/^[1-9][0-9]*$/.test(value)||BigInt(value)>18446744073709551615n)throw new Error('Invalid PLOT amount');const b=Buffer.alloc(8);b.writeBigUInt64LE(BigInt(value));return b;};
export function plotAddresses(program:PublicKey){
 const pda=(seeds:Buffer[])=>PublicKey.findProgramAddressSync(seeds,program)[0];
 const config=pda([Buffer.from('config')]);return {config,mintAuthority:pda([Buffer.from('mint_authority')]),payment:(key:string)=>pda([Buffer.from('payment'),config.toBuffer(),seed(key)]),position:(market:PublicKey,owner:PublicKey)=>pda([Buffer.from('position'),market.toBuffer(),owner.toBuffer()]),market:(identity:string)=>pda([Buffer.from('market'),config.toBuffer(),seed(identity)])};
}
export function token2022Ata(owner:PublicKey,mint:PublicKey){return PublicKey.findProgramAddressSync([owner.toBuffer(),TOKEN_2022.toBuffer(),mint.toBuffer()],ASSOCIATED_TOKEN)[0];}
/** Extracts the custom error code when the PLOT program itself rejected the transaction. */
export function plotProgramErrorCode(error:unknown,program:PublicKey){
 if(!(error instanceof SendTransactionError))return null;
 const logs=Array.isArray(error.logs)?error.logs:[];const prefix=`Program ${program.toBase58()} failed: custom program error: `;
 for(const line of [error.message,...logs])if(typeof line==='string'&&line.includes(prefix)){
  const code=line.slice(line.indexOf(prefix)+prefix.length).split(/[^0-9a-fA-Fx]/)[0];
  if(/^0x[0-9a-fA-F]+$/.test(code))return code;
 }
 return null;
}
/** Associated Token Program idempotent creation; payer covers the Token-2022 ATA rent. */
export function createToken2022AtaInstruction(payer:PublicKey,owner:PublicKey,mint:PublicKey){
 return new TransactionInstruction({programId:ASSOCIATED_TOKEN,keys:[meta(payer,true,true),meta(token2022Ata(owner,mint),false,true),meta(owner),meta(mint),meta(SystemProgram.programId),meta(TOKEN_2022)],data:Buffer.from([1])});
}
export function creditInstruction(args:{program:PublicKey;authority:PublicKey;mint:PublicKey;owner:PublicKey;key:string;amount:string}){
 const {program,authority,mint,owner,key}=args,a=plotAddresses(program);
 return new TransactionInstruction({programId:program,keys:[meta(authority,true,true),meta(a.config),meta(mint,false,true),meta(owner),meta(token2022Ata(owner,mint),false,true),meta(a.mintAuthority),meta(a.payment(key),false,true),meta(TOKEN_2022),meta(SystemProgram.programId)],data:Buffer.concat([hash('global:credit_points'),seed(key),amountBytes(args.amount)])});
}
export function changeMarketInstruction(args:{program:PublicKey;actor:PublicKey;identity:string;operation:'lock_market'|'cancel_market'}){
 const a=plotAddresses(args.program);return new TransactionInstruction({programId:args.program,keys:[meta(args.actor,true),meta(a.config),meta(a.market(args.identity),false,true)],data:hash(`global:${args.operation}`)});
}
export function createMarketInstruction(args:{program:PublicKey;operator:PublicKey;identity:string;options:string[];close:number;timeout:number;streamer:PublicKey}){
 const {program,operator,identity,options,close,timeout,streamer}=args;
 if(options.length<2||options.length>6||new Set(options).size!==options.length||!Number.isSafeInteger(close)||!Number.isSafeInteger(timeout)||close<=0||timeout<=close||streamer.equals(PublicKey.default))throw new Error('Invalid market terms');
 const count=Buffer.alloc(4),times=Buffer.alloc(16);count.writeUInt32LE(options.length);times.writeBigInt64LE(BigInt(close),0);times.writeBigInt64LE(BigInt(timeout),8);
 const a=plotAddresses(program);
 return new TransactionInstruction({programId:program,keys:[meta(operator,true,true),meta(a.config),meta(a.market(identity),false,true),meta(SystemProgram.programId)],data:Buffer.concat([hash('global:create_market'),seed(identity),count,...options.map(seed),times,streamer.toBuffer()])});
}
export function resolveInstruction(args:{program:PublicKey;resolver:PublicKey;identity:string;mint:PublicKey;treasury:PublicKey;streamer:PublicKey;winner:number}){
 if(!Number.isInteger(args.winner)||args.winner<0||args.winner>5)throw new Error('Invalid option');
 const a=plotAddresses(args.program);return new TransactionInstruction({programId:args.program,keys:[meta(args.resolver,true),meta(a.config),meta(a.market(args.identity),false,true),meta(args.mint,false,true),meta(args.treasury),meta(args.streamer),meta(token2022Ata(args.treasury,args.mint),false,true),meta(token2022Ata(args.streamer,args.mint),false,true),meta(a.mintAuthority),meta(TOKEN_2022)],data:Buffer.concat([hash('global:resolve_market'),Buffer.from([args.winner])])});
}
/** Pays a finished position to its owner's PLOT account. It needs no signature from the owner. */
export function settlePositionInstruction(args:{program:PublicKey;identity:string;mint:PublicKey;owner:PublicKey}){
 const {program,identity,mint,owner}=args,a=plotAddresses(program),market=a.market(identity);
 return new TransactionInstruction({programId:program,keys:[meta(owner),meta(a.config),meta(market),meta(a.position(market,owner),false,true),meta(mint,false,true),meta(token2022Ata(owner,mint),false,true),meta(a.mintAuthority),meta(TOKEN_2022)],data:hash('global:settle_position')});
}
/** What fits in one transaction next to the accounts every payout shares. */
export const PAYOUTS_PER_TRANSACTION=6;
function checkedAccount(account:AccountInfo<Buffer>|null,program:PublicKey,name:string,minLength:number){
 if(!account)return null;if(!account.owner.equals(program)||account.data.length<minLength||!account.data.subarray(0,8).equals(hash(`account:${name}`)))throw new Error(`Invalid ${name} account`);return account.data;
}
export type MarketBinding={identity:string; optionHashes:Record<string,string>};
class MarketNotInitializedError extends Error {}
export type PlotPositionAccount={pubkey:PublicKey;account:AccountInfo<Buffer>};
/** No network or key is selected here. The integrator supplies a verified RPC and authority-specific sender. */
export interface PlotSolanaTransport { account(address:PublicKey):Promise<AccountInfo<Buffer>|null>; /** Finalized unless `commitment` says otherwise; only the feed's market views ask for confirmed. */accounts?(addresses:PublicKey[],commitment?:'confirmed'|'finalized'):Promise<(AccountInfo<Buffer>|null)[]>; send(instruction:TransactionInstruction,authority:'payment'|'resolver'):Promise<string>; landed?(signature:string):Promise<boolean>; sendMany?(instructions:TransactionInstruction[],authority:'payment'|'resolver'):Promise<string>; /** Unclaimed position accounts of a market. */unclaimed?(program:PublicKey,market:PublicKey):Promise<AccountInfo<Buffer>[]>;
 /** Every Position of an owner. Claimed and lost positions are never closed, so they are listed too. */
 positions?(program:PublicKey,owner:PublicKey):Promise<PlotPositionAccount[]> }
/** Markets of this namespace and provider by on-chain identity (hex), in display order. */
export type PlotMarketLookup=(identities:string[])=>Promise<{broadcaster:string;prediction:string;binding:MarketBinding}[]>;
type ParsedMarket=ReturnType<SolanaPlotAdapter['parseMarket']>;
export class SolanaPlotAdapter implements PlotChain,ReconciledPlotMarketChain {
 constructor(private transport:PlotSolanaTransport,private config:{program:PublicKey;mint:PublicKey;paymentAuthority:PublicKey;resolver:PublicKey;binding:(broadcaster:string,prediction:string)=>Promise<MarketBinding>;markets?:PlotMarketLookup}){}
 private configVerifiedAt=0;
 /** Read-only views reuse a verified config for a minute; writes and payments always re-check it. */
 private async assertConfigForRead(){if(Date.now()-this.configVerifiedAt<60_000)return;await this.assertConfig();this.configVerifiedAt=Date.now();}
 private async assertConfig(){
  const data=checkedAccount(await this.transport.account(plotAddresses(this.config.program).config),this.config.program,'Config',174);
  if(!data||data[8]!==1||!data.subarray(41,73).equals(this.config.mint.toBuffer())||!data.subarray(73,105).equals(this.config.paymentAuthority.toBuffer())||!data.subarray(105,137).equals(this.config.resolver.toBuffer()))throw new Error('Plot config mismatch');
 }
 async findPaymentReceipt(key:string):Promise<CreditReceipt|null>{
  await this.assertConfig();
  const data=checkedAccount(await this.transport.account(plotAddresses(this.config.program).payment(key)),this.config.program,'PaymentReceipt',113);if(!data)return null;
  if(data[8]!==1||!data.subarray(81,113).equals(seed(key)))throw new Error('Invalid PaymentReceipt');
  const mint=new PublicKey(data.subarray(41,73));if(!mint.equals(this.config.mint))throw new Error('PaymentReceipt mint mismatch');
  const owner=new PublicKey(data.subarray(9,41)),ata=await this.transport.account(token2022Ata(owner,mint));
  if(!ata||!ata.owner.equals(TOKEN_2022)||ata.data.length<165||!ata.data.subarray(0,32).equals(mint.toBuffer())||!ata.data.subarray(32,64).equals(owner.toBuffer())||![1,2].includes(ata.data[108]))throw new Error('Invalid PaymentReceipt destination');
  return {key,wallet:owner.toBase58(),amount:data.readBigUInt64LE(73).toString(),signature:null,finalized:true};
 }
 async submitCredit(input:{key:string;wallet:string;amount:string}){
  await this.assertConfig();if(!this.transport.sendMany)throw new Error('Atomic ATA and credit transport required');
  const owner=new PublicKey(input.wallet);return this.transport.sendMany([createToken2022AtaInstruction(this.config.paymentAuthority,owner,this.config.mint),creditInstruction({program:this.config.program,authority:this.config.paymentAuthority,mint:this.config.mint,owner,...input})],'payment');
 }
 private async market(broadcaster:string,prediction:string,readOnly=false){
  if(readOnly)await this.assertConfigForRead();else await this.assertConfig();
  const binding=await this.config.binding(broadcaster,prediction),a=plotAddresses(this.config.program);
  if(binding.identity!==twitchMarketHash(broadcaster,prediction))throw new Error('Market identity mapping mismatch');
  return this.parseMarket(binding,await this.transport.account(a.market(binding.identity)));
 }
 private parseMarket(binding:MarketBinding,account:AccountInfo<Buffer>|null){
  const a=plotAddresses(this.config.program),data=checkedAccount(account,this.config.program,'Market',449);
  if(!data)throw new MarketNotInitializedError('Market not initialized');
  if(!data.subarray(8,40).equals(a.config.toBuffer())||data[40]!==1||!data.subarray(41,73).equals(seed(binding.identity)))throw new Error('Market account mismatch');
  const count=data[297];if(count<2||count>6)throw new Error('Invalid option count');
  const state=data[446],winner=data[447];if(state>3||state===2&&winner>=count)throw new Error('Invalid market state');
  return {binding,data,count,state,winner};
 }
 /** Without a batching transport (fixtures only), every account is read one by one in finalized, whatever `commitment` asks. */
 private many(addresses:PublicKey[],commitment:'confirmed'|'finalized'='finalized'){return this.transport.accounts?this.transport.accounts(addresses,commitment):Promise.all(addresses.map(address=>this.transport.account(address)));}
 async exists(broadcaster:string,prediction:string){
  // Observation only: a command re-checks the config itself before it is sent.
  await this.assertConfigForRead();const binding=await this.config.binding(broadcaster,prediction);
  if(binding.identity!==twitchMarketHash(broadcaster,prediction))throw new Error('Market identity mapping mismatch');
  const account=await this.transport.account(plotAddresses(this.config.program).market(binding.identity));
  if(!checkedAccount(account,this.config.program,'Market',449))return false;
  // An existing PDA must be fully validated before it can be acted upon.
  this.parseMarket(binding,account);return true;
 }
 async create(input:{broadcaster:string;prediction:string;outcomes:string[];close:number;timeout:number;wallet:string}){
  await this.assertConfig();const binding=await this.config.binding(input.broadcaster,input.prediction);
  if(binding.identity!==twitchMarketHash(input.broadcaster,input.prediction)||input.outcomes.length!==Object.keys(binding.optionHashes).length)throw new Error('Market binding mismatch');
  const options=input.outcomes.map(id=>{const expected=twitchOutcomeHash(input.broadcaster,input.prediction,id);if(binding.optionHashes[id]!==expected)throw new Error('Outcome binding mismatch');return expected;});
  return this.transport.send(createMarketInstruction({program:this.config.program,operator:this.config.resolver,identity:binding.identity,options,close:input.close,timeout:input.timeout,streamer:new PublicKey(input.wallet)}),'resolver');
 }
 async landed(signature:string){if(!this.transport.landed)throw new Error('Signature status unavailable');return this.transport.landed(signature);}
 async read(broadcaster:string,prediction:string):Promise<ChainMarketState>{
  const m=await this.market(broadcaster,prediction,true),phase=(['open','locked','resolved','canceled'] as const)[m.state];
  const hashValue=m.data.subarray(105+m.winner*32,137+m.winner*32).toString('hex');
  const winner=Object.entries(m.binding.optionHashes).find(([,value])=>value===hashValue)?.[0];
  if(phase==='resolved'&&!winner)throw new Error('Winner mapping missing');
  let sides=0;for(let i=0;i<m.count;i++)if(m.data.readBigUInt64LE(314+i*8)>0n)sides++;
  return {phase,pool:m.data.readBigUInt64LE(362),sides,...(phase==='resolved'?{winner}: {})};
 }
 async marketView(broadcaster:string,prediction:string){return this.viewOf(await this.market(broadcaster,prediction,true));}
 /**
  * Every market in one batched account read. A config that does not match invalidates them all; a failed read keeps them unavailable.
  * `commitment` applies to the market accounts only: the config is always checked in finalized.
  */
 async marketViews(refs:MarketReference[],commitment:'confirmed'|'finalized'='finalized'):Promise<MarketViewRead[]>{
  if(!refs.length)return [];
  const all=(status:'invalid'|'unavailable')=>refs.map(()=>({status}));
  try{await this.assertConfigForRead();}catch(error){return all(error instanceof Error&&/^(Plot config mismatch|Invalid Config account)$/.test(error.message)?'invalid':'unavailable');}
  const a=plotAddresses(this.config.program);
  // A binding that rejects is a transient database error: it must not overwrite the last view.
  const bindings=await Promise.all(refs.map(async ref=>{
   try{const binding=await this.config.binding(ref.broadcaster,ref.prediction);return binding.identity===twitchMarketHash(ref.broadcaster,ref.prediction)?binding:'invalid' as const;}
   catch{return 'unavailable' as const;}
  }));
  let accounts:(AccountInfo<Buffer>|null)[];
  try{accounts=await this.many(refs.map(ref=>a.market(twitchMarketHash(ref.broadcaster,ref.prediction))),commitment);}catch{return all('unavailable');}
  return bindings.map((binding,index):MarketViewRead=>{
   if(typeof binding==='string')return {status:binding};
   if(!accounts[index])return {status:'absent'};
   try{return {status:'view',view:this.viewOf(this.parseMarket(binding,accounts[index]))};}catch{return {status:'invalid'};}
  });
 }
 private viewOf(m:ParsedMarket):MarketView{
  const phase=(['open','locked','resolved','canceled'] as const)[m.state],options:{id:string;optionIndex:number;stake:string}[]=[];
  for(let i=0;i<m.count;i++){
   const optionHash=m.data.subarray(105+i*32,137+i*32).toString('hex');
   const matches=Object.entries(m.binding.optionHashes).filter(([,value])=>value===optionHash);
   if(matches.length!==1)throw new Error('Option mapping mismatch');
   options.push({id:matches[0][0],optionIndex:i,stake:m.data.readBigUInt64LE(314+i*8).toString()});
  }
  if(new Set(options.map(o=>o.id)).size!==m.count||Object.keys(m.binding.optionHashes).length!==m.count)throw new Error('Option mapping mismatch');
  const gross=m.data.readBigUInt64LE(362),treasuryBps=BigInt(m.data.readUInt16LE(442)),streamerBps=BigInt(m.data.readUInt16LE(444));
  if(treasuryBps+streamerBps>10000n)throw new Error('Invalid market fees');
  return {chainStatus:phase,options,treasuryBps:Number(treasuryBps),streamerBps:Number(streamerBps),streamerFee:phase==='resolved'?(gross*streamerBps/10000n).toString():phase==='canceled'?'0':null,treasuryFee:phase==='resolved'?(gross*treasuryBps/10000n).toString():phase==='canceled'?'0':null};
 }
 /** The wallet's balance and positions. With `only`, exactly those markets; without it, the markets it holds a position in. */
 async account(wallet:string,only?:MarketReference[]):Promise<PlotAccount>{
  return only?this.listedAccount(wallet,only):this.discoveredAccount(wallet);
 }
 private async listedAccount(wallet:string,markets:MarketReference[]):Promise<PlotAccount>{
  // Read-only: a verified config is reused for a minute, and every account comes from one batched read.
  await this.assertConfigForRead();const owner=new PublicKey(wallet),addresses=plotAddresses(this.config.program);
  const bindings=await Promise.all(markets.map(async item=>{const binding=await this.config.binding(item.broadcaster,item.prediction);if(binding.identity!==twitchMarketHash(item.broadcaster,item.prediction))throw new Error('Market identity mapping mismatch');return binding;}));
  const marketAddresses=bindings.map(binding=>addresses.market(binding.identity));
  const [token,...rest]=await this.many([token2022Ata(owner,this.config.mint),...marketAddresses,...marketAddresses.map(address=>addresses.position(address,owner))]);
  const balance=this.balanceOf(token,owner),positions:PlotAccount['positions']=[];
  for(const [index,item] of markets.entries()){
   let m:ParsedMarket;
   try{m=this.parseMarket(bindings[index],rest[index]);}catch(error){if(error instanceof MarketNotInitializedError)continue;throw error;}
   const data=checkedAccount(rest[markets.length+index],this.config.program,'Position',92);if(!data)continue;
   positions.push(this.positionOf(item,m,marketAddresses[index],owner,data));
  }
  return {wallet:owner.toBase58(),balance,positions,readStatus:'finalized'};
 }
 /** Finds the owner's positions on chain (claimed and lost ones stay open), then reads only their markets. Never falls back to the history. */
 private async discoveredAccount(wallet:string):Promise<PlotAccount>{
  await this.assertConfigForRead();
  const {positions:list}=this.transport,lookup=this.config.markets;
  if(!list||!lookup)throw new Error('Account discovery unavailable');
  const owner=new PublicKey(wallet),addresses=plotAddresses(this.config.program),ata=token2022Ata(owner,this.config.mint);
  // Each position must be the owner's own PDA for its market: a node answering foreign accounts fails the read.
  const found=new Map<string,{market:PublicKey;data:Buffer}>();
  for(const {pubkey,account} of await list(this.config.program,owner)){
   const data=checkedAccount(account,this.config.program,'Position',92);
   if(!data||data[8]!==1||!data.subarray(41,73).equals(owner.toBuffer()))throw new Error('Invalid position');
   const market=new PublicKey(data.subarray(9,41));
   if(!addresses.position(market,owner).equals(pubkey))throw new Error('Invalid position');
   if(!found.has(market.toBase58()))found.set(market.toBase58(),{market,data});
  }
  const held=[...found.values()];
  if(!held.length){const [token]=await this.many([ata]);return {wallet:owner.toBase58(),balance:this.balanceOf(token,owner),positions:[],readStatus:'finalized'};}
  const [token,...infos]=await this.many([ata,...held.map(item=>item.market)]);
  const balance=this.balanceOf(token,owner),byIdentity=new Map<string,{index:number}>();
  for(const [index,info] of infos.entries()){
   const data=checkedAccount(info,this.config.program,'Market',449);if(!data)continue;
   byIdentity.set(data.subarray(41,73).toString('hex'),{index});
  }
  const rows=byIdentity.size?await lookup([...byIdentity.keys()]):[],positions:PlotAccount['positions']=[];
  for(const row of rows){
   const item=byIdentity.get(row.binding.identity);
   if(row.binding.identity!==twitchMarketHash(row.broadcaster,row.prediction)||!item||!addresses.market(row.binding.identity).equals(held[item.index].market))throw new Error('Market identity mapping mismatch');
   let m:ParsedMarket;
   try{m=this.parseMarket(row.binding,infos[item.index]);}catch(error){if(error instanceof MarketNotInitializedError)continue;throw error;}
   positions.push(this.positionOf(row,m,held[item.index].market,owner,held[item.index].data));
  }
  return {wallet:owner.toBase58(),balance,positions,readStatus:'finalized'};
 }
 private balanceOf(token:AccountInfo<Buffer>|null,owner:PublicKey){
  if(!token)return '0';
  if(!token.owner.equals(TOKEN_2022)||token.data.length<165||!token.data.subarray(0,32).equals(this.config.mint.toBuffer())||!token.data.subarray(32,64).equals(owner.toBuffer())||![1,2].includes(token.data[108]))throw new Error('Invalid PLOT token account');
  return token.data.readBigUInt64LE(64).toString();
 }
 /** One position as the app shows it: the same checks and money formula for a listed or a discovered market. */
 private positionOf(item:MarketReference,m:ParsedMarket,market:PublicKey,owner:PublicKey,data:Buffer):PlotAccount['positions'][number]{
  if(data[8]!==1||!data.subarray(9,41).equals(market.toBuffer())||!data.subarray(41,73).equals(owner.toBuffer())||data[73]>=m.count||![0,1].includes(data[90]))throw new Error('Invalid position');
  const optionHash=m.data.subarray(105+data[73]*32,137+data[73]*32).toString('hex'),optionId=Object.entries(m.binding.optionHashes).find(([,value])=>value===optionHash)?.[0];
  if(!optionId)throw new Error('Position option mapping missing');
  const stake=data.readBigUInt64LE(74),phase=(['open','locked','resolved','canceled'] as const)[m.state],payout=this.payout(m,data)?.toString()??null;
  return {marketId:`${item.broadcaster}:${item.prediction}`,optionId,optionIndex:data[73],sequence:data.readBigUInt64LE(82).toString(),stake:stake.toString(),payout,claimed:data[90]===1,chainStatus:phase};
 }
 /** A finished market's payout for one position: the refund if it was canceled, its share if it won, or zero. */
 private payout(m:ParsedMarket,position:Buffer):bigint|null{
  const stake=position.readBigUInt64LE(74);
  if(m.state===3)return stake;
  if(m.state!==2)return null;
  const total=m.data.readBigUInt64LE(314+m.winner*8),net=m.data.readBigUInt64LE(370);
  if(total===0n)throw new Error('Invalid winning total');
  return position[73]===m.winner?stake*net/total:0n;
 }
 /**
  * Sends every payout still owed in a finished market and returns how many were owed. The program marks each position
  * as claimed, so sending one twice cannot pay twice; zero here, read from finalized state, means everyone was paid.
  */
 async payOut(broadcaster:string,prediction:string,options:{single:boolean;canRun:()=>Promise<boolean>}):Promise<number>{
  const {unclaimed,sendMany}=this.transport;if(!unclaimed||!sendMany)throw new Error('Payout transport required');
  let m:ParsedMarket;
  // A market that never reached the chain has no positions.
  try{m=await this.market(broadcaster,prediction);}catch(error){if(error instanceof MarketNotInitializedError)return 0;throw error;}
  if(m.state!==2&&m.state!==3)throw new Error('Market not finished');
  const market=plotAddresses(this.config.program).market(m.binding.identity),owners:PublicKey[]=[];
  for(const account of await unclaimed(this.config.program,market)){
   const data=checkedAccount(account,this.config.program,'Position',92);
   if(!data||data[8]!==1||!data.subarray(9,41).equals(market.toBuffer())||data[73]>=m.count||data[90]!==0)throw new Error('Invalid position');
   if(this.payout(m,data)!==0n)owners.push(new PublicKey(data.subarray(41,73)));
  }
  // Creating a closed token account for its owner would hand them its rent, again and again. It is paid once it exists.
  const tokens=owners.length?await this.many(owners.map(owner=>token2022Ata(owner,this.config.mint))):[],ready=owners.filter((_,index)=>tokens[index]);
  const size=options.single?1:PAYOUTS_PER_TRANSACTION;let failure:unknown;
  for(let i=0;i<ready.length;i+=size){
   if(!await options.canRun())break;
   try{await sendMany(ready.slice(i,i+size).map(owner=>settlePositionInstruction({program:this.config.program,identity:m.binding.identity,mint:this.config.mint,owner})),'resolver');}
   catch(error){failure??=error;}
  }
  if(failure)throw failure;
  return owners.length;
 }
 async lock(broadcaster:string,prediction:string){const m=await this.market(broadcaster,prediction);return this.transport.send(changeMarketInstruction({program:this.config.program,actor:this.config.resolver,identity:m.binding.identity,operation:'lock_market'}),'resolver');}
 async cancel(broadcaster:string,prediction:string){const m=await this.market(broadcaster,prediction);return this.transport.send(changeMarketInstruction({program:this.config.program,actor:this.config.resolver,identity:m.binding.identity,operation:'cancel_market'}),'resolver');}
 async resolve(broadcaster:string,prediction:string,winner:string){
  const m=await this.market(broadcaster,prediction),expected=seed(m.binding.optionHashes[winner]??'');let option=-1;
  for(let i=0;i<m.count;i++)if(m.data.subarray(105+i*32,137+i*32).equals(expected)){option=i;break;}
  if(option<0)throw new Error('Winner mapping mismatch');
  const {sendMany}=this.transport;if(!sendMany)throw new Error('Atomic ATA and resolve transport required');
  const treasury=new PublicKey(m.data.subarray(378,410)),streamer=new PublicKey(m.data.subarray(410,442)),mint=this.config.mint;
  // The program pays the fees into existing token accounts: create both idempotently in the same transaction.
  try{
   return await sendMany([
    createToken2022AtaInstruction(this.config.resolver,treasury,mint),
    createToken2022AtaInstruction(this.config.resolver,streamer,mint),
    resolveInstruction({program:this.config.program,resolver:this.config.resolver,identity:m.binding.identity,mint,treasury,streamer,winner:option}),
   ],'resolver');
  }catch(error){
   const code=plotProgramErrorCode(error,this.config.program);
   if(code)throw new ResolveRejectedError(`resolve_market rejected by the program (${code})`,code);
   throw error;
  }
 }
}
/** Explicit opt-in. Local RPC must be loopback; devnet requires its genesis hash. */
export async function verifiedTestConnection(url:string,network:'localnet'|'devnet',expectedLocalGenesis?:string){
 if(network!=='localnet'&&network!=='devnet')throw new Error('Explicit test network required');
 if(network==='localnet'&&!expectedLocalGenesis)throw new Error('Local genesis required');
 const parsed=new URL(url);if(!['http:','https:'].includes(parsed.protocol)||parsed.username||parsed.password)throw new Error('Invalid RPC URL');
 if(network==='localnet'&&!['localhost','127.0.0.1','[::1]'].includes(parsed.hostname))throw new Error('Localnet RPC must be loopback');
 const connection=new Connection(url,'finalized'),genesis=await connection.getGenesisHash();
 if(network==='devnet'&&genesis!=='EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG')throw new Error('RPC is not devnet');
 if(network==='localnet'&&(genesis!==expectedLocalGenesis||['5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp','EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG','4uhcVJyU9pJkvQyS88uRDiswHXSCkY3zQawwpjk2NsNY'].includes(genesis)))throw new Error('RPC is not localnet');
 return connection;
}

/** Connect this only to a connection returned by verifiedTestConnection. */
export function finalizedRpcTransport(connection:Connection,send:PlotSolanaTransport['send']):PlotSolanaTransport{
 return {
  account:address=>connection.getAccountInfo(address,'finalized'),
  // getMultipleAccounts accepts up to 100 keys per call.
  accounts:async(addresses,commitment)=>{const out:(AccountInfo<Buffer>|null)[]=[];for(let i=0;i<addresses.length;i+=100)out.push(...await connection.getMultipleAccountsInfo(addresses.slice(i,i+100),commitment??'finalized'));return out;},
  send,
  // Anchor layout: discriminator at 0, market at 9, claimed at 90.
  // Anchor layout: owner at 41. Claimed and lost positions stay open, so this lists every position of the owner.
  positions:async(program,owner)=>(await connection.getProgramAccounts(program,{commitment:'finalized',filters:[{dataSize:92},{memcmp:{offset:0,bytes:bs58.encode(hash('account:Position'))}},{memcmp:{offset:41,bytes:owner.toBase58()}}]})).map(({pubkey,account})=>({pubkey,account})),
  unclaimed:async(program,market)=>(await connection.getProgramAccounts(program,{commitment:'finalized',filters:[{dataSize:92},{memcmp:{offset:0,bytes:bs58.encode(hash('account:Position'))}},{memcmp:{offset:9,bytes:market.toBase58()}},{memcmp:{offset:90,bytes:bs58.encode(Buffer.from([0]))}}]})).map(({account})=>account),
  // Landed means executed successfully; a missing or failed signature leaves the operation still to do.
  landed:async signature=>{const status=(await connection.getSignatureStatuses([signature],{searchTransactionHistory:true})).value[0];return !!status&&!status.err;},
 };
}

/** Opens only an explicitly selected and genesis-verified test cluster; callers supply test-only keys. */
export async function testRpcTransport(args:{url:string;network:'localnet'|'devnet';expectedLocalGenesis?:string;payment:Keypair;resolver:Keypair}):Promise<PlotSolanaTransport>{
 const connection=await verifiedTestConnection(args.url,args.network,args.expectedLocalGenesis);
 const sendMany:NonNullable<PlotSolanaTransport['sendMany']>=async(instructions,authority)=>{
  const signer=args[authority],{blockhash}=await connection.getLatestBlockhash('finalized');
  const transaction=new Transaction({feePayer:signer.publicKey,recentBlockhash:blockhash}).add(...instructions);transaction.sign(signer);
  return connection.sendRawTransaction(transaction.serialize(),{skipPreflight:false,maxRetries:0});
 };
 return {...finalizedRpcTransport(connection,(instruction,authority)=>sendMany([instruction],authority)),sendMany};
}
