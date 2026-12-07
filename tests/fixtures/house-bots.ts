// Fake Plot API for the house bots (#155): auth with real ed25519 checks, the public feed and the Byte managed intents.
import {createHash,randomBytes,randomUUID} from 'node:crypto';
import bs58 from 'bs58';
import nacl from 'tweetnacl';
import {Keypair,PublicKey,Transaction,type TransactionInstruction} from '@solana/web3.js';
import {BYTE_PROGRAM,BYTE_TOKEN_PROGRAM,BYTE_USDC_MINT,DEVNET_GENESIS,buildPlaceBetToken} from '../../src/markets/byte/program.js';
import type {BotRpc} from '../../src/house-bots/bet.js';
import type {ManagedInstruction} from '../../src/plot/managed-wallet.js';

export type FakeRoute='challenge'|'verify'|'config'|'markets'|'prepare'|'reconcile'|'broadcast'|'submit';
/** A programmed answer for a route; 'down' throws like an unreachable host. */
export type FakeReply={status:number;body?:unknown;text?:string}|'down';
export type FakeCall={route:FakeRoute|'unknown';method:string;path:string;authorization:string|null;idempotencyKey:string|null;body:unknown;timeout:boolean};
export type FakeIntent={id:string;wallet:string;key:string;hash:string;instruction:ManagedInstruction;expiresAt:string;status:string;signature:string|null};

const MANAGED='/api/plot/v1/providers/byte-usdc-devnet/managed-intents';
const json=(status:number,body:unknown)=>new Response(JSON.stringify(body),{status,headers:{'content-type':'application/json'}});
export const managedInstruction=(ix:TransactionInstruction):ManagedInstruction=>({programId:ix.programId.toBase58(),
  accounts:ix.keys.map(key=>({pubkey:key.pubkey.toBase58(),isSigner:key.isSigner,isWritable:key.isWritable})),data:Buffer.from(ix.data).toString('base64')});

/** An eligible LoL Byte market as GET /api/plot/v1/markets returns it. */
export function feedMarket(overrides:Record<string,unknown>={}):Record<string,unknown>{
  const prediction=typeof overrides.predictionId==='string'?overrides.predictionId:randomUUID();
  return {id:`b1:${prediction}`,broadcasterId:'b1',broadcasterLogin:'b1',broadcasterName:'B1',predictionId:prediction,operatorManaged:true,providerId:'byte-usdc-devnet',
    asset:{id:BYTE_USDC_MINT,symbol:'USDC',decimals:6},marketIdentity:createHash('sha256').update(prediction).digest('hex'),title:`Market ${prediction}`,gameId:'21779',gameName:'League of Legends',
    options:[{id:'0',label:'Yes',stake:'0',optionIndex:0},{id:'1',label:'No',stake:'0',optionIndex:1}],twitchStatus:'open',winnerId:null,match:null,chainStatus:'open',
    streamerBps:200,treasuryBps:200,streamerFee:null,treasuryFee:null,venue:{by:'Byte',account:Keypair.generate().publicKey.toBase58(),minBet:'100000',maxBet:'50000000',maxPool:'1000000000'},
    incentives:null,closesAt:new Date(Date.now()+300_000).toISOString(),timeoutAt:new Date(Date.now()+3_600_000).toISOString(),...overrides};
}

/** `authOrigin`: the URI of the login message, like the server's AUTH_ORIGIN; by default the origin the request went to. */
export function fakePlotApi(options:{network?:string;markets?:unknown[];now?:()=>number;authOrigin?:string}={}){
  const now=options.now??Date.now;
  const state={
    down:false,network:options.network??'devnet',markets:options.markets??[] as unknown[],
    replies:{} as Partial<Record<FakeRoute,FakeReply[]>>,
    /** token → wallet. */
    sessions:new Map<string,string>(),
    challenges:new Map<string,{wallet:string;message:string}>(),
    /** Every secret the API handed out or received, so tests can prove none is logged. */
    tokens:[] as string[],messages:[] as string[],challengeIds:[] as string[],loginSignatures:[] as string[],transactions:[] as string[],
    intents:[] as FakeIntent[],
    marketAccount:Keypair.generate().publicKey.toBase58(),
    /** Status the default submit records. */
    submitStatus:'submitted' as 'submitted'|'confirmed'|'failed',
    /** Forces 401 on the next authenticated call. */
    invalidate(){state.sessions.clear();},
    reply(route:FakeRoute,...replies:FakeReply[]){(state.replies[route]??=[]).push(...replies);},
  };
  const calls:FakeCall[]=[];
  const routeOf=(method:string,path:string):[FakeRoute|'unknown',string?]=>{
    if(method==='POST'&&path==='/api/auth/challenge')return ['challenge'];
    if(method==='POST'&&path==='/api/auth/verify')return ['verify'];
    if(method==='GET'&&path==='/api/plot/v1/config')return ['config'];
    if(method==='GET'&&path==='/api/plot/v1/markets')return ['markets'];
    if(method==='POST'&&path===MANAGED)return ['prepare'];
    const match=method==='POST'?new RegExp(`^${MANAGED}/([^/]+)/(reconcile|broadcast|submit)$`).exec(path):null;
    return match?[match[2] as FakeRoute,decodeURIComponent(match[1])]:['unknown'];
  };
  const fetch=(async(input:string|URL|Request,init:RequestInit={})=>{
    const url=new URL(input instanceof Request?input.url:String(input)),method=(init.method??'GET').toUpperCase();
    const headers=new Headers(init.headers),body=typeof init.body==='string'?JSON.parse(init.body):undefined;
    const [route,id]=routeOf(method,url.pathname);
    calls.push({route,method,path:url.pathname,authorization:headers.get('authorization'),idempotencyKey:headers.get('idempotency-key'),body,timeout:init.signal instanceof AbortSignal});
    if(state.down)throw new TypeError('fetch failed');
    const programmed=route==='unknown'?undefined:state.replies[route]?.shift();
    if(programmed==='down')throw new TypeError('fetch failed');
    if(programmed)return programmed.text!==undefined?new Response(programmed.text,{status:programmed.status}):json(programmed.status,programmed.body??{});
    if(route==='challenge'){
      const challengeId=randomBytes(32).toString('hex'),wallet=String(body.address),origin=new URL(options.authOrigin??url.origin);
      const message=`${origin.host} wants you to sign in with your Solana account:\n${wallet}\n\nIniciar sesion en Prediction Mirror.\n\nURI: ${origin.origin}\nVersion: 1\nNonce: ${randomBytes(12).toString('hex')}\nIssued At: ${new Date(now()).toISOString()}\nExpiration Time: ${new Date(now()+300_000).toISOString()}`;
      state.challenges.set(challengeId,{wallet,message});state.messages.push(message);state.challengeIds.push(challengeId);
      return json(200,{challengeId,message,expiresAt:new Date(now()+300_000).toISOString()});
    }
    if(route==='verify'){
      const challenge=state.challenges.get(body.challengeId);
      if(!challenge)return json(400,{error:'La firma venció. Volvé a conectar Phantom.'});
      state.challenges.delete(body.challengeId);state.loginSignatures.push(body.signature);
      const valid=nacl.sign.detached.verify(Buffer.from(challenge.message,'utf8'),Buffer.from(body.signature,'base64'),new PublicKey(challenge.wallet).toBytes());
      if(!valid)return json(400,{error:'La firma de Phantom no es válida'});
      const token=randomBytes(32).toString('hex');
      state.sessions.set(token,challenge.wallet);state.tokens.push(token);
      return json(200,{token,account:{id:randomUUID(),name:null,wallet:challenge.wallet},created:false});
    }
    if(route==='config')return json(200,{id:'solana-devnet',network:state.network,asset:{id:'plot',symbol:'PLOT',decimals:0},execution:'solana',current:{id:'byte-usdc-devnet'}});
    if(route==='markets')return json(200,{markets:state.markets});
    if(route==='unknown')return json(404,{error:'Not found'});
    const wallet=state.sessions.get((headers.get('authorization')??'').replace(/^Bearer /,''));
    if(!wallet)return json(401,{error:'Invalid session. Sign in again.'});
    if(route==='prepare'){
      const key=headers.get('idempotency-key');
      if(!key)return json(400,{error:'Invalid data'});
      if(body.wallet!==wallet)return json(403,{error:'Wallet mismatch'});
      const hash=createHash('sha256').update(JSON.stringify(body)).digest('hex');
      const existing=state.intents.find(intent=>intent.wallet===wallet&&intent.key===key);
      if(existing&&existing.hash!==hash)return json(409,{error:'Operation pending verification or unavailable'});
      // Like the server: the bet goes to the on-chain account of the feed market, or `marketAccount` for a market not in the feed.
      const listed=state.markets.find((entry):entry is {venue:{account:string}}=>(entry as {marketIdentity?:unknown})?.marketIdentity===body.parameters.marketIdentity
        &&typeof (entry as {venue?:{account?:unknown}}).venue?.account==='string');
      const intent=existing??{id:randomUUID(),wallet,key,hash,status:'prepared',signature:null,expiresAt:new Date(now()+300_000).toISOString(),
        instruction:managedInstruction(buildPlaceBetToken({market:listed?.venue.account??state.marketAccount,bettor:wallet,option:body.parameters.option,amount:BigInt(body.parameters.amount),nonce:0n,minWeight:0n}))};
      if(!existing)state.intents.push(intent);
      return json(200,{id:intent.id,instruction:intent.instruction,expiresAt:intent.expiresAt,status:intent.status});
    }
    const intent=state.intents.find(entry=>entry.id===id&&entry.wallet===wallet);
    if(!intent)return json(404,{error:'Intent not found'});
    if(route==='reconcile')return json(200,{id:intent.id,status:intent.status,signature:intent.signature,expiresAt:intent.expiresAt});
    if(route==='broadcast'){
      if(intent.status!=='prepared'||Date.parse(intent.expiresAt)<=now())return json(409,{error:'This bet expired. Nothing was charged.'});
      state.transactions.push(body.transaction);
      const tx=Transaction.from(Buffer.from(body.transaction,'base64'));
      if(!tx.verifySignatures()||tx.feePayer?.toBase58()!==wallet)return json(422,{error:'The signed transaction does not match the prepared bet.'});
      intent.signature=bs58.encode(tx.signature!);
      return json(200,{signature:intent.signature});
    }
    intent.status=state.submitStatus;intent.signature=body.signature;
    return json(200,{signature:body.signature,status:intent.status});
  }) as typeof globalThis.fetch;
  const count=(route:FakeRoute)=>calls.filter(call=>call.route===route).length;
  return {fetch,calls,state,count};
}

export type FakeRpcMethod='getGenesisHash'|'getLatestBlockhash'|'confirmTransaction'|'getBalance'|'getParsedTokenAccountsByOwner'|'getAccountInfo'|'getSignaturesForAddress';
/**
 * Fake bot RPC: genesis, blockhash, confirmations (an `err` or an exception, in order), SOL and USDC per wallet, and the
 * accounts and signatures the chain saw (`land`). Wallets nobody set have 1 SOL and 10 USDC; `usdc` null means no token account.
 */
export function fakeBotRpc(options:{genesis?:string}={}){
  const state={
    genesis:options.genesis??DEVNET_GENESIS,down:false,
    blockhash:bs58.encode(randomBytes(32)),lastValidBlockHeight:150,
    sol:new Map<string,number>(),usdc:new Map<string,bigint|null>(),
    /** Methods that throw like an unreachable RPC. */
    failing:new Set<FakeRpcMethod>(),
    /** Next confirmations, in order; then `{err:null}`. */
    confirmations:[] as ({err:unknown}|Error)[],
    /** Accounts that exist on-chain. */
    accounts:new Set<string>(),
    /** Signatures per address, oldest first. */
    signatures:new Map<string,{signature:string;err:unknown}[]>(),
  };
  /** A transaction that touched `address`: it creates the account unless it failed. */
  const land=(address:string,signature:string,err:unknown=null)=>{
    state.signatures.set(address,[...state.signatures.get(address)??[],{signature,err}]);
    if(!err)state.accounts.add(address);
  };
  const calls:{method:FakeRpcMethod;args:unknown[]}[]=[];
  const call=(method:FakeRpcMethod,args:unknown[])=>{calls.push({method,args});if(state.down||state.failing.has(method))throw new TypeError('fetch failed');};
  const text=(key:PublicKey|string)=>typeof key==='string'?key:key.toBase58();
  const rpc={
    async getGenesisHash(){call('getGenesisHash',[]);return state.genesis;},
    async getLatestBlockhash(...args:unknown[]){call('getLatestBlockhash',args);return {blockhash:state.blockhash,lastValidBlockHeight:state.lastValidBlockHeight};},
    async getBalance(address:PublicKey){call('getBalance',[address]);return state.sol.get(text(address))??1_000_000_000;},
    async getParsedTokenAccountsByOwner(owner:PublicKey,filter:{mint:PublicKey}){
      call('getParsedTokenAccountsByOwner',[owner,filter]);
      const wallet=text(owner),amount=state.usdc.has(wallet)?state.usdc.get(wallet)!:10_000_000n;
      if(amount===null||text(filter.mint)!==BYTE_USDC_MINT)return {context:{slot:1},value:[]};
      return {context:{slot:1},value:[{pubkey:Keypair.generate().publicKey,account:{owner:new PublicKey(BYTE_TOKEN_PROGRAM),lamports:2_039_280,executable:false,rentEpoch:0,
        data:{program:'spl-token',space:165,parsed:{type:'account',info:{mint:BYTE_USDC_MINT,owner:wallet,tokenAmount:{amount:amount.toString(),decimals:6,uiAmount:Number(amount)/1e6,uiAmountString:String(Number(amount)/1e6)}}}}}}]};
    },
    async getAccountInfo(address:PublicKey,...args:unknown[]){
      call('getAccountInfo',[address,...args]);
      return state.accounts.has(text(address))?{owner:new PublicKey(BYTE_PROGRAM),data:Buffer.alloc(0),lamports:1_000_000,executable:false,rentEpoch:0}:null;
    },
    async getSignaturesForAddress(address:PublicKey,options?:{limit?:number},...args:unknown[]){
      call('getSignaturesForAddress',[address,options,...args]);
      // Newest first, like the RPC.
      return [...state.signatures.get(text(address))??[]].reverse().slice(0,options?.limit??1000)
        .map(entry=>({signature:entry.signature,slot:1,err:entry.err,memo:null,blockTime:null,confirmationStatus:'confirmed' as const}));
    },
    async confirmTransaction(...args:unknown[]){
      call('confirmTransaction',args);
      const next=state.confirmations.shift()??{err:null};
      if(next instanceof Error)throw next;
      return {context:{slot:1},value:next};
    },
  };
  return {rpc:rpc as unknown as BotRpc,state,calls,land,count:(method:FakeRpcMethod)=>calls.filter(entry=>entry.method===method).length};
}
