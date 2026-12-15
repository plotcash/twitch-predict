import {createHash} from 'node:crypto';
import bs58 from 'bs58';
import {PublicKey,SendTransactionError,Transaction,type Connection,type Keypair,type TokenBalance} from '@solana/web3.js';
import type {Pool} from 'pg';
import {z} from 'zod';
import {Accounts} from '../cloud/accounts.js';
import {marketFact,type Analytics} from '../cloud/analytics.js';
import type {Database} from '../cloud/database.js';
import {twitchMarketHash} from '../cloud/plot/identity.js';
import {ManagedIntents,verifyManagedIntent,type ManagedIntentRecovery,type ManagedRentFunding} from '../cloud/plot/managed-intents.js';
import {usdcBalanceUnits} from '../cloud/plot/onramp.js';
import type {PlotAccount} from '../plot/plot-account-client.js';
import {buildBytePlaceBet,bytePlaceBetRequest} from './byte/bet-builder.js';
import {byteIncentives} from './byte/incentives.js';
import {byteLifecycle,bytePhase,observedPools,type ByteLifecycleDeps} from './byte/lifecycle.js';
import {ByteError,BytePartnerClient,type ByteMarket} from './byte/partner-client.js';
import {bytePayout} from './byte/payout.js';
import {BYTE_MIN_BET,BYTE_PROGRAM,BYTE_PROVIDER_ID,BYTE_USDC_DECIMALS,BYTE_USDC_MINT,DEVNET_GENESIS,decodePlaceBetToken,type PlaceBet} from './byte/program.js';
import {ProviderError,type MarketActor,type MarketProvider,type MarketReference,type MarketView,type MarketViewRead,type ProviderAction} from './provider.js';
import {recoverIntentOwner} from './solana-provider.js';

/** What Byte borrows from the PLOT runtime: the devnet RPC, the sponsor database and its rent and recovery settings. */
export type ByteRuntime={connection:Connection;sponsorPool:Pool;rentFunding:ManagedRentFunding;managedRecovery?:ManagedIntentRecovery;sponsor:Keypair;genesis:string};
type StoredAccount={pubkey:string;isSigner:boolean;isWritable:boolean};
/** `at`: when Plot prepared it (sponsor database clock). */
type Bet={status:string;bet:PlaceBet;address:string;at:number};
type Position=PlotAccount['positions'][number];

const notFound=()=>new ProviderError('Not supported by this provider',404);
/** A Byte read that failed is not repeated for this long, so a market Byte does not serve does not slow every account read. */
const FAILED_READ_MS=30_000;
/** How long a batched market read waits for Byte when the caller sets no limit; below the refresher's 5 s. */
const BYTE_VIEWS_MS=3_000;
/** Submitted bets an account read reconciles, newest first; the worker confirms the rest. */
const RECONCILE_PER_READ=3;
/** Time an account read waits for those reconciliations; below the 5 s poll and BYTE_VIEWS_MS. */
const RECONCILE_READ_MS=1_500;
/** Clock difference tolerated between the sponsor database (bets) and the app database (markets). */
const CLOCK_SKEW_MS=60_000;
/** A blockhash lasts 150 blocks (about a minute) and the wallet got it before the intent expired; this leaves room for slow slots. */
const ABANDONED_AFTER='3 minutes';
/** How often a live market whose Byte pool misses Plot's confirmed bets is checked and synced again. */
const RESYNC_MS=30_000;
/** Most `chain-sync` calls one reconciler cycle sends, so a large market never holds the worker for long. */
export const RESYNC_WALLETS_PER_CYCLE=10;
/** How long a market view keeps the market account it read from the RPC. */
const RPC_VIEW_CACHE_MS=3_000;
const INTENT_ACTIONS:readonly ProviderAction[]=['intent.prepare','intent.get','intent.recover','intent.reconcile','intent.submit','intent.broadcast'];
/** Each Byte bet opens its own `bet` account, so its rent top-up is scoped to the market and the nonce. */
const rentScope=(parameters:unknown)=>{
  const {marketIdentity,sequence}=bytePlaceBetRequest.shape.parameters.parse(parameters);
  return createHash('sha256').update(`${marketIdentity}:${sequence}`).digest('hex');
};

/**
 * USDC markets on Byte's devnet program. Plot creates, resolves and voids them through the partner API; positions are the
 * bets Plot verified on-chain, and delivery is observed from the closed `bet` accounts. Building it makes no network call.
 */
export function createByteUsdcProvider(d:{database:Database;key:string;runtime:ByteRuntime;env:NodeJS.ProcessEnv;analytics?:Analytics;fetch?:typeof fetch;now?:()=>number}):MarketProvider{
  const {database,runtime,analytics}=d,{connection,sponsorPool}=runtime;
  if(runtime.genesis!==DEVNET_GENESIS)throw new Error('byte-usdc-devnet requires Solana devnet');
  const partner=new BytePartnerClient({key:d.key,base:d.env.BYTE_BASE_URL||undefined,fetch:d.fetch,now:d.now});
  // The operator sees which market needs attention and Byte's market id (`pm_…`, for byte-ambiguous.ts); never the key nor Byte's response.
  const alert:ByteLifecycleDeps['alert']=async(event,m)=>{
    const pm=m.detail&&/^pm_[A-Za-z0-9_-]{1,100}$/.test(m.detail)?m.detail:undefined;
    console.error(JSON.stringify({event:`byte_${event}`,broadcaster:m.broadcaster,prediction:m.prediction,...(pm?{pm}:{}),
      ...(m.reason?{reason:m.reason}:{}),...(m.status===undefined?{}:{status:m.status})}));
    if(event==='create_ambiguous')analytics?.fact('market_create_ambiguous',marketFact(m));
    // A market account whose layout no longer decodes is also visible in /api/health, not only in the log.
    if(event==='account_undecodable'){
      try{await database.healthAlert('byte_account','account_undecodable');}catch{/* The log line above still stands. */}
    }
  };
  // Fallback claim after Byte's grace period: the sponsor only pays fees; funds go to each bet's bettor.
  const payout=bytePayout({database,sponsorPool,connection,sponsor:runtime.sponsor,binding:(broadcaster,prediction)=>lifecycle.binding(broadcaster,prediction),alert,now:d.now});
  const lifecycle=byteLifecycle({database,partner,connection,alert,now:d.now,payout});
  const accounts=new Accounts(database);
  const managed=new ManagedIntents(sponsorPool,buildBytePlaceBet({database,sponsorPool,partner,connection,now:d.now}),connection,new PublicKey(BYTE_PROGRAM),
    undefined,runtime.rentFunding,runtime.managedRecovery,rentScope);
  // A reconciliation outlives the read that waited for it: a later read or the worker reuses the one still running for that intent.
  const reconciling=new Map<string,ReturnType<ManagedIntents['reconcile']>>();
  const reconcile=(userId:string,id:string)=>{
    const running=reconciling.get(id);
    if(running)return running;
    const work=managed.reconcile(userId,id).finally(()=>reconciling.delete(id));
    reconciling.set(id,work);
    return work;
  };

  const bets=async(wallet:string):Promise<Bet[]>=>{
    const {rows}=await sponsorPool.query<{id:string;user_id:string;status:string;signature:string|null;program_id:string;instruction:string;accounts:StoredAccount[];created_at:Date}>(
      "SELECT id,user_id,status,signature,program_id,instruction,accounts,created_at FROM plot_managed_intents WHERE wallet=$1 AND program_id=$2 AND operation='place_prediction' AND status IN ('submitted','confirmed')",
      [wallet,BYTE_PROGRAM]);
    // The client that submitted a bet may never come back to reconcile it (another device, storage cleared). The read
    // reconciles only the newest few and waits a bounded time; a late one still confirms the bet, for the next read.
    const pending=rows.filter(row=>row.status==='submitted'&&row.signature).sort((a,b)=>new Date(b.created_at).getTime()-new Date(a.created_at).getTime()).slice(0,RECONCILE_PER_READ);
    if(pending.length){
      const settled=new Map<string,string>();let timer:ReturnType<typeof setTimeout>|undefined;
      await Promise.race([
        Promise.all(pending.map(async row=>{settled.set(row.id,(await reconcile(row.user_id,row.id).catch(()=>row)).status);})),
        new Promise<void>(resolve=>{timer=setTimeout(resolve,RECONCILE_READ_MS);}),
      ]);
      clearTimeout(timer);
      const arrived=new Map(settled);
      for(const row of rows)row.status=arrived.get(row.id)??row.status;
    }
    return rows.filter(row=>row.status==='submitted'||row.status==='confirmed').map(row=>{
      const bet=decodePlaceBetToken({programId:row.program_id,accounts:row.accounts,data:row.instruction});
      if(bet.bettor!==wallet)throw new Error('Byte intent of another wallet');
      return {status:row.status,bet,address:row.accounts[4].pubkey,at:new Date(row.created_at).getTime()};
    });
  };

  // A closed `bet` stays closed: the transaction that closed it and the USDC it paid the bettor are kept per address.
  const received=new Map<string,{signature:string;amount:bigint}>();
  type Delivery={closed:false}|{closed:true;paid:{signature:string;amount:bigint}|null};
  const delivery=async({bet,address}:Bet):Promise<Delivery>=>{
    const known=received.get(address);
    if(known)return {closed:true,paid:known};
    if(await connection.getAccountInfo(new PublicKey(address),'confirmed'))return {closed:false};
    const [last]=await connection.getSignaturesForAddress(new PublicKey(address),{limit:1},'confirmed');
    const tx=last&&!last.err?await connection.getTransaction(last.signature,{commitment:'confirmed',maxSupportedTransactionVersion:0}):null;
    if(!tx?.meta||tx.meta.err)return {closed:true,paid:null};
    const usdc=(balances:TokenBalance[]|null|undefined)=>(balances??[]).filter(entry=>entry.owner===bet.bettor&&entry.mint===BYTE_USDC_MINT)
      .reduce((sum,entry)=>sum+BigInt(entry.uiTokenAmount.amount),0n);
    const amount=usdc(tx.meta.postTokenBalances)-usdc(tx.meta.preTokenBalances);
    if(amount<0n)return {closed:true,paid:null};
    const paid={signature:last.signature,amount};
    received.set(address,paid);
    return {closed:true,paid};
  };
  // A market Byte failed to answer for is skipped for a short while instead of being asked on every read.
  const failedReads=new Map<string,number>(),clock=d.now??Date.now;
  const fromByte=async<T>(pm:string,work:()=>Promise<T>):Promise<T>=>{
    const failed=failedReads.get(pm);
    if(failed!==undefined&&clock()-failed<FAILED_READ_MS)throw new Error('Byte market recently unavailable');
    try{const result=await work();failedReads.delete(pm);return result;}
    catch(error){failedReads.set(pm,clock());throw error;}
  };
  // Byte's market account never changes, so each market is asked for it once.
  const chainMarkets=new Map<string,string>();
  const chainOf=async(pm:string)=>{
    const known=chainMarkets.get(pm);
    if(known)return known;
    const account=(await fromByte(pm,()=>partner.market(pm))).chain.market;
    chainMarkets.set(pm,account);
    return account;
  };

  const position=async(broadcaster:string,prediction:string,byMarket:Map<string,Bet[]>):Promise<Position|null>=>{
    const bound=await lifecycle.binding(broadcaster,prediction),placed=bound&&byMarket.get(bound.market.chain.market);
    if(!bound||!placed?.length)return null;
    chainMarkets.set(bound.pm,bound.market.chain.market);
    const option=placed[0].bet.option,optionId=bound.outcomes[option];
    if(optionId===undefined||placed.some(entry=>entry.bet.option!==option))throw new Error('Invalid Byte position');
    // Phase and winner come from the Byte answer already read: a position never waits on the RPC.
    const stake=placed.reduce((sum,entry)=>sum+entry.bet.amount,0n),state={phase:bytePhase(bound.market,clock()),winner:bound.market.winner===null?undefined:bound.outcomes[bound.market.winner]};
    let payout:string|null=null,claimed=false;
    if(state.phase==='canceled'){
      payout=stake.toString();
      claimed=(await Promise.all(placed.map(delivery))).every(entry=>entry.closed);
    }else if(state.phase==='resolved'&&state.winner!==undefined){
      if(state.winner!==optionId){payout='0';claimed=true;}
      else{
        const observed=await Promise.all(placed.map(delivery)),paid=observed.flatMap(entry=>entry.closed&&entry.paid?[entry.paid]:[]);
        // One transaction may claim several of these bets: its USDC counts once.
        if(paid.length===observed.length){payout=[...new Map(paid.map(entry=>[entry.signature,entry.amount])).values()].reduce((sum,amount)=>sum+amount,0n).toString();claimed=true;}
      }
    }
    return {marketId:`${broadcaster}:${prediction}`,optionId,optionIndex:option,sequence:String(placed.length),stake:stake.toString(),payout,claimed,chainStatus:state.phase};
  };

  const requireWallet=async(actor:MarketActor)=>{if(!actor.wallet||!await accounts.ownsWallet(actor.id,actor.wallet))throw new ProviderError('Wallet no longer linked',403);return actor.wallet;};
  /** Only Byte intents of this wallet; PLOT intents share the table. */
  const ownIntent=async(wallet:string,rawId:unknown)=>{
    const id=z.string().uuid().parse(rawId);
    const {rows}=await sponsorPool.query<{id:string;user_id:string;status:string;signature:string|null;program_id:string;instruction:string;accounts:StoredAccount[];
      created_at:Date;expires_at:Date;open:boolean;stale:boolean}>(
      `SELECT id,user_id,status,signature,program_id,instruction,accounts,created_at,expires_at,expires_at>now() AS open,expires_at<now()-interval '${ABANDONED_AFTER}' AS stale
        FROM plot_managed_intents WHERE id=$1 AND wallet=$2 AND program_id=$3`,[id,wallet,BYTE_PROGRAM]);
    if(!rows[0])throw new ProviderError('Intent not found',404);
    return rows[0];
  };
  /**
   * F§2.3: an unsigned bet whose blockhash can no longer land, and whose `bet` account never saw a transaction, failed.
   * Otherwise a Phantom bet the server never broadcast would wait for a signature forever and block new bets.
   */
  const abandoned=async(intent:Awaited<ReturnType<typeof ownIntent>>)=>{
    if(intent.status==='failed'&&!intent.signature)return true;
    if(intent.status!=='prepared'||intent.signature||!intent.stale)return false;
    // A transaction that failed on-chain wrote nothing (an earlier bet at this nonce may have failed there).
    if((await connection.getSignaturesForAddress(new PublicKey(intent.accounts[4].pubkey),{limit:10},'confirmed')).some(entry=>!entry.err))return false;
    const {rowCount}=await sponsorPool.query("UPDATE plot_managed_intents SET status='failed' WHERE id=$1 AND status='prepared' AND signature IS NULL",[intent.id]);
    return !!rowCount;
  };
  /**
   * F§2.3: a signed bet that landed with an error (pool filled or window closed after preflight) charged nothing and can never
   * land again. It fails with its signature, so the client stops reconciling it and the viewer can bet again.
   */
  const failedOnChain=async(wallet:string,intent:Awaited<ReturnType<typeof ownIntent>>,signature:string)=>{
    if(intent.status==='failed')return intent.signature===signature;
    if(intent.status!=='prepared'||intent.signature)return false;
    const tx=await connection.getTransaction(signature,{commitment:'confirmed',maxSupportedTransactionVersion:0});
    if(!tx?.meta?.err)return false;
    // The same checks as a successful bet: signed by this wallet, within the intent's window, running exactly its instruction.
    try{
      verifyManagedIntent({...tx,meta:{...tx.meta,err:null}},{programId:intent.program_id,data:intent.instruction,wallet,
        accounts:intent.accounts.map(account=>({pubkey:account.pubkey,isSigner:account.isSigner})),createdAt:new Date(intent.created_at).getTime(),expiresAt:new Date(intent.expires_at).getTime()});
    }catch{return false;}
    // Another signature of this bet may have landed: then it is placed, never failed.
    if((await connection.getSignaturesForAddress(new PublicKey(intent.accounts[4].pubkey),{limit:10},'confirmed')).some(entry=>!entry.err))return false;
    await sponsorPool.query(`UPDATE plot_managed_intents SET status='failed',signature=$2 WHERE id=$1 AND status='prepared' AND signature IS NULL
      AND NOT EXISTS (SELECT 1 FROM plot_managed_intents WHERE signature=$2)`,[intent.id,signature]);
    const {rows}=await sponsorPool.query<{status:string;signature:string|null}>('SELECT status,signature FROM plot_managed_intents WHERE id=$1',[intent.id]);
    return rows[0]?.status==='failed'&&rows[0].signature===signature;
  };
  // Best effort: Byte indexes the bet sooner when told which market it landed in.
  const chainSync=async(account:string,wallet:string)=>{
    try{
      const {rows}=await database.query<{provider_market_id:string}>(
        "SELECT provider_market_id FROM plot_private.plot_twitch_markets WHERE namespace=$1 AND provider_id=$2 AND provider_market_id IS NOT NULL AND phase IN ('open','locked')",
        [database.namespace,BYTE_PROVIDER_ID]);
      const pms=rows.map(row=>row.provider_market_id);
      const pm=pms.find(id=>chainMarkets.get(id)===account)
        ??(await Promise.allSettled(pms.filter(id=>!chainMarkets.has(id)).map(async id=>await chainOf(id)===account?id:null)))
          .flatMap(entry=>entry.status==='fulfilled'&&entry.value?[entry.value]:[])[0];
      if(pm)await partner.chainSync(pm,wallet);
    }catch{/* The bet is already verified on-chain. */}
  };
  /**
   * #175: Byte counts a bet only once its index sees it, which can take minutes or never happen while its RPC is rate limited;
   * until then it takes no bounty on that option. A live market whose Byte pool on some option is below the stake Plot confirmed
   * there is told again about each wallet that bet on it, at most every RESYNC_MS.
   */
  const resynced=new Map<string,number>(),resyncCursor=new Map<string,number>();
  const resync=async(canRun:()=>Promise<boolean>)=>{
    const {rows}=await database.query<{provider_market_id:string}>(
      "SELECT provider_market_id FROM plot_private.plot_twitch_markets WHERE namespace=$1 AND provider_id=$2 AND provider_market_id IS NOT NULL AND chain_settled_at IS NULL AND phase IN ('open','locked')",
      [database.namespace,BYTE_PROVIDER_ID]);
    if(resynced.size>=1_000){resynced.clear();resyncCursor.clear();}
    let notified=0;
    for(const {provider_market_id:pm} of rows){
      if(notified>=RESYNC_WALLETS_PER_CYCLE)return;
      if(clock()-(resynced.get(pm)??-Infinity)<RESYNC_MS)continue;
      if(!await canRun())return;
      resynced.set(pm,clock());
      try{
        const market=await fromByte(pm,()=>partner.market(pm));
        if(market.status!=='open')continue;
        const {rows:placed}=await sponsorPool.query<{wallet:string;program_id:string;instruction:string;accounts:StoredAccount[]}>(
          "SELECT wallet,program_id,instruction,accounts FROM plot_managed_intents WHERE program_id=$1 AND operation='place_prediction' AND status='confirmed' AND accounts->0->>'pubkey'=$2",
          [BYTE_PROGRAM,market.chain.market]);
        const staked=market.pools.map(()=>0n);
        for(const row of placed){
          const bet=decodePlaceBetToken({programId:row.program_id,accounts:row.accounts,data:row.instruction});
          if(bet.option<staked.length)staked[bet.option]+=bet.amount;
        }
        if(staked.every((stake,i)=>market.pools[i]>=stake))continue;
        const wallets=[...new Set(placed.map(row=>row.wallet))].sort();
        if(!wallets.length)continue;
        let cursor=resyncCursor.get(pm)??0;
        if(cursor>=wallets.length)cursor=0;
        for(let visited=0;visited<wallets.length;visited++){
          if(notified>=RESYNC_WALLETS_PER_CYCLE||!await canRun()){resyncCursor.set(pm,cursor);return;}
          const wallet=wallets[cursor];cursor=(cursor+1)%wallets.length;
          await partner.chainSync(pm,wallet);
          notified++;
        }
        resyncCursor.delete(pm);
      }catch{/* Read again on the next pass. */}
    }
  };
  /** CA-14: bytes the wallet signed as fee payer, carrying exactly the prepared instruction and nothing else. */
  const broadcast=async(wallet:string,intent:Awaited<ReturnType<typeof ownIntent>>,raw:string)=>{
    if(intent.status!=='prepared'||!intent.open)throw new ProviderError('This bet expired. Nothing was charged.',409);
    const invalid=()=>new ProviderError('The signed transaction does not match the prepared bet.',422);
    let tx:Transaction;
    try{tx=Transaction.from(Buffer.from(raw,'base64'));}catch{throw invalid();}
    if(!tx.verifySignatures()||tx.feePayer?.toBase58()!==wallet||tx.instructions.length!==1)throw invalid();
    const [ix]=tx.instructions;
    const same=ix.programId.toBase58()===intent.program_id&&ix.data.toString('base64')===intent.instruction&&ix.keys.length===intent.accounts.length
      &&ix.keys.every((key,i)=>key.pubkey.toBase58()===intent.accounts[i].pubkey&&key.isSigner===intent.accounts[i].isSigner&&key.isWritable===intent.accounts[i].isWritable);
    if(!same)throw invalid();
    const signature=bs58.encode(tx.signature!);
    try{return {signature:await connection.sendRawTransaction(tx.serialize(),{preflightCommitment:'confirmed'})};}
    catch(error){
      // The RPC refused it before sending (preflight: closed market, pool full, balance), unless these bytes already landed.
      if(!(error instanceof SendTransactionError))throw error;
      const {value:[status]}=await connection.getSignatureStatuses([signature],{searchTransactionHistory:true});
      if(status)return {signature};
      throw new ProviderError('The network rejected this bet. Nothing was charged.',422,'preflight_rejected');
    }
  };

  // The market account is read once per market every few seconds, so a feed refresh does not multiply RPC calls.
  const observedCache=new Map<string,{at:number;pools:bigint[];total:bigint}>();
  const observedForView=async(broadcaster:string,prediction:string,market:ByteMarket)=>{
    const hit=observedCache.get(market.chain.market);
    if(hit&&clock()-hit.at<RPC_VIEW_CACHE_MS)return hit;
    const result=await observedPools(connection,market,{onUndecodable:()=>alert('account_undecodable',{broadcaster,prediction,detail:market.id})});
    if(observedCache.size>=1_000)observedCache.clear();
    observedCache.set(market.chain.market,{at:clock(),...result});
    return result;
  };
  /** One row read, one Byte read (cached 3 s) and, until Byte settles it, one cached read of the market account; the phase comes from the Byte answer. */
  const marketView=async(broadcaster:string,prediction:string):Promise<MarketView>=>{
    const bound=await lifecycle.binding(broadcaster,prediction);
    if(!bound)throw new ProviderError('Market not created',409);
    const {market,outcomes}=bound;
    if(market.pools.length!==outcomes.length)throw new ByteError('mismatch',null,'Option mapping mismatch');
    const [config,{pools}]=await Promise.all([partner.config(),observedForView(broadcaster,prediction,market)]);
    return {chainStatus:bytePhase(market,clock()),options:outcomes.map((id,optionIndex)=>({id,optionIndex,stake:pools[optionIndex].toString()})),
      streamerBps:0,treasuryBps:0,streamerFee:null,treasuryFee:null,
      venue:{by:'Byte',account:market.chain.market,minBet:BYTE_MIN_BET.toString(),maxBet:config.maxBet.toString(),maxPool:config.maxPool.toString()},
      ...(market.incentives?{incentives:outcomes.map((outcomeId,i)=>({outcomeId,amount:market.incentives!.totals[i].toString(),backers:market.incentives!.backers?.[i]??null}))}:{})};
  };
  // A timeout or rate limit is Byte not answering: the last snapshot stays, unlike a market Byte refuses.
  const BYTE_BUSY=[408,429];
  // At most 10 reads at a time, so a backfill never bursts against Byte; a slow market holds one slot, not a group.
  // It answers within `timeoutMs`: a market not read by then is 'unavailable' and is read again next cycle.
  // A read that outlives its answer (Byte may take 20 s) keeps its slot across calls until it settles, and its market is
  // 'unavailable' without being asked again, so abandoned reads never stack.
  // Each market's error is classified on its own. A market Byte left unanswered last time, or answered only after the
  // call's time limit, is read after the others, so ten slow markets never keep the healthy ones from their slots.
  const pendingViews=new Map<string,Promise<MarketViewRead>>(),unanswered=new Set<string>();
  const viewKey=(ref:MarketReference)=>JSON.stringify([ref.broadcaster,ref.prediction]);
  const readView=(ref:MarketReference,slowMs:number)=>{
    const key=viewKey(ref),started=Date.now();
    const read=marketView(ref.broadcaster,ref.prediction).then(
      (view):MarketViewRead=>({status:'view',view}),
      (error):MarketViewRead=>({status:error instanceof ProviderError&&error.status===409?'absent':error instanceof ByteError&&(error.kind==='mismatch'||error.kind==='rejected'&&!BYTE_BUSY.includes(error.status??0))?'invalid':'unavailable'}))
      .then(result=>{pendingViews.delete(key);if(result.status==='unavailable'||Date.now()-started>=slowMs){if(unanswered.size>=1_000)unanswered.clear();unanswered.add(key);}else unanswered.delete(key);return result;});
    pendingViews.set(key,read);
    return read;
  };
  // `commitment` is ignored: Byte already reads in confirmed and its pools come from the Byte API.
  const marketViews=async(refs:MarketReference[],o:{timeoutMs?:number;commitment?:'confirmed'|'finalized'}={})=>{
    const out:MarketViewRead[]=refs.map(()=>({status:'unavailable'}));
    const order=refs.map((_,i)=>i).sort((a,b)=>Number(unanswered.has(viewKey(refs[a])))-Number(unanswered.has(viewKey(refs[b]))));
    let next=0,expired=false,timer:ReturnType<typeof setTimeout>|undefined;
    const deadline=new Promise<void>(resolve=>{timer=setTimeout(resolve,o.timeoutMs??BYTE_VIEWS_MS);});
    const lane=async()=>{
      while(!expired&&next<refs.length){
        if(pendingViews.size>=10){await Promise.race([...pendingViews.values(),deadline]);continue;}
        const index=order[next++],ref=refs[index];
        if(pendingViews.has(viewKey(ref)))continue; // still being read: 'unavailable'
        out[index]=await readView(ref,o.timeoutMs??BYTE_VIEWS_MS);
      }
    };
    await Promise.race([Promise.all(Array.from({length:Math.min(10,refs.length)},lane)),deadline])
      .finally(()=>{expired=true;clearTimeout(timer);});
    return [...out]; // A read that lands later is not part of this answer.
  };

  return {
    config:{id:BYTE_PROVIDER_ID,network:'devnet',asset:{id:BYTE_USDC_MINT,symbol:'USDC',decimals:BYTE_USDC_DECIMALS},execution:'solana',program:BYTE_PROGRAM,mint:BYTE_USDC_MINT},
    packages:()=>({offers:[]}),
    marketIdentity:twitchMarketHash,
    lifecycle,
    marketView,
    marketViews,
    async account(wallet,only){
      const [placed,balance]=await Promise.all([bets(wallet),usdcBalanceUnits(connection,wallet)]);
      const confirming=placed.some(entry=>entry.status==='submitted');
      if(!placed.length)return {wallet,balance:balance.toString(),readStatus:'finalized' as const,positions:[]};
      const byMarket=new Map<string,Bet[]>();
      for(const entry of placed)byMarket.set(entry.bet.market,[...byMarket.get(entry.bet.market)??[],entry]);
      // Only markets that overlap the time these bets were placed; the exact check below stays the same.
      const times=placed.map(entry=>entry.at);
      const {rows}=await database.query<{broadcaster:string;prediction:string;provider_market_id:string;created_at:Date|null;closes_at:Date}>(
        `SELECT broadcaster,prediction,provider_market_id,created_at,closes_at FROM plot_private.plot_twitch_markets
         WHERE namespace=$1 AND provider_id=$2 AND provider_market_id IS NOT NULL AND closes_at>=$3 AND (created_at IS NULL OR created_at<=$4)`,
        [database.namespace,BYTE_PROVIDER_ID,new Date(Math.min(...times)-CLOCK_SKEW_MS),new Date(Math.max(...times)+CLOCK_SKEW_MS)]);
      // A bet is prepared while its market is open: only the markets open when one of these bets was prepared can hold them.
      const open=(row:typeof rows[number])=>placed.some(entry=>(!row.created_at||new Date(row.created_at).getTime()<=entry.at+CLOCK_SKEW_MS)&&new Date(row.closes_at).getTime()>=entry.at-CLOCK_SKEW_MS);
      const candidates=new Map(rows.filter(open).map(row=>[JSON.stringify([row.broadcaster,row.prediction]),row.provider_market_id]));
      // Without a list, every candidate; with one, the candidates on it, in its order.
      const targets=only?only.flatMap(m=>{const pm=candidates.get(JSON.stringify([m.broadcaster,m.prediction]));return pm?[{broadcaster:m.broadcaster,prediction:m.prediction,pm}]:[];})
        :rows.filter(open).map(row=>({broadcaster:row.broadcaster,prediction:row.prediction,pm:row.provider_market_id}));
      // Each market is read on its own: one Byte does not answer for hides nothing else.
      const read=await Promise.allSettled(targets.map(async m=>{
        const account=await chainOf(m.pm);
        return {account,position:byMarket.has(account)?await fromByte(m.pm,()=>position(m.broadcaster,m.prediction,byMarket)):null};
      }));
      const positions=read.flatMap(entry=>entry.status==='fulfilled'&&entry.value.position?[entry.value.position]:[]);
      // Bets whose market was not read leave the account incomplete, not final: they are not gone.
      // A failed read of a market without these bets does not.
      const covered=new Set(read.flatMap(entry=>entry.status==='fulfilled'?[entry.value.account]:[]));
      const unread=[...byMarket.keys()].some(account=>!covered.has(account));
      const readStatus=confirming||unread?'confirming' as const:'finalized' as const;
      return {wallet,balance:balance.toString(),readStatus,positions};
    },
    async reconcileSubmitted(canRun){
      const {rows}=await sponsorPool.query<{id:string;user_id:string}>(
        "SELECT id,user_id FROM plot_managed_intents WHERE program_id=$1 AND operation='place_prediction' AND status='submitted' AND signature IS NOT NULL ORDER BY created_at DESC LIMIT 100",[BYTE_PROGRAM]);
      for(let i=0;i<rows.length;i+=5){
        if(!await canRun())return;
        await Promise.all(rows.slice(i,i+5).map(row=>reconcile(row.user_id,row.id).catch(()=>null)));
      }
      await resync(canRun);
    },
    async invoke(action,actor,input){
      if(!INTENT_ACTIONS.includes(action))throw notFound();
      const wallet=await requireWallet(actor),body=input.body;
      if(action==='intent.prepare'){
        if(body.operation==='claim')throw notFound(); // Byte pays out on its own; Plot's fallback claim runs server-side.
        const parsed=bytePlaceBetRequest.parse(body);
        if(parsed.wallet!==wallet)throw new ProviderError('Wallet mismatch',403);
        if(actor.isStreamer)throw new ProviderError('Streamer accounts cannot bet',403);
        const key=z.string().min(1).max(128).parse(input.key),previous=await recoverIntentOwner(sponsorPool,'plot_managed_intents',wallet,{key});
        return managed.prepare({userId:previous?.user_id??actor.id,idempotencyKey:key,...parsed});
      }
      const intent=await ownIntent(wallet,input.id);
      if(action==='intent.get'||action==='intent.recover')return managed.getIntent(intent.user_id,intent.id);
      if(action==='intent.reconcile'){await abandoned(intent);return managed.reconcile(intent.user_id,intent.id);}
      if(action==='intent.broadcast')return broadcast(wallet,intent,z.string().min(1).max(2000).parse(body.transaction));
      const signature=z.string().min(64).max(90).parse(body.signature);
      if(await abandoned(intent))return {signature:null,status:'failed'};
      if(await failedOnChain(wallet,intent,signature))return {signature,status:'failed'};
      const submitted=await managed.submit(intent.user_id,intent.id,signature);
      await chainSync(intent.accounts[0].pubkey,wallet);
      return submitted;
    },
    /** CA-21/22: a card top-up only for this wallet's prepared, unexpired Byte bet on this market, for its amount. */
    async fundingTarget(actor,market,intentId){
      const id=z.string().uuid().safeParse(intentId);
      const {rows}=id.success?await sponsorPool.query<{status:string;program_id:string;instruction:string;accounts:StoredAccount[];open:boolean}>(
        'SELECT status,program_id,instruction,accounts,expires_at>now() AS open FROM plot_managed_intents WHERE id=$1 AND wallet=$2',[id.data,actor.wallet]):{rows:[]};
      const intent=rows[0];
      if(!intent)throw new ProviderError('Intent not found',404);
      if(intent.program_id!==BYTE_PROGRAM)throw new ProviderError('Not a Byte bet',422);
      if(intent.status!=='prepared'||!intent.open)throw new ProviderError('This bet expired. Nothing was charged.',409);
      const bound=await lifecycle.binding(market.broadcaster,market.prediction);
      if(!bound||intent.accounts[0]?.pubkey!==bound.market.chain.market)throw new ProviderError('This bet belongs to another market.',409);
      const bet=decodePlaceBetToken({programId:intent.program_id,accounts:intent.accounts,data:intent.instruction});
      return {mint:BYTE_USDC_MINT,requiredUnits:bet.amount};
    },
    // Off unless the operator enables it in API and worker (CA-8).
    incentives:d.env.PLOT_BYTE_INCENTIVES==='1'?byteIncentives({database,sponsorPool,partner,connection,accounts,analytics,recovery:runtime.managedRecovery,now:d.now}):undefined,
    managedWalletConfig(){throw notFound();},
    paymentBalance:async wallet=>String(await usdcBalanceUnits(connection,wallet)),
    blockhash:()=>connection.getLatestBlockhash('confirmed'),
    async onramp(){throw notFound();},
    // The sponsor pool and the RPC belong to the PLOT runtime, which closes them.
    async close(){},
  };
}
