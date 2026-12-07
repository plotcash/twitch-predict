import {PublicKey,Transaction} from '@solana/web3.js';
import type {Pool} from 'pg';
import type {MarketActor,ProviderAction,ProviderInput} from '../../markets/provider.js';
import {marketFact,type Analytics} from '../analytics.js';
import type {Database} from '../database.js';
import {twitchMarketHash} from './identity.js';

type Market={broadcaster:string;prediction:string;broadcaster_login:string|null};
type StoredIntent={operation:string|null;created_at:Date;instruction?:string;accounts?:{pubkey:string}[];unsigned_tx?:Buffer};

/** Anchor arguments of place_prediction after its 8-byte discriminator: option u8, amount u64, sequence u64. */
export function placedPrediction(data:Uint8Array){
 const bytes=Buffer.from(data);
 if(bytes.length!==25)throw new Error('Unexpected prediction layout');
 return {option:bytes[8],amount_plot:Number(bytes.readBigUInt64LE(9))};
}

/** Wallets of the house bots (`PLOT_HOUSE_BOT_WALLETS`, comma separated). Entries that are not public keys are ignored. */
export function houseBotWallets(env:NodeJS.ProcessEnv=process.env):ReadonlySet<string>{
 const valid=(entry:string)=>{try{new PublicKey(entry);return true;}catch{return false;}};
 return new Set((env.PLOT_HOUSE_BOT_WALLETS??'').split(',').map(entry=>entry.trim()).filter(entry=>entry&&valid(entry)));
}

/**
 * Reports bets and purchases once the server has verified them on chain. The browser asks about the same
 * operation many times, so every report carries the operation's stored id and creation date: PostHog keeps one.
 * Amounts come from the stored instruction or order, never from the request. Bets of the house bots are not
 * reported, so they do not count as viewers. Never throws.
 */
export function operationReporter(analytics:Analytics,database:Database,sponsorPool:Pool,program:PublicKey,excludedWallets:ReadonlySet<string>=houseBotWallets()){
 const config=PublicKey.findProgramAddressSync([Buffer.from('config')],program)[0];
 const address=({broadcaster,prediction}:Market)=>PublicKey.findProgramAddressSync([Buffer.from('market'),config.toBuffer(),Buffer.from(twitchMarketHash(broadcaster,prediction),'hex')],program)[0].toBase58();
 const known=new Map<string,Market>(),seen=new Set<string>();
 /** Intents store the market's chain address only. Bets are on recent markets, so look from the newest one. */
 const marketAt=async(accounts:readonly string[])=>{
  const find=()=>accounts.map(account=>known.get(account)).find(Boolean);
  if(find())return find();
  const {rows}=await database.pool.query<Market>('SELECT broadcaster,prediction,broadcaster_login FROM plot_private.plot_twitch_markets WHERE namespace=$1 ORDER BY created_at DESC NULLS LAST LIMIT 500',[database.namespace]);
  for(const market of rows){
   // Deriving an address is the costly part, so each market is derived once.
   const id=`${market.broadcaster}:${market.prediction}`;if(seen.has(id))continue;
   if(seen.size>=2000){seen.clear();known.clear();}
   const key=address(market);
   seen.add(id);known.set(key,market);
   if(accounts.includes(key))return market;
  }
  return undefined;
 };
 const intent=async(actor:MarketActor,id:string,managed:boolean)=>{
  if(actor.wallet&&excludedWallets.has(actor.wallet))return;
  const {rows}=await sponsorPool.query<StoredIntent>(managed
   ?"SELECT operation,created_at,instruction,accounts FROM plot_managed_intents WHERE id=$1 AND wallet=$2 AND status<>'failed'"
   :"SELECT operation,created_at,unsigned_tx FROM plot_sponsor_intents WHERE id=$1 AND wallet=$2 AND status='confirmed'",[id,actor.wallet]);
  const row=rows[0];
  // The server pays winners, so a claim left over from an older version says nothing about the viewer.
  if(row?.operation!=='place_prediction')return;
  const prepared=row.unsigned_tx?Transaction.from(row.unsigned_tx).instructions[0]:undefined;
  const data=prepared?.data??Buffer.from(row.instruction??'','base64');
  const found=await marketAt(prepared?prepared.keys.map(key=>key.pubkey.toBase58()):(row.accounts??[]).map(account=>account.pubkey));
  analytics.fact('bet_placed',{...(found?marketFact(found):{}),wallet_kind:managed?'managed':'phantom',...placedPrediction(data)},{person:actor.id,operation:id,at:row.created_at});
 };
 const order=async(actor:MarketActor,key:string,currency:'USDC'|'SOL')=>{
  const {rows}=await database.pool.query<{id:string;amount:string;created_at:Date}>(`SELECT payment.id,payment.amount::text,source.created_at FROM plot_private.plot_payment_orders payment
   JOIN plot_private.${currency==='USDC'?'plot_usdc_payments':'plot_sol_payments'} source ON source.namespace=payment.namespace AND source.id=payment.id
   WHERE payment.namespace=$1 AND payment.wallet=$2 AND payment.receipt_key=$3`,[database.namespace,actor.wallet,key]);
  if(rows[0])analytics.fact('points_purchased',{amount_plot:Number(rows[0].amount),currency},{person:actor.id,operation:rows[0].id,at:rows[0].created_at});
 };
 return async(action:ProviderAction,actor:MarketActor,input:ProviderInput,result:unknown):Promise<void>=>{
  try{
   const {status,finalized,key}=(result??{}) as {status?:unknown;finalized?:unknown;key?:unknown};
   if(['intent.submit','intent.reconcile','intent.recover'].includes(action)){
    // A managed `submitted` was already checked on chain. A Phantom one was only broadcast and may still fail.
    if(input.id&&(status==='confirmed'||input.managed&&status==='submitted'))await intent(actor,input.id,!!input.managed);
   }else if(['order.confirm','order.reconcile','order.recover'].includes(action)&&finalized===true&&typeof key==='string')await order(actor,key,input.currency??'SOL');
  }catch{/* Analytics never affects an operation that already happened. */}
 };
}
