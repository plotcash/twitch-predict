/** Compatibility layer for Anchor program commit f6bb39d. Verify against generated IDL before deployment. */
import {createHash} from 'node:crypto';
import {Connection,PublicKey,SystemProgram,Transaction,TransactionInstruction,type AccountInfo,type Keypair} from '@solana/web3.js';
import type {CreditReceipt,PlotChain} from './chain.js';
import {twitchMarketHash,twitchOutcomeHash} from './identity.js';
import type {ChainMarketState,ReconciledPlotMarketChain} from './twitch.js';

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
function checkedAccount(account:AccountInfo<Buffer>|null,program:PublicKey,name:string,minLength:number){
 if(!account)return null;if(!account.owner.equals(program)||account.data.length<minLength||!account.data.subarray(0,8).equals(hash(`account:${name}`)))throw new Error(`Invalid ${name} account`);return account.data;
}
export type MarketBinding={identity:string; optionHashes:Record<string,string>};
class MarketNotInitializedError extends Error {}
/** No network or key is selected here. The integrator supplies a verified RPC and authority-specific sender. */
export interface PlotSolanaTransport { account(address:PublicKey):Promise<AccountInfo<Buffer>|null>; accounts?(addresses:PublicKey[]):Promise<(AccountInfo<Buffer>|null)[]>; send(instruction:TransactionInstruction,authority:'payment'|'resolver'):Promise<string>; landed?(signature:string):Promise<boolean>; sendMany?(instructions:TransactionInstruction[],authority:'payment'|'resolver'):Promise<string> }
export class SolanaPlotAdapter implements PlotChain,ReconciledPlotMarketChain {
 constructor(private transport:PlotSolanaTransport,private config:{program:PublicKey;mint:PublicKey;paymentAuthority:PublicKey;resolver:PublicKey;binding:(broadcaster:string,prediction:string)=>Promise<MarketBinding>}){}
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
 private many(addresses:PublicKey[]){return this.transport.accounts?this.transport.accounts(addresses):Promise.all(addresses.map(address=>this.transport.account(address)));}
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
 async marketView(broadcaster:string,prediction:string){
  const m=await this.market(broadcaster,prediction,true),phase=(['open','locked','resolved','canceled'] as const)[m.state],options:{id:string;optionIndex:number;stake:string}[]=[];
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
 async account(wallet:string,markets:{broadcaster:string;prediction:string}[]){
  // Read-only: a verified config is reused for a minute, and every account comes from one batched read.
  await this.assertConfigForRead();const owner=new PublicKey(wallet),addresses=plotAddresses(this.config.program);
  const bindings=await Promise.all(markets.map(async item=>{const binding=await this.config.binding(item.broadcaster,item.prediction);if(binding.identity!==twitchMarketHash(item.broadcaster,item.prediction))throw new Error('Market identity mapping mismatch');return binding;}));
  const marketAddresses=bindings.map(binding=>addresses.market(binding.identity));
  const [token,...rest]=await this.many([token2022Ata(owner,this.config.mint),...marketAddresses,...marketAddresses.map(address=>addresses.position(address,owner))]);
  let balance='0';
  if(token){if(!token.owner.equals(TOKEN_2022)||token.data.length<165||!token.data.subarray(0,32).equals(this.config.mint.toBuffer())||!token.data.subarray(32,64).equals(owner.toBuffer())||![1,2].includes(token.data[108]))throw new Error('Invalid PLOT token account');balance=token.data.readBigUInt64LE(64).toString();}
  const positions:{marketId:string;optionId:string;optionIndex:number;sequence:string;stake:string;payout:string|null;claimed:boolean;chainStatus:ChainMarketState['phase']}[]=[];
  for(const [index,item] of markets.entries()){
   let m:ReturnType<SolanaPlotAdapter['parseMarket']>;
   try{m=this.parseMarket(bindings[index],rest[index]);}catch(error){if(error instanceof MarketNotInitializedError)continue;throw error;}
   const marketAddress=marketAddresses[index];
   const data=checkedAccount(rest[markets.length+index],this.config.program,'Position',92);if(!data)continue;
   if(data[8]!==1||!data.subarray(9,41).equals(marketAddress.toBuffer())||!data.subarray(41,73).equals(owner.toBuffer())||data[73]>=m.count||![0,1].includes(data[90]))throw new Error('Invalid position');
   const optionHash=m.data.subarray(105+data[73]*32,137+data[73]*32).toString('hex'),optionId=Object.entries(m.binding.optionHashes).find(([,value])=>value===optionHash)?.[0];
   if(!optionId)throw new Error('Position option mapping missing');
   const stake=data.readBigUInt64LE(74),phase=(['open','locked','resolved','canceled'] as const)[m.state];let payout:string|null=null;
   if(phase==='canceled')payout=stake.toString();
   if(phase==='resolved'){
    const total=m.data.readBigUInt64LE(314+m.winner*8),net=m.data.readBigUInt64LE(370);
    if(total===0n)throw new Error('Invalid winning total');payout=(data[73]===m.winner?stake*net/total:0n).toString();
   }
   positions.push({marketId:`${item.broadcaster}:${item.prediction}`,optionId,optionIndex:data[73],sequence:data.readBigUInt64LE(82).toString(),stake:stake.toString(),payout,claimed:data[90]===1,chainStatus:phase});
  }
  return {wallet:owner.toBase58(),balance,positions,readStatus:'finalized' as const};
 }
 async lock(broadcaster:string,prediction:string){const m=await this.market(broadcaster,prediction);return this.transport.send(changeMarketInstruction({program:this.config.program,actor:this.config.resolver,identity:m.binding.identity,operation:'lock_market'}),'resolver');}
 async cancel(broadcaster:string,prediction:string){const m=await this.market(broadcaster,prediction);return this.transport.send(changeMarketInstruction({program:this.config.program,actor:this.config.resolver,identity:m.binding.identity,operation:'cancel_market'}),'resolver');}
 async resolve(broadcaster:string,prediction:string,winner:string){
  const m=await this.market(broadcaster,prediction),expected=seed(m.binding.optionHashes[winner]??'');let option=-1;
  for(let i=0;i<m.count;i++)if(m.data.subarray(105+i*32,137+i*32).equals(expected)){option=i;break;}
  if(option<0)throw new Error('Winner mapping mismatch');
  return this.transport.send(resolveInstruction({program:this.config.program,resolver:this.config.resolver,identity:m.binding.identity,mint:this.config.mint,treasury:new PublicKey(m.data.subarray(378,410)),streamer:new PublicKey(m.data.subarray(410,442)),winner:option}),'resolver');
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
  accounts:async addresses=>{const out:(AccountInfo<Buffer>|null)[]=[];for(let i=0;i<addresses.length;i+=100)out.push(...await connection.getMultipleAccountsInfo(addresses.slice(i,i+100),'finalized'));return out;},
  send,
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
