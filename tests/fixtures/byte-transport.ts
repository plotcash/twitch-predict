// Test transport for Byte: partner API (fetch) and devnet RPC (connection). No network at all.
import {Buffer} from 'node:buffer';
import bs58 from 'bs58';
import {Keypair,PublicKey,SystemProgram,Transaction,type TransactionInstruction,type VersionedTransactionResponse} from '@solana/web3.js';
import {
  ATA_PROGRAM,BYTE_MARKET_DISCRIMINATOR,BYTE_MIN_BET,BYTE_PROGRAM,BYTE_TOKEN_PROGRAM,BYTE_USDC_DECIMALS,BYTE_USDC_MINT,CLAIM_TOKEN,DEVNET_GENESIS,PLACE_BET_TOKEN,
} from '../../src/markets/byte/program.js';
import {SWIG_PROGRAM} from '../../src/cloud/plot/swig-execution.js';

export type FixtureMarket={id:string;title:string;options:string[];currency:string;status:'open'|'resolved'|'invalid';openMs:number;closeMs:number;
  chain:{market:string;settled:boolean};pools:bigint[];total:bigint;bettors:number;winner:number|null;weightNow:number|null;invalidReason:string|null;idempotencyKey?:string;
  /** `pools`, `total` and `bettors` are what the chain holds. With `indexed`, the API serves these instead: Byte's index, behind the chain until a chain-sync. */
  indexed?:{pools:bigint[];total:bigint;bettors:number};
  /** The status of the market account when it differs from Byte's answer: Byte settled it but its transaction failed. */
  chainStatus?:'open'|'resolved'|'invalid';
  /** The create body Byte keeps for its idempotency key. */
  requestBody?:string;incentiveWallet?:string|null;
  /** Sent as Byte does: base units per option. Anything else is sent as is, to test malformed totals. */
  incentiveTotals?:bigint[]|unknown;incentives?:unknown};
/** Byte's `incentive-quote` in base units; `deadline` in ms. */
export type FixtureQuote={open:boolean;min:bigint;room:bigint;max?:bigint|null;deadline:number;reason?:string};
export type ByteFixtureState={markets:FixtureMarket[];balances:Record<string,bigint>;accounts:Map<string,{owner:string;data?:Buffer}>;
  transactions:Map<string,VersionedTransactionResponse>;failNext?:{create?:'timeout'|'timeout-always'|500|'500-always'|409|'wrong-currency'|'wrong-owner'|'wrong-incentive-wallet';resolve?:409};
  config?:Partial<{programId:string;mint:string;tokenProgram:string;decimals:number;maxBet:number;maxPool:number}>;calls:string[];
  /** `sol.escrow` in /api/bets/open; null leaves it out. Default: Byte's escrow. */
  escrow?:string|null;
  /** `GET /api/predictions/:pm/incentive-quote`; absent answers 503. */
  quote?:FixtureQuote;
  /** `POST /api/partner/markets/:pm/incentives`: how many arrived, what they carried and how the fixture answers. */
  incentiveCalls?:number;incentiveRequests?:{pm:string;option:unknown;tx:unknown;idempotencyKey:string|null}[];incentiveReply?:'ok'|'timeout'|'500'|'400';
  /** Byte's partner quota: with this many markets created in the last 24 h, a new create answers 429. */
  createQuota?:number;
  /** New markets start with a lagging index (`indexed`) that only a chain-sync catches up; `'stuck'` keeps chain-syncs failing too. */
  lagIndex?:boolean|'stuck';
  /** Byte answers resolve and invalidate but its on-chain transaction fails, as with its RPC rate limited: the account stays open. */
  failSettle?:boolean};

type Address=PublicKey|string;
type Context={context:{slot:number}};
export type FakeConnection={
  sendRawTransaction(raw:Buffer|Uint8Array|number[],options?:unknown):Promise<string>;
  getAccountInfo(address:Address,commitment?:unknown):Promise<{owner:PublicKey;data:Buffer;lamports:number;executable:boolean;rentEpoch:number}|null>;
  getMinimumBalanceForRentExemption(size:number,commitment?:unknown):Promise<number>;
  getBalance(address:Address,commitment?:unknown):Promise<number>;
  getLatestBlockhash(commitment?:unknown):Promise<{blockhash:string;lastValidBlockHeight:number}>;
  confirmTransaction(strategy:string|{signature:string},commitment?:unknown):Promise<Context&{value:{err:unknown}}>;
  getSignatureStatuses(signatures:string[],config?:unknown):Promise<Context&{value:({slot:number;confirmations:null;err:unknown;confirmationStatus:'finalized'}|null)[]}>;
  getTransaction(signature:string,config?:unknown):Promise<VersionedTransactionResponse|null>;
  getSignaturesForAddress(address:Address,options?:{limit?:number}):Promise<{signature:string;slot:number;err:unknown;memo:null;blockTime:number|null;confirmationStatus:'finalized'}[]>;
  getParsedTokenAccountsByOwner(owner:Address,filter:{mint:Address},commitment?:unknown):Promise<Context&{value:{pubkey:PublicKey;account:{owner:PublicKey;lamports:number;executable:boolean;rentEpoch:number;data:{program:'spl-token';space:number;parsed:{type:'account';info:{mint:string;owner:string;tokenAmount:{amount:string;decimals:number;uiAmount:number;uiAmountString:string}}}}}}[]}>;
  getGenesisHash():Promise<string>;
};

const ORIGIN='https://app.bytearena.fun';
const KEY='byte-test-only';
const SYSTEM=SystemProgram.programId.toBase58();
const TOKEN_2022='TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb';
const BET_SIZE=146, BET_RENT=1_906_800n, FEE_PER_SIGNATURE=5000n;
const DEFAULT_MAX_BET=25_000_000, DEFAULT_MAX_POOL=500_000_000;
const BYTE_ESCROW='BUKuDvwaLNjBSe9QhXEYvedBz9NBucvkFVwQ2GJX7cQQ';

const ata=(owner:string)=>PublicKey.findProgramAddressSync([new PublicKey(owner).toBuffer(),new PublicKey(BYTE_TOKEN_PROGRAM).toBuffer(),new PublicKey(BYTE_USDC_MINT).toBuffer()],new PublicKey(ATA_PROGRAM))[0].toBase58();
const betPda=(market:string,bettor:string,nonce:Buffer)=>PublicKey.findProgramAddressSync([Buffer.from('bet'),new PublicKey(market).toBuffer(),new PublicKey(bettor).toBuffer(),nonce],new PublicKey(BYTE_PROGRAM))[0].toBase58();
const text=(address:Address)=>typeof address==='string'?address:address.toBase58();
const units=(amount:bigint)=>({amount:amount.toString(),decimals:BYTE_USDC_DECIMALS,uiAmount:Number(amount)/10**BYTE_USDC_DECIMALS,uiAmountString:(Number(amount)/10**BYTE_USDC_DECIMALS).toString()});
const reject=(reason:string):never=>{throw new Error(`fixture rejected: ${reason}`);};
const timeout=()=>Object.assign(new Error('The operation was aborted due to timeout'),{name:'TimeoutError'});

// Fixture-only layout of a `bet` account (the real 146 B layout is unknown): market, bettor, option, amount, nonce, rent payer.
const encodeBet=(b:{market:string;bettor:string;option:number;amount:bigint;nonce:Buffer;rentPayer:string})=>{
  const data=Buffer.alloc(BET_SIZE);
  new PublicKey(b.market).toBuffer().copy(data,0);new PublicKey(b.bettor).toBuffer().copy(data,32);
  data[64]=b.option;data.writeBigUInt64LE(b.amount,65);b.nonce.copy(data,73);new PublicKey(b.rentPayer).toBuffer().copy(data,81);
  return data;
};
const decodeBet=(data:Buffer)=>({market:new PublicKey(data.subarray(0,32)).toBase58(),bettor:new PublicKey(data.subarray(32,64)).toBase58(),option:data[64],amount:data.readBigUInt64LE(65),rentPayer:new PublicKey(data.subarray(81,113)).toBase58()});

// Byte's market account, laid out as observed on devnet: discriminator, the length-prefixed pm_ id, then status, option count, pools and total.
const CHAIN_STATUS={open:0,resolved:1,invalid:2} as const;
const encodeMarket=(m:FixtureMarket)=>{
  const pm=Buffer.from(m.id,'utf8'),base=78+pm.length;
  const data=Buffer.alloc(base+230);
  BYTE_MARKET_DISCRIMINATOR.copy(data,0);data.writeUInt32LE(pm.length,74);pm.copy(data,78);
  data[base]=CHAIN_STATUS[m.chainStatus??m.status];data[base+1]=m.pools.length;
  m.pools.forEach((pool,i)=>data.writeBigUInt64LE(pool,base+27+8*i));data.writeBigUInt64LE(m.total,base+123);
  return data;
};

const marketJson=(m:FixtureMarket)=>({id:m.id,title:m.title,options:m.options,currency:m.currency,status:m.status,openMs:m.openMs,closeMs:m.closeMs,
  chain:m.chain,pools:(m.indexed??m).pools.map(Number),total:Number((m.indexed??m).total),bettors:(m.indexed??m).bettors,winner:m.winner,weightNow:m.weightNow,invalidReason:m.invalidReason,incentiveWallet:m.incentiveWallet??null,
  ...(m.incentiveTotals===undefined?{}:{incentiveTotals:Array.isArray(m.incentiveTotals)?m.incentiveTotals.map(v=>typeof v==='bigint'?Number(v):v):m.incentiveTotals}),
  ...(m.incentives===undefined?{}:{incentives:m.incentives})});

export function byteFixture(initial:Partial<ByteFixtureState>={}):{state:ByteFixtureState;fetch:typeof fetch;connection:FakeConnection;key:'byte-test-only'}{
  const state:ByteFixtureState={markets:[],balances:{},accounts:new Map(),transactions:new Map(),calls:[],incentiveCalls:0,incentiveRequests:[],...initial};
  const tokenOwners=new Map<string,string>(); // token account → wallet, for pre/post token balances
  const order:string[]=[];
  let slot=100;
  const blockhash=Keypair.generate().publicKey.toBase58();
  const balance=(address:string)=>state.balances[address]??0n;
  const credit=(address:string,amount:bigint)=>{state.balances[address]=balance(address)+amount;};
  const limits=()=>({maxBet:BigInt(state.config?.maxBet??DEFAULT_MAX_BET),maxPool:BigInt(state.config?.maxPool??DEFAULT_MAX_POOL)});
  // Byte's escrow holds bounties in its USDC token account (tests delete it to pause bounties).
  if(!state.accounts.has(ata(BYTE_ESCROW)))state.accounts.set(ata(BYTE_ESCROW),{owner:BYTE_TOKEN_PROGRAM});
  tokenOwners.set(ata(BYTE_ESCROW),BYTE_ESCROW);

  const fetchFixture=async(input:string|URL|Request,init?:RequestInit):Promise<Response>=>{
    const url=new URL(input instanceof Request?input.url:String(input));
    if(url.origin!==ORIGIN)throw new Error(`fixture: no network access to ${url.origin}`);
    const method=(init?.method??(input instanceof Request?input.method:'GET')).toUpperCase();
    state.calls.push(`${method} ${url.pathname}${url.search}`);
    const json=(body:unknown,status=200)=>Response.json(body,{status});
    const body=async()=>{try{return JSON.parse(String(init?.body??'{}')) as Record<string,unknown>;}catch{return {};}};
    if(url.pathname==='/api/bets/open'&&method==='GET'){
      const c=state.config??{};
      return json({enabled:true,sol:{programId:c.programId??BYTE_PROGRAM,cluster:'devnet',rpcUrl:'https://api.devnet.solana.com',
        usdcMaxBet:c.maxBet??DEFAULT_MAX_BET,usdcMaxPool:c.maxPool??DEFAULT_MAX_POOL,
        ...(state.escrow===null?{}:{escrow:state.escrow??BYTE_ESCROW}),incentives:{cutoff:0.5,ratio:1},
        byte:{decimals:6,tokenProgram:TOKEN_2022},
        usdc:{mint:c.mint??BYTE_USDC_MINT,decimals:c.decimals??BYTE_USDC_DECIMALS,tokenProgram:c.tokenProgram??BYTE_TOKEN_PROGRAM}}});
    }
    const chainSync=/^\/api\/predictions\/([^/]+)\/chain-sync$/.exec(url.pathname);
    if(chainSync&&method==='POST'){
      if(state.lagIndex==='stuck')return json({error:'429 Too Many Requests'},500);
      const synced=state.markets.find(m=>m.id===chainSync[1]);
      if(synced?.indexed)synced.indexed={pools:[...synced.pools],total:synced.total,bettors:synced.bettors};
      return json({ok:true});
    }
    const quote=/^\/api\/predictions\/([^/]+)\/incentive-quote$/.exec(url.pathname);
    if(quote&&method==='GET'){
      const q=state.quote;
      if(!q)return json({error:'unavailable'},503);
      return json({open:q.open,min:Number(q.min),room:Number(q.room),...(q.max===undefined?{}:{max:q.max===null?null:Number(q.max)}),deadline:q.deadline,reason:q.reason??null});
    }
    if(!url.pathname.startsWith('/api/partner/'))return json({error:'Not found'},404);
    if(new Headers(init?.headers).get('authorization')!==`Bearer ${KEY}`)return json({error:'needs a partner key'},401);
    if(url.pathname==='/api/partner/markets'&&method==='POST'){
      const failure=state.failNext?.create;
      // An `-always` failure repeats until the test clears it.
      if(state.failNext&&!String(failure).endsWith('-always'))delete state.failNext.create;
      if(failure===500||failure==='500-always')return json({error:'upstream failure'},500);
      if(failure===409)return json({error:'conflict'},409);
      const request=await body();
      const options=request.options,windowSecs=request.windowSecs;
      if(typeof request.title!=='string'||request.currency!=='usdc'||!Array.isArray(options)||options.length!==2||!options.every(option=>typeof option==='string'&&option.length>0)
        ||typeof windowSecs!=='number'||!Number.isInteger(windowSecs)||windowSecs<60||windowSecs>604_800)return json({error:'invalid market'},400);
      const incentiveWallet=request.incentiveWallet;
      // Byte takes any address, off curve (a Crossmint smart wallet) included, since 2026-12-07.
      if(incentiveWallet!==undefined&&(typeof incentiveWallet!=='string'||!/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(incentiveWallet)))return json({error:'invalid incentiveWallet'},400);
      // Like Byte: the same key and body replay the market; the same key with another body is refused.
      const idempotencyKey=new Headers(init?.headers).get('idempotency-key')??undefined,requestBody=JSON.stringify(request);
      const existing=idempotencyKey?state.markets.find(m=>m.idempotencyKey===idempotencyKey):undefined;
      if(existing&&existing.requestBody!==requestBody)return json({error:'this Idempotency-Key was already used with a different request'},422);
      if(existing){
        if(failure==='timeout-always')throw timeout();
        return json({market:marketJson(existing),replayed:true},200);
      }
      if(state.createQuota!==undefined&&state.markets.filter(m=>m.openMs>Date.now()-86_400_000).length>=state.createQuota)return json({error:'partner market limit reached'},429);
      const account=Keypair.generate().publicKey.toBase58(),openMs=Date.now();
      const market:FixtureMarket={id:`pm_${Keypair.generate().publicKey.toBase58().slice(0,16)}`,title:request.title,options:options as string[],
        currency:failure==='wrong-currency'?'sol':'usdc',status:'open',openMs,closeMs:openMs+windowSecs*1000,chain:{market:account,settled:false},
        pools:[0n,0n],total:0n,bettors:0,winner:null,weightNow:0.986735,invalidReason:null,idempotencyKey,requestBody,
        incentiveWallet:failure==='wrong-incentive-wallet'?Keypair.generate().publicKey.toBase58():typeof incentiveWallet==='string'?incentiveWallet:null,
        ...(state.lagIndex?{indexed:{pools:[0n,0n],total:0n,bettors:0}}:{})};
      state.markets.push(market);
      state.accounts.set(account,{owner:failure==='wrong-owner'?SYSTEM:BYTE_PROGRAM});
      state.accounts.set(ata(account),{owner:BYTE_TOKEN_PROGRAM});tokenOwners.set(ata(account),account);
      if(failure==='timeout'||failure==='timeout-always')throw timeout(); // Byte created it; the response was lost.
      return json({market:marketJson(market)},201);
    }
    const action=/^\/api\/partner\/markets\/([^/]+)(?:\/(resolve|invalidate|incentives))?$/.exec(url.pathname);
    const market=action&&state.markets.find(m=>m.id===action[1]);
    if(!action||!market)return json({error:'Not found'},404);
    if(!action[2]&&method==='GET')return json({market:marketJson(market)});
    if(action[2]==='resolve'&&method==='POST'){
      const failure=state.failNext?.resolve;
      if(state.failNext)delete state.failNext.resolve;
      const {winner}=await body();
      if(failure===409||typeof winner!=='number'||!Number.isInteger(winner)||winner<0||winner>=market.options.length)return json({error:'conflict'},409);
      if(market.status==='resolved'&&market.winner===winner)return json({market:marketJson(market)});
      if(market.status!=='open')return json({error:'conflict'},409);
      Object.assign(market,{status:'resolved',winner,chain:{...market.chain,settled:!state.failSettle},...(state.failSettle?{chainStatus:'open'}:{})});
      return json({market:marketJson(market)});
    }
    if(action[2]==='incentives'&&method==='POST'){
      const {option,tx}=await body();
      state.incentiveCalls=(state.incentiveCalls??0)+1;
      state.incentiveRequests?.push({pm:market.id,option,tx,idempotencyKey:new Headers(init?.headers).get('idempotency-key')});
      const reply=state.incentiveReply??'ok';
      if(reply==='timeout')throw timeout();
      if(reply==='500')return json({error:'upstream failure'},500);
      if(reply==='400')return json({error:'invalid incentive'},400);
      return json({market:marketJson(market)});
    }
    if(action[2]==='invalidate'&&method==='POST'){
      const {reason}=await body();
      if(market.status==='resolved')return json({error:'conflict'},409);
      Object.assign(market,{status:'invalid',invalidReason:typeof reason==='string'?reason:null,chain:{...market.chain,settled:!state.failSettle},...(state.failSettle?{chainStatus:'open'}:{})});
      return json({market:marketJson(market)});
    }
    return json({error:'Not found'},404);
  };

  type Effect=()=>void;
  const keyAt=(ix:TransactionInstruction,index:number)=>ix.keys[index]?.pubkey.toBase58();
  const fixtureMarket=(account:string)=>{
    const market=state.markets.find(m=>m.chain.market===account);
    if(!market||state.accounts.get(account)?.owner!==BYTE_PROGRAM)return reject('unknown market account');
    return market;
  };
  // Deserialized flags are message-wide (an account writable anywhere is writable everywhere), so only
  // the privileges each program requires are checked, as the runtime does.
  const flags=(ix:TransactionInstruction,expected:[boolean,boolean][])=>ix.keys.every((key,i)=>(!expected[i][0]||key.isSigner)&&(!expected[i][1]||key.isWritable));

  const placeBet=(ix:TransactionInstruction):Effect=>{
    const data=Buffer.from(ix.data);
    if(data.length!==33)reject('PlaceBetToken data must be 33 bytes');
    if(ix.keys.length!==9)reject('PlaceBetToken needs 9 accounts');
    const market=keyAt(ix,0)!,bettor=keyAt(ix,5)!,payer=keyAt(ix,6)!;
    if(keyAt(ix,1)!==BYTE_USDC_MINT)reject('wrong mint');
    if(keyAt(ix,7)!==BYTE_TOKEN_PROGRAM)reject('wrong token program');
    if(keyAt(ix,8)!==SYSTEM)reject('wrong system program');
    if(keyAt(ix,2)!==ata(market))reject('wrong market token account');
    if(keyAt(ix,3)!==ata(bettor))reject('wrong bettor token account');
    const nonce=Buffer.from(data.subarray(17,25)),bet=keyAt(ix,4)!;
    if(PublicKey.isOnCurve(new PublicKey(bet).toBytes())||bet!==betPda(market,bettor,nonce))reject('wrong bet PDA');
    if(!flags(ix,[[false,true],[false,false],[false,true],[false,true],[false,true],[true,true],[true,true],[false,false],[false,false]]))reject('bettor and payer must sign; missing writable accounts');
    const target=fixtureMarket(market);
    if((target.chainStatus??target.status)!=='open')reject('market is not open (6003)');
    if(state.accounts.has(bet))reject('bet account already exists');
    const option=data[8],amount=data.readBigUInt64LE(9),{maxBet,maxPool}=limits();
    if(option>=target.pools.length)reject('invalid option (6005)');
    if(amount<BYTE_MIN_BET)reject('below the minimum bet (6006)');
    if(amount>maxBet)reject('above the max bet (6015)');
    if(target.total+amount>maxPool)reject('pool is full (6016)');
    if(balance(ata(bettor))<amount)reject('insufficient USDC');
    return ()=>{
      tokenOwners.set(ata(bettor),bettor);tokenOwners.set(ata(market),market);
      credit(ata(bettor),-amount);credit(ata(market),amount);credit(payer,-BET_RENT);
      target.pools=target.pools.map((pool,i)=>i===option?pool+amount:pool);target.total+=amount;target.bettors+=1;
      state.accounts.set(bet,{owner:BYTE_PROGRAM,data:encodeBet({market,bettor,option,amount,nonce,rentPayer:payer})});
    };
  };

  const claim=(ix:TransactionInstruction):Effect=>{
    if(ix.data.length!==8)reject('ClaimToken data is only the discriminator');
    if(ix.keys.length!==8)reject('ClaimToken needs 8 accounts');
    const market=keyAt(ix,0)!,bet=keyAt(ix,3)!,bettor=keyAt(ix,4)!,rentPayer=keyAt(ix,6)!;
    if(keyAt(ix,1)!==BYTE_USDC_MINT)reject('wrong mint');
    if(keyAt(ix,7)!==BYTE_TOKEN_PROGRAM)reject('wrong token program');
    if(keyAt(ix,2)!==ata(market))reject('wrong market token account');
    if(keyAt(ix,5)!==ata(bettor))reject('wrong bettor token account');
    if(!flags(ix,[[false,true],[false,false],[false,true],[false,true],[false,true],[false,true],[false,true],[false,false]]))reject('ClaimToken accounts must be writable');
    const target=fixtureMarket(market),account=state.accounts.get(bet);
    if(!account?.data||account.owner!==BYTE_PROGRAM)reject('bet account does not exist');
    const stored=decodeBet(account!.data!);
    if(stored.market!==market)reject('bet belongs to another market');
    if(stored.bettor!==bettor)reject('bet belongs to another wallet');
    if(stored.rentPayer!==rentPayer)reject('rent payer does not match the bet');
    if((target.chainStatus??target.status)==='open')reject('market is not resolved or void yet');
    const winning=target.status==='resolved'&&target.winner===stored.option;
    const payout=target.status==='invalid'?stored.amount:winning?stored.amount*target.total/target.pools[stored.option]:0n;
    return ()=>{
      tokenOwners.set(ata(bettor),bettor);tokenOwners.set(ata(market),market);
      credit(ata(market),-payout);credit(ata(bettor),payout);credit(rentPayer,BET_RENT);
      state.accounts.delete(bet);
    };
  };

  const createAta=(ix:TransactionInstruction):Effect=>{
    if(ix.data.length!==1||ix.data[0]!==1)reject('only ATA CreateIdempotent is allowed');
    const owner=keyAt(ix,2)!,account=keyAt(ix,1)!;
    if(ix.keys.length!==6||keyAt(ix,3)!==BYTE_USDC_MINT||keyAt(ix,4)!==SYSTEM||keyAt(ix,5)!==BYTE_TOKEN_PROGRAM||account!==ata(owner))reject('wrong ATA accounts');
    if(!flags(ix,[[true,true],[false,true],[false,false],[false,false],[false,false],[false,false]]))reject('ATA payer must sign');
    return ()=>{tokenOwners.set(account,owner);if(!state.accounts.has(account))state.accounts.set(account,{owner:BYTE_TOKEN_PROGRAM});};
  };

  // A bounty: Tokenkeg transferChecked of USDC from the owner's token account to an existing token account.
  const transferChecked=(ix:TransactionInstruction):Effect=>{
    const data=Buffer.from(ix.data);
    if(data.length!==10||data[0]!==12)reject('only Tokenkeg transferChecked is allowed');
    if(ix.keys.length!==4)reject('transferChecked needs 4 accounts');
    const source=keyAt(ix,0)!,destination=keyAt(ix,2)!,owner=keyAt(ix,3)!,amount=data.readBigUInt64LE(1);
    if(keyAt(ix,1)!==BYTE_USDC_MINT)reject('wrong mint');
    if(data[9]!==BYTE_USDC_DECIMALS)reject('wrong decimals');
    if(source!==ata(owner))reject('source is not the owner token account');
    if(state.accounts.get(destination)?.owner!==BYTE_TOKEN_PROGRAM)reject('destination token account does not exist');
    if(!flags(ix,[[false,true],[false,false],[false,true],[true,false]]))reject('owner must sign; missing writable accounts');
    if(balance(source)<amount)reject('insufficient USDC');
    return ()=>{tokenOwners.set(source,owner);credit(source,-amount);credit(destination,amount);};
  };

  const effectOf=(ix:TransactionInstruction):Effect=>{
    const program=ix.programId.toBase58();
    if(program===ATA_PROGRAM)return createAta(ix);
    if(program===BYTE_TOKEN_PROGRAM)return transferChecked(ix);
    if(program!==BYTE_PROGRAM)return reject(`unexpected program ${program}`);
    const discriminator=Buffer.from(ix.data.subarray(0,8));
    if(discriminator.equals(PLACE_BET_TOKEN))return placeBet(ix);
    if(discriminator.equals(CLAIM_TOKEN))return claim(ix);
    return reject('unknown Byte instruction');
  };

  const tokenBalances=(keys:string[],balances:Record<string,bigint>)=>keys.flatMap((key,accountIndex)=>{
    const owner=tokenOwners.get(key);
    return owner?[{accountIndex,mint:BYTE_USDC_MINT,owner,programId:BYTE_TOKEN_PROGRAM,uiTokenAmount:units(balances[key]??0n)}]:[];
  });

  const connection:FakeConnection={
    async sendRawTransaction(raw){
      let tx:Transaction;
      try{tx=Transaction.from(Buffer.from(raw as Uint8Array));}catch{return reject('malformed transaction');}
      if(!tx.signature||!tx.verifySignatures())reject('invalid signature');
      const signature=bs58.encode(tx.signature!);
      if(state.transactions.has(signature))return signature;
      const message=tx.compileMessage(),keys=message.accountKeys.map(key=>key.toBase58());
      // Validate every instruction against the current state before applying any of them.
      const snapshot={balances:{...state.balances},accounts:new Map(state.accounts),markets:state.markets.map(m=>({...m,pools:[...m.pools]}))};
      try{
        for(const ix of tx.instructions)effectOf(ix)();
      }catch(error){
        for(const key of Object.keys(state.balances))delete state.balances[key];
        Object.assign(state.balances,snapshot.balances);
        state.accounts.clear();snapshot.accounts.forEach((account,key)=>state.accounts.set(key,account));
        snapshot.markets.forEach((m,i)=>Object.assign(state.markets[i],m));
        throw error;
      }
      const fee=FEE_PER_SIGNATURE*BigInt(tx.signatures.length);
      credit(tx.feePayer!.toBase58(),-fee);
      slot+=1;
      state.transactions.set(signature,{slot,blockTime:Math.floor(Date.now()/1000),version:'legacy',
        transaction:{message,signatures:tx.signatures.map(entry=>bs58.encode(entry.signature??Buffer.alloc(64)))},
        meta:{err:null,fee:Number(fee),preBalances:keys.map(key=>Number(snapshot.balances[key]??0n)),postBalances:keys.map(key=>Number(balance(key))),
          preTokenBalances:tokenBalances(keys,snapshot.balances),postTokenBalances:tokenBalances(keys,state.balances),innerInstructions:[],logMessages:[],loadedAddresses:{writable:[],readonly:[]}},
      } as unknown as VersionedTransactionResponse);
      order.push(signature);
      return signature;
    },
    async getAccountInfo(address){
      const key=text(address),account=state.accounts.get(key);
      if(!account)return null;
      const market=account.owner===BYTE_PROGRAM?state.markets.find(m=>m.chain.market===key):undefined;
      const data=market?encodeMarket(market):account.data??Buffer.alloc(0);
      return {owner:new PublicKey(account.owner),data,lamports:data.length===BET_SIZE?Number(BET_RENT):Number(balance(key)),executable:false,rentEpoch:0};
    },
    async getMinimumBalanceForRentExemption(size){return size===BET_SIZE?Number(BET_RENT):(size+128)*6960;},
    async getBalance(address){return Number(balance(text(address)));},
    async getLatestBlockhash(){return {blockhash,lastValidBlockHeight:slot+150};},
    async confirmTransaction(strategy){
      const signature=typeof strategy==='string'?strategy:strategy.signature,tx=state.transactions.get(signature);
      return {context:{slot},value:{err:tx?tx.meta?.err??null:'fixture: unknown signature'}};
    },
    async getSignatureStatuses(signatures){
      return {context:{slot},value:signatures.map(signature=>{const tx=state.transactions.get(signature);return tx?{slot:tx.slot,confirmations:null,err:tx.meta?.err??null,confirmationStatus:'finalized' as const}:null;})};
    },
    async getTransaction(signature){return state.transactions.get(signature)??null;},
    async getSignaturesForAddress(address,options){
      const key=text(address);
      const mentions=(tx:VersionedTransactionResponse)=>(tx.transaction.message as unknown as {accountKeys:PublicKey[]}).accountKeys.some(entry=>entry.toBase58()===key);
      const known=[...new Set([...order,...state.transactions.keys()])].filter(signature=>mentions(state.transactions.get(signature)!)).reverse();
      return known.slice(0,options?.limit??1000).map(signature=>{const tx=state.transactions.get(signature)!;return {signature,slot:tx.slot,err:tx.meta?.err??null,memo:null,blockTime:tx.blockTime??null,confirmationStatus:'finalized' as const};});
    },
    async getParsedTokenAccountsByOwner(owner,filter){
      const wallet=text(owner),account=ata(wallet);
      if(text(filter.mint)!==BYTE_USDC_MINT||(!state.accounts.has(account)&&state.balances[account]===undefined))return {context:{slot},value:[]};
      return {context:{slot},value:[{pubkey:new PublicKey(account),account:{owner:new PublicKey(BYTE_TOKEN_PROGRAM),lamports:2_039_280,executable:false,rentEpoch:0,
        data:{program:'spl-token',space:165,parsed:{type:'account',info:{mint:BYTE_USDC_MINT,owner:wallet,tokenAmount:units(balance(account))}}}}}]};
    },
    async getGenesisHash(){return DEVNET_GENESIS;},
  };

  return {state,fetch:fetchFixture as typeof fetch,connection,key:KEY};
}

/** A confirmed Crossmint (Swig) execution: a role key signs the Swig call and `ix` runs as its direct CPI (innerInstructions). */
export function swigExecution(ix:TransactionInstruction,wallet:string):VersionedTransactionResponse{
  const role=Keypair.generate().publicKey.toBase58(),swigConfig=Keypair.generate().publicKey.toBase58();
  const keys=[...new Set([role,swigConfig,wallet,...ix.keys.map(key=>key.pubkey.toBase58()),ix.programId.toBase58(),SWIG_PROGRAM])];
  const at=(key:string)=>keys.indexOf(key);
  const signature=bs58.encode(Keypair.generate().secretKey);
  return {
    slot:100,blockTime:Math.floor(Date.now()/1000),version:'legacy',
    meta:{err:null,fee:5000,preBalances:keys.map(()=>0),postBalances:keys.map(()=>0),preTokenBalances:[],postTokenBalances:[],logMessages:[],
      innerInstructions:[{index:0,instructions:[{programIdIndex:at(ix.programId.toBase58()),accounts:ix.keys.map(key=>at(key.pubkey.toBase58())),data:bs58.encode(ix.data),stackHeight:2}]}]},
    transaction:{signatures:[signature],message:{accountKeys:keys.map(key=>new PublicKey(key)),
      instructions:[{programIdIndex:at(SWIG_PROGRAM),accounts:[at(swigConfig),at(wallet),at(role)],data:''}],
      isAccountSigner:(index:number)=>index===0}},
  } as unknown as VersionedTransactionResponse;
}
