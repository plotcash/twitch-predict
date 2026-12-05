import {PublicKey,Transaction,type Connection} from '@solana/web3.js';
import type {Pool} from 'pg';
import {z} from 'zod';
import type {Database} from '../../cloud/database.js';
import {twitchMarketHash} from '../../cloud/plot/identity.js';
import type {SponsorDependencies} from '../../plot/sponsor.js';
import {decimalAmount} from '../amount.js';
import {ProviderError} from '../provider.js';
import {ByteError,type ByteConfig,type ByteMarket,type BytePartnerClient} from './partner-client.js';
import {BYTE_MIN_BET,BYTE_PROGRAM,BYTE_PROVIDER_ID,BYTE_USDC_DECIMALS,betAddress,buildPlaceBetToken,decodePlaceBetToken} from './program.js';

const amount=z.string().regex(/^[0-9]{1,20}$/).refine(value=>BigInt(value)<=0xffffffffffffffffn);
/** The same `place_prediction` request PLOT accepts. */
export const bytePlaceBetRequest=z.object({wallet:z.string(),operation:z.literal('place_prediction'),parameters:z.object({
  marketIdentity:z.string().regex(/^[a-f0-9]{64}$/),option:z.number().int().min(0).max(5),amount:amount.refine(value=>BigInt(value)>0n),sequence:amount,
}).strict()}).strict();

const CLOSE_MARGIN_MS=15_000,BET_ACCOUNT_SIZE=146;
const usdc=(units:bigint)=>decimalAmount(units,BYTE_USDC_DECIMALS);
const closed=()=>new ProviderError('This market is closed.',409,'market_closed');
const unavailable=()=>new ProviderError('Byte is not available right now. Nothing was charged.',503);
type StoredAccount={pubkey:string;isSigner:boolean;isWritable:boolean};

/**
 * The `build` of Byte's `ManagedIntents`: one PlaceBetToken for an open Byte market, within Byte's limits, on the option the
 * wallet already backs and with the next nonce. Plot stops 15 s before its close even if Byte's window is still open.
 */
export function buildBytePlaceBet(d:{database:Database;sponsorPool:Pool;partner:BytePartnerClient;connection:Pick<Connection,'getAccountInfo'|'getMinimumBalanceForRentExemption'>;now?:()=>number}):SponsorDependencies['build']{
  const {database,sponsorPool,partner,connection}=d,now=d.now??Date.now;
  return async request=>{
    const {wallet,parameters}=bytePlaceBetRequest.parse({wallet:request.wallet,operation:request.operation,parameters:request.parameters});
    const {rows}=await database.query<{broadcaster:string;prediction:string;outcomes:string[];provider_market_id:string}>(
      `SELECT broadcaster,prediction,outcomes,provider_market_id FROM plot_private.plot_twitch_markets
       WHERE namespace=$1 AND provider_id=$2 AND phase='open' AND closes_at>now()+interval '15 seconds' AND provider_market_id IS NOT NULL`,
      [database.namespace,BYTE_PROVIDER_ID]);
    const row=rows.find(entry=>twitchMarketHash(entry.broadcaster,entry.prediction)===parameters.marketIdentity);
    if(!row)throw closed();
    let market:ByteMarket,config:ByteConfig;
    try{market=await partner.market(row.provider_market_id);}catch{throw unavailable();}
    if(market.status!=='open'||market.closeMs<=now()+CLOSE_MARGIN_MS)throw closed();
    try{config=await partner.config();}
    catch(error){
      if(error instanceof ByteError&&error.kind==='mismatch')throw new ProviderError('Byte bets are paused.',503);
      throw unavailable();
    }
    const stake=BigInt(parameters.amount),left=config.maxPool>market.total?config.maxPool-market.total:0n;
    if(stake<BYTE_MIN_BET)throw new ProviderError(`Minimum bet is ${usdc(BYTE_MIN_BET)} USDC.`,422,'below_min');
    if(stake>config.maxBet)throw new ProviderError(`Maximum bet is ${usdc(config.maxBet)} USDC.`,422,'above_max');
    if(stake>left)throw new ProviderError(`This market can take up to ${usdc(left)} USDC more.`,422,'pool_full');
    if(parameters.option>=row.outcomes.length||parameters.option>=market.pools.length)throw new ProviderError('Invalid option',422);

    // Bets Plot verified for this wallet in this market: one option per market, and the nonce is the next one.
    const placed=await sponsorPool.query<{program_id:string;instruction:string;accounts:StoredAccount[]}>(
      `SELECT program_id,instruction,accounts FROM plot_managed_intents WHERE wallet=$1 AND program_id=$2 AND operation='place_prediction'
       AND status IN ('submitted','confirmed') AND accounts->0->>'pubkey'=$3`,[wallet,BYTE_PROGRAM,market.chain.market]);
    const bets=placed.rows.map(entry=>decodePlaceBetToken({programId:entry.program_id,accounts:entry.accounts,data:entry.instruction}));
    if(bets.some(bet=>bet.option!==parameters.option))throw new ProviderError('You already bet on another option in this market.',409,'option_conflict');
    const nonce=BigInt(parameters.sequence);
    if(nonce!==BigInt(bets.length)||await connection.getAccountInfo(new PublicKey(betAddress(market.chain.market,wallet,nonce)),'confirmed'))
      throw new ProviderError('Your bets changed. Refresh and try again.',409,'stale_sequence');

    const ix=buildPlaceBetToken({market:market.chain.market,bettor:wallet,option:parameters.option,amount:stake,nonce,minWeight:market.weightNow??0n});
    return {transaction:new Transaction().add(ix),lastValidBlockHeight:0,newAccounts:1,rentLamports:BigInt(await connection.getMinimumBalanceForRentExemption(BET_ACCOUNT_SIZE))};
  };
}
