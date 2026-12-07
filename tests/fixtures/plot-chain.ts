import {createHash} from 'node:crypto';
import {setTimeout as sleep} from 'node:timers/promises';
import {Keypair,PublicKey,type AccountInfo} from '@solana/web3.js';
import type {Database} from '../../src/cloud/database.js';
import {twitchMarketHash,twitchOutcomeHash} from '../../src/cloud/plot/identity.js';
import {plotMarketQueries} from '../../src/cloud/plot/market-queries.js';
import {SolanaPlotAdapter,plotAddresses,token2022Ata,TOKEN_2022,type PlotSolanaTransport} from '../../src/cloud/plot/solana.js';
import type {MarketReference} from '../../src/markets/provider.js';

export type PlotPhase='open'|'locked'|'resolved'|'canceled';
const PHASES:PlotPhase[]=['open','locked','resolved','canceled'];
const tag=(name:string)=>createHash('sha256').update(`account:${name}`).digest().subarray(0,8);
const info=(owner:PublicKey,data:Buffer):AccountInfo<Buffer>=>({owner,data,lamports:1,executable:false,rentEpoch:0});
type PositionAccount={pubkey:PublicKey;account:AccountInfo<Buffer>};
/** The transport the account read uses, including the owner's positions (`getProgramAccounts`). */
export type PlotChainTransport=PlotSolanaTransport&{accounts:NonNullable<PlotSolanaTransport['accounts']>;positions(program:PublicKey,owner:PublicKey):Promise<PositionAccount[]>};

/**
 * PLOT program accounts in memory, with the same layouts as tests/plot-solana.test.ts. Every RPC call is counted and
 * waits `rpcMs`, like a remote node would. `accounts` reads in batches of 100, one after another, like finalizedRpcTransport.
 */
export function plotChain(options:{rpcMs?:number}={}){
 const program=Keypair.generate().publicKey,mint=Keypair.generate().publicKey,payment=Keypair.generate().publicKey,resolver=Keypair.generate().publicKey;
 const addresses=plotAddresses(program),store=new Map<string,AccountInfo<Buffer>>(),positions=new Map<string,PositionAccount>();
 const config=Buffer.alloc(174);tag('Config').copy(config);config[8]=1;mint.toBuffer().copy(config,41);payment.toBuffer().copy(config,73);resolver.toBuffer().copy(config,105);
 store.set(addresses.config.toBase58(),info(program,config));
 const timing={rpcMs:options.rpcMs??0};
 const calls={getAccountInfo:0,getMultipleAccounts:0,getProgramAccounts:0,batches:[] as string[][],singles:[] as string[],found:0};
 const wait=()=>timing.rpcMs>0?sleep(timing.rpcMs):Promise.resolve();
 const transport:PlotChainTransport={
  async account(address){calls.getAccountInfo++;calls.singles.push(address.toBase58());await wait();return store.get(address.toBase58())??null;},
  async accounts(keys){
   const out:(AccountInfo<Buffer>|null)[]=[];
   for(let i=0;i<keys.length;i+=100){const batch=keys.slice(i,i+100).map(key=>key.toBase58());calls.getMultipleAccounts++;calls.batches.push(batch);await wait();out.push(...batch.map(key=>store.get(key)??null));}
   return out;
  },
  // Like the RPC filters: Position size and discriminator, owner at offset 41.
  async positions(programKey,owner){
   calls.getProgramAccounts++;await wait();
   const found=programKey.equals(program)?[...positions.values()].filter(p=>p.account.data.subarray(41,73).equals(owner.toBuffer())):[];
   calls.found+=found.length;return found;
  },
  async send(){throw new Error('The in-memory chain does not send transactions');},
 };
 const chain={
  program,mint,payment,resolver,transport,calls,
  /** Latency of every RPC call, in ms. */
  get rpcMs(){return timing.rpcMs;},set rpcMs(value:number){timing.rpcMs=value;},
  /** A market account as the program stores it. `totals` per option, `net` is the pool after fees. */
  addMarket(m:{broadcaster:string;prediction:string;outcomes:string[];state?:PlotPhase;winner?:number;totals?:bigint[];net?:bigint}){
   const identity=twitchMarketHash(m.broadcaster,m.prediction),data=Buffer.alloc(449),totals=m.totals??m.outcomes.map(()=>0n);
   tag('Market').copy(data);addresses.config.toBuffer().copy(data,8);data[40]=1;Buffer.from(identity,'hex').copy(data,41);
   m.outcomes.forEach((id,index)=>Buffer.from(twitchOutcomeHash(m.broadcaster,m.prediction,id),'hex').copy(data,105+index*32));
   data[297]=m.outcomes.length;totals.forEach((total,index)=>data.writeBigUInt64LE(total,314+index*8));
   const gross=totals.reduce((sum,total)=>sum+total,0n);data.writeBigUInt64LE(gross,362);data.writeBigUInt64LE(m.net??gross,370);
   Keypair.generate().publicKey.toBuffer().copy(data,378);Keypair.generate().publicKey.toBuffer().copy(data,410);data.writeUInt16LE(200,442);data.writeUInt16LE(200,444);
   data[446]=PHASES.indexOf(m.state??'open');data[447]=m.winner??0;
   const address=addresses.market(identity);store.set(address.toBase58(),info(program,data));return address;
  },
  /** A position of `owner` in a market added before. Claimed and lost positions stay open, as on chain. */
  addPosition(p:{broadcaster:string;prediction:string;owner:PublicKey|string;option:number;stake:bigint;claimed?:boolean;sequence?:bigint}){
   const owner=new PublicKey(p.owner),market=addresses.market(twitchMarketHash(p.broadcaster,p.prediction)),pubkey=addresses.position(market,owner),data=Buffer.alloc(92);
   tag('Position').copy(data);data[8]=1;market.toBuffer().copy(data,9);owner.toBuffer().copy(data,41);data[73]=p.option;data.writeBigUInt64LE(p.stake,74);data.writeBigUInt64LE(p.sequence??0n,82);data[90]=p.claimed?1:0;
   const account=info(program,data);store.set(pubkey.toBase58(),account);positions.set(pubkey.toBase58(),{pubkey,account});return pubkey;
  },
  setBalance(owner:PublicKey|string,amount:bigint){
   const key=new PublicKey(owner),data=Buffer.alloc(165);mint.toBuffer().copy(data);key.toBuffer().copy(data,32);data.writeBigUInt64LE(amount,64);data[108]=1;
   store.set(token2022Ata(key,mint).toBase58(),info(TOKEN_2022,data));
  },
  reset(){calls.getAccountInfo=0;calls.getMultipleAccounts=0;calls.getProgramAccounts=0;calls.batches.length=0;calls.singles.length=0;calls.found=0;},
 };
 return chain;
}
export type PlotChain=ReturnType<typeof plotChain>;

/**
 * Inserts `count` PLOT markets (provider solana-devnet) with two outcomes, newest first. `phases` cycles over the rows.
 * Returns them in the same order, with their phase.
 */
export async function seedPlotMarkets(db:Database,options:{count:number;phases?:PlotPhase[];prefix?:string;outcomes?:string[]}):Promise<(MarketReference&{phase:PlotPhase;outcomes:string[]})[]>{
 const phases=options.phases??PHASES,outcomes=options.outcomes??['yes','no'],prefix=options.prefix??'seed';
 const rows=Array.from({length:options.count},(_,index)=>({broadcaster:`${100+index%7}`,prediction:`plot-${prefix}-${index}`,phase:phases[index%phases.length],outcomes}));
 const close=new Date(Date.now()+3_600_000);
 for(let i=0;i<rows.length;i+=500){
  const slice=rows.slice(i,i+500);
  await db.query(`INSERT INTO plot_private.plot_twitch_markets(namespace,broadcaster,prediction,wallet,outcomes,closes_at,timeout_at,phase,provider_id,created_at)
   SELECT $1,b,p,'streamer-wallet',$2::jsonb,$3,$4,ph,'solana-devnet',now()-(o*interval '1 second') FROM unnest($5::text[],$6::text[],$7::text[],$8::int[]) AS t(b,p,ph,o)`,
  [db.namespace,JSON.stringify(outcomes),close,new Date(close.getTime()+3_600_000),slice.map(r=>r.broadcaster),slice.map(r=>r.prediction),slice.map(r=>r.phase),slice.map((_,index)=>i+index)]);
 }
 return rows;
}

/** The PLOT adapter as the runtime builds it: bindings and markets from the database (plotMarketQueries), accounts from `chain`. */
export function plotAdapter(db:Database,chain:PlotChain){
 const queries=plotMarketQueries(db.pool,db.namespace);
 return new SolanaPlotAdapter(chain.transport,{program:chain.program,mint:chain.mint,paymentAuthority:chain.payment,resolver:chain.resolver,binding:queries.binding,markets:queries.markets});
}
