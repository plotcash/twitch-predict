import bs58 from 'bs58';
import {PublicKey,SendTransactionError,Transaction,type Connection} from '@solana/web3.js';
import type {Pool} from 'pg';
import {z} from 'zod';
import type {Accounts} from '../../cloud/accounts.js';
import {marketFact,type Analytics} from '../../cloud/analytics.js';
import type {Database} from '../../cloud/database.js';
import {twitchMarketHash} from '../../cloud/plot/identity.js';
import {ManagedIntents,verifyManagedIntent,type ManagedIntentRecovery} from '../../cloud/plot/managed-intents.js';
import type {SponsorDependencies} from '../../plot/sponsor.js';
import {decimalAmount} from '../amount.js';
import {ProviderError,type IncentiveCapability,type IncentiveQuote,type IncentiveRegistration,type MarketActor} from '../provider.js';
import {recoverIntentOwner} from '../solana-provider.js';
import {BYTE_ESCROW,buildByteIncentiveTransfer} from './incentive.js';
import {takesIncentives} from './lifecycle.js';
import {ByteError,type ByteIncentiveQuote,type ByteMarket,type BytePartnerClient} from './partner-client.js';
import {BYTE_PROVIDER_ID,BYTE_TOKEN_PROGRAM,BYTE_USDC_DECIMALS,associatedTokenAddress} from './program.js';

const amount=z.string().regex(/^[0-9]{1,20}$/).refine(value=>BigInt(value)<=0xffffffffffffffffn);
/** A bounty on one option of a Byte market, in USDC base units. */
export const byteIncentiveRequest=z.object({wallet:z.string(),operation:z.literal('add_incentive'),parameters:z.object({
  marketIdentity:z.string().regex(/^[a-f0-9]{64}$/),option:z.number().int().min(0).max(5),amount:amount.refine(value=>BigInt(value)>0n),
}).strict()}).strict();

/** Plot stops 15 s before the close, as for bets. */
const CLOSE_MARGIN_MS=15_000;
/** The intent lives 2 min and the wallet still has to sign: Byte's deadline must leave that and some slack. */
const INTENT_LIFETIME_MS=120_000,DEADLINE_MARGIN_MS=135_000;
const MAX_ATTEMPTS=10,BATCH=20;
/** A blockhash lasts about a minute and the wallet got it before the intent expired; this leaves room for slow slots. */
const ABANDONED_AFTER='3 minutes';
/** What `verifyManagedIntent` says about a transfer that has not confirmed yet (or landed with an error). */
const UNCONFIRMED='The transaction is not confirmed.';
/** What proves a confirmed transaction is not this bounty, or that its signature belongs to another intent: never retried. */
const REFUSALS=new Set(['The transaction is outside its validity window.','The wallet did not sign the transaction.','The transaction did not run the expected instruction.',
  'The arguments do not match.','The accounts do not match.','Signature already used','Intent already submitted','Invalid signature']);
const message=(error:unknown)=>error instanceof Error?error.message:'';

const usdc=(units:bigint)=>decimalAmount(units,BYTE_USDC_DECIMALS);
const closed=()=>new ProviderError('This market is closed.',409,'market_closed');
const unavailable=()=>new ProviderError('Byte is unavailable. Nothing was charged.',503,'byte_unavailable');
const paused=()=>new ProviderError('Bounties are paused. Nothing was charged.',503,'incentives_paused');
const windowClosed=()=>new ProviderError('Bounties are closed for this market.',409,'incentives_closed');
const notBackable=()=>new ProviderError('This option does not take bounties.',422,'not_backable');

type Deps={database:Database;sponsorPool:Pool;partner:BytePartnerClient;connection:Connection;now?:()=>number};
type MarketRow={broadcaster:string;prediction:string;outcomes:string[];provider_market_id:string;backed_outcome:string|null};
type StoredAccount={pubkey:string;isSigner:boolean;isWritable:boolean};

const OPEN_MARKETS=`SELECT broadcaster,prediction,outcomes,provider_market_id,backed_outcome FROM plot_private.plot_twitch_markets
  WHERE namespace=$1 AND provider_id=$2 AND phase='open' AND closes_at>now()+interval '15 seconds' AND provider_market_id IS NOT NULL`;

/** The Byte side of an open Plot market: still open on Byte and more than 15 s from its close. */
async function openOnByte(partner:BytePartnerClient,row:MarketRow,now:()=>number):Promise<ByteMarket|null>{
  let market:ByteMarket;
  try{market=await partner.market(row.provider_market_id);}catch{throw unavailable();}
  return market.status==='open'&&market.closeMs>now()+CLOSE_MARGIN_MS?market:null;
}
async function byteQuote(partner:BytePartnerClient,pm:string,option:number):Promise<ByteIncentiveQuote>{
  try{return await partner.incentiveQuote(pm,option);}catch{throw unavailable();}
}
/** Index of the backable option, or -1 when the market has none. */
const backedIndex=(row:MarketRow)=>row.backed_outcome===null?-1:row.outcomes.indexOf(row.backed_outcome);

/**
 * The `build` of Byte bounties' `ManagedIntents`: one USDC transferChecked from the wallet to Byte's escrow, on the backable
 * option of an open Byte market, within the window Byte quotes. The escrow is Plot's constant; Byte reporting another pauses.
 */
export function buildByteIncentive(d:Deps):SponsorDependencies['build']{
  const {database,partner,connection}=d,now=d.now??Date.now;
  return async request=>{
    const {wallet,parameters}=byteIncentiveRequest.parse({wallet:request.wallet,operation:request.operation,parameters:request.parameters});
    const {rows}=await database.query<MarketRow>(OPEN_MARKETS,[database.namespace,BYTE_PROVIDER_ID]);
    const row=rows.find(entry=>twitchMarketHash(entry.broadcaster,entry.prediction)===parameters.marketIdentity);
    if(!row||!await openOnByte(partner,row,now))throw closed();
    const option=backedIndex(row);
    if(option<0||parameters.option!==option)throw notBackable();
    let escrow:string|null;
    try{escrow=(await partner.config()).escrow;}
    catch(error){
      if(error instanceof ByteError&&error.kind==='mismatch')throw paused();
      throw unavailable();
    }
    if(escrow!==BYTE_ESCROW||!await connection.getAccountInfo(new PublicKey(associatedTokenAddress(BYTE_ESCROW)),'confirmed'))throw paused();
    const quote=await byteQuote(partner,row.provider_market_id,option);
    if(!quote.open||quote.deadline<=now()+DEADLINE_MARGIN_MS)throw windowClosed();
    const units=BigInt(parameters.amount),max=quote.max??quote.room;
    if(units<quote.min)throw new ProviderError(`Minimum bounty is ${usdc(quote.min)} USDC.`,422,'below_min');
    if(units>max)throw new ProviderError(`Maximum bounty is ${usdc(max)} USDC.`,422,'above_max');
    return {transaction:new Transaction().add(buildByteIncentiveTransfer({wallet,units})),lastValidBlockHeight:0,newAccounts:0,rentLamports:0n};
  };
}

/**
 * Bounties viewers add to Byte markets. The wallet signs the transfer; Plot verifies it on-chain, then registers it with Byte
 * using the partner key (`plot_byte_incentives`), retrying ambiguous answers and alerting the operator on a rejection.
 */
export function byteIncentives(d:Deps&{accounts:Accounts;analytics?:Analytics;recovery?:ManagedIntentRecovery}):IncentiveCapability{
  const {database,sponsorPool,partner,connection,accounts,analytics}=d,now=d.now??Date.now;
  const managed=new ManagedIntents(sponsorPool,buildByteIncentive(d),connection,new PublicKey(BYTE_TOKEN_PROGRAM),INTENT_LIFETIME_MS,undefined,d.recovery);

  const requireWallet=async(actor:MarketActor)=>{if(!actor.wallet||!await accounts.ownsWallet(actor.id,actor.wallet))throw new ProviderError('Wallet no longer linked',403);return actor.wallet;};
  type Intent={id:string;user_id:string;wallet:string;status:string;signature:string|null;program_id:string;instruction:string;accounts:StoredAccount[];
    created_at:Date;expires_at:Date;open:boolean;stale:boolean;registration:IncentiveRegistration;
    /** A signature the wallet produced that is not verified yet (see `remember`). */
    candidate:string|null};
  const findIntent=async(id:string)=>(await sponsorPool.query<Intent>(
    `SELECT i.id,i.user_id,i.wallet,i.status,i.signature,i.program_id,i.instruction,i.accounts,i.created_at,i.expires_at,i.expires_at>now() AS open,
      i.expires_at<now()-interval '${ABANDONED_AFTER}' AS stale,b.status AS registration,b.candidate_signature AS candidate
      FROM plot_managed_intents i JOIN plot_byte_incentives b ON b.intent_id=i.id
      WHERE i.id=$1 AND i.program_id=$2 AND i.operation='add_incentive'`,[id,BYTE_TOKEN_PROGRAM])).rows[0]??null;
  /** Only bounty intents of this wallet; bets share the table. */
  const ownIncentive=async(wallet:string,rawId:unknown)=>{
    const intent=await findIntent(z.string().uuid().parse(rawId));
    if(!intent||intent.wallet!==wallet)throw new ProviderError('Intent not found',404);
    return intent;
  };
  const registration=async(id:string)=>(await sponsorPool.query<{status:IncentiveRegistration}>('SELECT status FROM plot_byte_incentives WHERE intent_id=$1',[id])).rows[0].status;
  const proof=(intent:Intent)=>({programId:intent.program_id,data:intent.instruction,wallet:intent.wallet,
    accounts:intent.accounts.map(account=>({pubkey:account.pubkey,isSigner:account.isSigner})),createdAt:new Date(intent.created_at).getTime(),expiresAt:new Date(intent.expires_at).getTime()});

  /**
   * A signature the wallet produced for an unverified bounty: the one the server broadcast, or one the client submitted
   * before it confirmed. Kept so the worker verifies it on-chain even if the client never comes back; it proves nothing.
   * The first one stays until it is dropped: another one never replaces it. Whether this one is the one kept.
   */
  const remember=async(id:string,signature:string)=>!!(await sponsorPool.query(
    "UPDATE plot_byte_incentives SET candidate_signature=$2 WHERE intent_id=$1 AND status='prepared' AND (candidate_signature IS NULL OR candidate_signature=$2)",[id,signature])).rowCount;
  const forget=(id:string,signature:string)=>sponsorPool.query('UPDATE plot_byte_incentives SET candidate_signature=NULL WHERE intent_id=$1 AND candidate_signature=$2',[id,signature]);

  /** An unsigned bounty whose blockhash can no longer land, and whose signatures the network never saw, failed. */
  const abandoned=async(intent:Intent,signature:string)=>{
    if(intent.status==='failed'&&!intent.signature)return true;
    if(intent.status!=='prepared'||intent.signature||!intent.stale)return false;
    // Neither this signature nor the one kept for the bounty (a broadcast) reached the network.
    const signatures=[...new Set([signature,intent.candidate].filter((value):value is string=>!!value))];
    const {value}=await connection.getSignatureStatuses(signatures,{searchTransactionHistory:true});
    if(value.some(Boolean))return false;
    const {rowCount}=await sponsorPool.query("UPDATE plot_managed_intents SET status='failed' WHERE id=$1 AND status='prepared' AND signature IS NULL",[intent.id]);
    return !!rowCount;
  };
  /** A signed bounty that landed with an error charged nothing and can never land again: it fails with its signature. */
  const failedOnChain=async(intent:Intent,signature:string)=>{
    if(intent.status==='failed')return intent.signature===signature;
    if(intent.status!=='prepared'||intent.signature)return false;
    const tx=await connection.getTransaction(signature,{commitment:'confirmed',maxSupportedTransactionVersion:0});
    if(!tx?.meta?.err)return false;
    try{verifyManagedIntent({...tx,meta:{...tx.meta,err:null}},proof(intent));}catch{return false;}
    await sponsorPool.query(`UPDATE plot_managed_intents SET status='failed',signature=$2 WHERE id=$1 AND status='prepared' AND signature IS NULL
      AND NOT EXISTS (SELECT 1 FROM plot_managed_intents WHERE signature=$2)`,[intent.id,signature]);
    const {rows}=await sponsorPool.query<{status:string;signature:string|null}>('SELECT status,signature FROM plot_managed_intents WHERE id=$1',[intent.id]);
    return rows[0]?.status==='failed'&&rows[0].signature===signature;
  };
  /** CA-12: bytes the wallet signed as fee payer, carrying exactly the prepared transfer and nothing else. */
  const broadcast=async(wallet:string,intent:Intent,raw:string)=>{
    if(intent.status!=='prepared'||!intent.open)throw new ProviderError('This bounty expired. Nothing was charged.',409);
    const invalid=()=>new ProviderError('The signed transaction does not match the prepared bounty.',422);
    let tx:Transaction;
    try{tx=Transaction.from(Buffer.from(raw,'base64'));}catch{throw invalid();}
    if(!tx.verifySignatures()||tx.feePayer?.toBase58()!==wallet||tx.instructions.length!==1)throw invalid();
    const [ix]=tx.instructions;
    const same=ix.programId.toBase58()===intent.program_id&&ix.data.toString('base64')===intent.instruction&&ix.keys.length===intent.accounts.length
      // The wallet signs as fee payer, which makes it writable in the message; no other flag may differ.
      &&ix.keys.every((key,i)=>key.pubkey.toBase58()===intent.accounts[i].pubkey&&key.isSigner===intent.accounts[i].isSigner
        &&(key.isWritable===intent.accounts[i].isWritable||intent.accounts[i].pubkey===wallet));
    if(!same)throw invalid();
    const signature=bs58.encode(tx.signature!);
    // Kept before sending: if the answer is lost or the submit arrives before it confirms, the worker still registers it.
    // Another signature already kept may still land: this one is never sent.
    if(!await remember(intent.id,signature))throw new ProviderError('Another transaction for this bounty is still confirming.',409);
    try{return {signature:await connection.sendRawTransaction(tx.serialize(),{preflightCommitment:'confirmed'})};}
    catch(error){
      if(!(error instanceof SendTransactionError))throw error;
      const {value:[status]}=await connection.getSignatureStatuses([signature],{searchTransactionHistory:true});
      if(status)return {signature};
      await forget(intent.id,signature);
      throw new ProviderError('The network rejected this bounty. Nothing was charged.',422,'preflight_rejected');
    }
  };

  // The operator sees which market and intent need a manual refund; never the key nor Byte's response.
  const alert=(row:{broadcaster:string;prediction:string;pm:string;intent_id:string},reason:string)=>{
    console.error(JSON.stringify({event:'byte_incentive_rejected',broadcaster:row.broadcaster,prediction:row.prediction,pm:row.pm,intent:row.intent_id,reason}));
    analytics?.fact('incentive_rejected',marketFact(row));
  };
  /**
   * A kept signature the network saw landing with an error that never verifies as this bounty failing (outside the window)
   * once its blockhash can no longer land anything: final, and the operator checks it by hand. One that landed without an
   * error may have moved USDC (a lagging RPC returns no transaction yet): it stays prepared and is verified again.
   */
  const unverifiable=async(intent:Intent,signature:string)=>{
    if(!intent.stale)return;
    const {value:[seen]}=await connection.getSignatureStatuses([signature],{searchTransactionHistory:true});
    if(!seen||seen.err===null)return;
    const {rows:[row]}=await sponsorPool.query<{intent_id:string;broadcaster:string;prediction:string;pm:string}>(
      `UPDATE plot_byte_incentives SET status='rejected',last_error='unverifiable' WHERE intent_id=$1 AND status='prepared' AND candidate_signature=$2
        RETURNING intent_id,broadcaster,prediction,pm`,[intent.id,signature]);
    if(row)alert(row,'unverifiable');
  };
  /** A verified transfer waits for its registration with Byte. */
  const toPending=(id:string,signature:string)=>sponsorPool.query(
    "UPDATE plot_byte_incentives SET status='pending',signature=$2,candidate_signature=NULL,next_attempt_at=$3 WHERE intent_id=$1 AND status='prepared'",[id,signature,new Date(now())]);
  /**
   * One registration attempt, when it is due. The lease is `next_attempt_at` (no lock held during HTTP): a concurrent call finds
   * nothing due. Byte dedupes by the idempotency key (the intent id) and the signature.
   */
  const registerOne=async(id:string):Promise<IncentiveRegistration>=>{
    const at=new Date(now());
    const {rows:[row]}=await sponsorPool.query<{intent_id:string;broadcaster:string;prediction:string;pm:string;option:number;signature:string;attempts:number}>(
      `UPDATE plot_byte_incentives SET attempts=attempts+1,next_attempt_at=$2::timestamptz+LEAST(30*2^attempts,3600)*interval '1 second'
        WHERE intent_id=$1 AND status='pending' AND next_attempt_at<=$2 RETURNING intent_id,broadcaster,prediction,pm,option,signature,attempts`,[id,at]);
    if(row){
      try{
        await partner.addIncentive(row.pm,{option:row.option,tx:row.signature},{idempotencyKey:row.intent_id});
        await sponsorPool.query("UPDATE plot_byte_incentives SET status='registered',registered_at=$2,last_error=NULL WHERE intent_id=$1 AND status='pending'",[id,at]);
      }catch(error){
        const byte=error instanceof ByteError?error:null;
        const reason=byte?.kind==='rejected'?'http_4xx':row.attempts>=MAX_ATTEMPTS?'attempts_exhausted':null;
        if(reason){
          const {rowCount}=await sponsorPool.query("UPDATE plot_byte_incentives SET status='rejected',last_error=$2 WHERE intent_id=$1 AND status='pending'",[id,reason]);
          if(rowCount)alert(row,reason);
        }else await sponsorPool.query('UPDATE plot_byte_incentives SET last_error=$2 WHERE intent_id=$1',[id,byte?.status?'http_5xx':'timeout']);
      }
    }
    return registration(id);
  };

  /**
   * What a signature proves for a bounty: it failed (never landed, or landed with an error), or the transfer is verified
   * on-chain against the intent and waits for its registration. One not confirmed yet is kept for the worker, and refused.
   */
  const settle=async(intent:Intent,signature:string):Promise<{signature:string|null;status:string}>=>{
    if(await abandoned(intent,signature))return {signature:null,status:'failed'};
    if(await failedOnChain(intent,signature))return {signature,status:'failed'};
    const submitted=await managed.submit(intent.user_id,intent.id,signature).catch(async(error:unknown)=>{
      if(message(error)===UNCONFIRMED)await remember(intent.id,signature);
      throw error;
    });
    await toPending(intent.id,submitted.signature);
    return submitted;
  };
  /**
   * A kept signature: registered once verified, the bounty failed, dropped once it proves to be another transfer, or
   * rejected once it can never verify.
   */
  const settleKept=async(intent:Intent)=>{
    const signature=intent.candidate;
    if(!signature||intent.status!=='prepared'||intent.signature||intent.registration!=='prepared')return;
    try{if((await settle(intent,signature)).status!=='failed')await registerOne(intent.id);}
    catch(error){
      // Not confirmed yet, or the RPC failed: the next turn checks it again, until its window is long gone.
      if(REFUSALS.has(message(error)))await forget(intent.id,signature);
      else if(message(error)===UNCONFIRMED)await unverifiable(intent,signature);
    }
  };

  return {
    // Same rule as the market's creation: an operator market or an off-curve (Crossmint) wallet gets no incentiveWallet.
    accepts:market=>!market.operatorManaged&&takesIncentives(market.wallet),
    async quote(_actor,market,outcomeId):Promise<IncentiveQuote>{
      const shut={outcomeId,open:false,minUnits:'0',maxUnits:'0',deadline:new Date(now()).toISOString()};
      const {rows:[row]}=await database.query<MarketRow>(`${OPEN_MARKETS} AND broadcaster=$3 AND prediction=$4`,[database.namespace,BYTE_PROVIDER_ID,market.broadcaster,market.prediction]);
      if(!row||row.backed_outcome!==outcomeId)return shut;
      const option=backedIndex(row);
      if(option<0||!await openOnByte(partner,row,now))return shut;
      const quote=await byteQuote(partner,row.provider_market_id,option);
      return {outcomeId,open:quote.open&&quote.deadline>now()+DEADLINE_MARGIN_MS,minUnits:quote.min.toString(),maxUnits:(quote.max??quote.room).toString(),deadline:new Date(quote.deadline).toISOString()};
    },
    async invoke(action,actor,input){
      const wallet=await requireWallet(actor),body=input.body;
      if(action==='incentive.prepare'){
        if(actor.isStreamer)throw new ProviderError('Streamer accounts cannot add bounties',403);
        const parsed=byteIncentiveRequest.parse(body);
        if(parsed.wallet!==wallet)throw new ProviderError('Wallet mismatch',403);
        const key=z.string().min(1).max(128).parse(input.key),previous=await recoverIntentOwner(sponsorPool,'plot_managed_intents',wallet,{key});
        const intent=await managed.prepare({userId:previous?.user_id??actor.id,idempotencyKey:key,...parsed}).catch((error:unknown)=>{
          if(error instanceof Error&&error.message==='Idempotency conflict')throw new ProviderError('This key was used for another request.',409,'idempotency_conflict');
          throw error;
        });
        // The intent exists, so its market does: found again without the open checks for a replay after the close.
        const {rows}=await database.query<MarketRow>('SELECT broadcaster,prediction,provider_market_id FROM plot_private.plot_twitch_markets WHERE namespace=$1 AND provider_id=$2 AND provider_market_id IS NOT NULL',
          [database.namespace,BYTE_PROVIDER_ID]);
        const row=rows.find(entry=>twitchMarketHash(entry.broadcaster,entry.prediction)===parsed.parameters.marketIdentity);
        if(!row)throw closed();
        await sponsorPool.query(`INSERT INTO plot_byte_incentives(intent_id,broadcaster,prediction,pm,option,units,wallet) VALUES($1,$2,$3,$4,$5,$6,$7)
          ON CONFLICT (intent_id) DO NOTHING`,[intent.id,row.broadcaster,row.prediction,row.provider_market_id,parsed.parameters.option,parsed.parameters.amount,wallet]);
        return intent;
      }
      const intent=await ownIncentive(wallet,input.id);
      if(action==='incentive.get')return {...await managed.getIntent(intent.user_id,intent.id),registration:intent.registration};
      if(action==='incentive.broadcast')return broadcast(wallet,intent,z.string().min(1).max(2000).parse(body.transaction));
      if(action==='incentive.reconcile'){
        await settleKept(intent);
        const reconciled=await managed.reconcile(intent.user_id,intent.id);
        if((reconciled.status==='submitted'||reconciled.status==='confirmed')&&reconciled.signature){await toPending(intent.id,reconciled.signature);await registerOne(intent.id);}
        return {...await managed.getIntent(intent.user_id,intent.id),registration:await registration(intent.id)};
      }
      if(action!=='incentive.submit')throw new ProviderError('Not supported by this provider',404);
      const signature=z.string().min(64).max(90).parse(body.signature);
      const settled=await settle(intent,signature);
      return {...settled,registration:settled.status==='failed'?intent.registration:await registerOne(intent.id)};
    },
    /**
     * Registers what is due, oldest first; also bounties that reached the chain another way (Crossmint recovery, a reconcile),
     * and verifies the signatures kept for bounties nobody submitted successfully (a lost answer, a submit before confirming).
     */
    async registerPending(canRun){
      const {rows}=await sponsorPool.query<{intent_id:string;status:string;signature:string|null}>(
        `SELECT b.intent_id,b.status,i.signature FROM plot_byte_incentives b JOIN plot_managed_intents i ON i.id=b.intent_id
          WHERE (b.status='prepared' AND i.status IN ('submitted','confirmed') AND i.signature IS NOT NULL) OR (b.status='pending' AND b.next_attempt_at<=$1)
            OR (b.status='prepared' AND i.status='prepared' AND i.signature IS NULL AND b.candidate_signature IS NOT NULL)
          ORDER BY b.created_at LIMIT ${BATCH}`,[new Date(now())]);
      for(const row of rows){
        if(!await canRun())return;
        if(row.status==='prepared'&&!row.signature){const intent=await findIntent(row.intent_id);if(intent)await settleKept(intent);continue;}
        if(row.status==='prepared')await toPending(row.intent_id,row.signature!);
        await registerOne(row.intent_id);
      }
    },
  };
}
