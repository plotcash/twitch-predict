import {createHash} from 'node:crypto';
import {PublicKey,type Connection} from '@solana/web3.js';
import type {Database} from '../../cloud/database.js';
import type {ChainMarketState,ReconciledPlotMarketChain} from '../../cloud/plot/twitch.js';
import {ProviderError} from '../provider.js';
import {ByteError,type ByteMarket,type BytePartnerClient} from './partner-client.js';
import type {BytePayout} from './payout.js';
import {BYTE_PROGRAM,BYTE_PROVIDER_ID,BYTE_TOKEN_PROGRAM,associatedTokenAddress,decodeByteMarketAccount} from './program.js';

export type ByteAlert='create_ambiguous'|'create_mismatch'|'resolve_conflict'|'create_failed'|'settle_pending'|'account_undecodable';
/** Why a create failed without ambiguity: a closed set the operator can act on, never Byte's text. */
export type ByteCreateFailure='rejected'|'invalid'|'window'|'config'|'unavailable';
export type ByteLifecycleDeps={database:Database;partner:BytePartnerClient;
  connection:Pick<Connection,'getAccountInfo'|'getMinimumBalanceForRentExemption'|'getLatestBlockhash'|'sendRawTransaction'|'confirmTransaction'|'getSignaturesForAddress'|'getTransaction'>;
  alert:(event:ByteAlert,m:{broadcaster:string;prediction:string;detail?:string;reason?:ByteCreateFailure;status?:number})=>void|Promise<void>;now?:()=>number;
  payout?:BytePayout};
export type ByteBinding={pm:string;market:ByteMarket;outcomes:string[]};

const MIN_WINDOW_SECS=60,MAX_WINDOW_SECS=604_800;
const BYTE_MARKET_ID=/^pm_[A-Za-z0-9_-]{1,100}$/;
type Row={title:string|null;outcomes:string[];outcome_labels:Record<string,string>|null;provider_market_id:string|null;
  wallet:string;operator_managed:boolean;backed_outcome:string|null;timeout_at:Date;phase:string};

/**
 * Byte's answer must be a USDC market with exactly the options sent, held by the Byte program with a USDC token account.
 * With `incentiveWallet`, Byte must pay bounties to that wallet.
 */
export async function assertUsdcMarket(connection:Pick<Connection,'getAccountInfo'>,m:ByteMarket,options:string[],incentiveWallet?:string):Promise<void>{
  const mismatch=(reason:string)=>new ByteError('mismatch',null,`The Byte market does not match: ${reason}.`);
  if(m.currency!=='usdc')throw mismatch('currency');
  if(incentiveWallet!==undefined&&m.incentiveWallet!==incentiveWallet)throw mismatch('incentive wallet');
  if(m.options.length!==options.length||m.options.some((option,i)=>option!==options[i]))throw mismatch('options');
  if(m.pools.length!==2)throw mismatch('pools');
  let address:PublicKey,token:PublicKey;
  try{address=new PublicKey(m.chain.market);token=new PublicKey(associatedTokenAddress(m.chain.market));}
  catch{throw mismatch('market address');}
  const [market,vault]=await Promise.all([connection.getAccountInfo(address),connection.getAccountInfo(token)]);
  if(market?.owner.toBase58()!==BYTE_PROGRAM)throw mismatch('market account');
  if(vault?.owner.toBase58()!==BYTE_TOKEN_PROGRAM)throw mismatch('token account');
}

/**
 * The stake per option, never below what the market account holds on-chain. Byte's pools come from its own index, which
 * counts a bet late, or never while its RPC is rate limited (#175). Once Byte settled the market on-chain its account is swept,
 * so Byte's pools stand alone. A missing account is not an undecodable one: it falls back to Byte's pools without an alert,
 * relying on Byte's settled index and the timeout. When the account exists but does not decode, the operator is alerted and a
 * view still falls back to Byte's pools; `strict` throws instead, so a decision such as canceling an empty or one-sided market
 * waits for a read that decoded. An RPC error only keeps falling back for a view or a decision that does not need the stake.
 */
export async function observedPools(connection:Pick<Connection,'getAccountInfo'>,market:ByteMarket,o:{strict?:boolean;onUndecodable?:()=>void|Promise<void>}={}):Promise<{pools:bigint[];total:bigint}>{
  let onChain=null;
  if(!market.chain.settled){
    try{
      const account=await connection.getAccountInfo(new PublicKey(market.chain.market),'confirmed');
      onChain=decodeByteMarketAccount(account,market.pools.length,market.id);
      if(account&&!onChain){
        await o.onUndecodable?.();
        if(o.strict)throw new Error('Byte market account could not be decoded.');
      }
    }catch(error){if(o.strict)throw error;}
  }
  const pools=market.pools.map((pool,i)=>onChain&&onChain.pools[i]>pool?onChain.pools[i]:pool);
  return {pools,total:pools.reduce((sum,pool)=>sum+pool,0n)};
}

/** Plot's phase for a Byte market. Plot stops taking bets at its close even though Byte's on-chain window stays open until closeMs. */
export function bytePhase(market:ByteMarket,nowMs:number):'open'|'locked'|'resolved'|'canceled'{
  if(market.status==='resolved')return 'resolved';
  if(market.status==='invalid')return 'canceled';
  return nowMs<market.closeMs?'open':'locked';
}

/** Classifies a failed create for the operator's log. Never reads `message`: it may carry Byte's text. */
export function createFailure(error:unknown,stage:'precheck'|'config'|'send'):{reason:ByteCreateFailure;status?:number}{
  const status=error instanceof ProviderError||error instanceof ByteError?error.status:null;
  const code=typeof status==='number'&&Number.isInteger(status)?{status}:{};
  if(stage==='config')return {reason:'config',...code};
  if(error instanceof ProviderError)return {reason:status===422?'window':'invalid',...code};
  if(error instanceof ByteError&&(error.kind==='rejected'||error.kind==='mismatch'))return {reason:'rejected',...code};
  return {reason:'unavailable',...code};
}

/**
 * Byte runs the market on its own program: Plot creates it, records the result and voids it. `plot_chain_commands.signature`
 * for `create` holds `pm_…` (linked), `ambiguous:<requestId>` (response lost) or `rejected:<pm_…>` (created but not matching).
 */
export function byteLifecycle(d:ByteLifecycleDeps):ReconciledPlotMarketChain&{binding(broadcaster:string,prediction:string):Promise<ByteBinding|null>}{
  const {database,partner}=d,now=d.now??Date.now;
  const row=async(broadcaster:string,prediction:string)=>(await database.query<Row>(
    'SELECT title,outcomes,outcome_labels,provider_market_id,wallet,operator_managed,backed_outcome,timeout_at,phase FROM plot_private.plot_twitch_markets WHERE namespace=$1 AND broadcaster=$2 AND prediction=$3 AND provider_id=$4',
    [database.namespace,broadcaster,prediction,BYTE_PROVIDER_ID])).rows[0];
  const linked=async(broadcaster:string,prediction:string)=>{
    const market=await row(broadcaster,prediction);
    if(!market?.provider_market_id||!BYTE_MARKET_ID.test(market.provider_market_id))throw new ProviderError('Market not created',409);
    return {pm:market.provider_market_id,outcomes:market.outcomes};
  };
  const boundRow=async(broadcaster:string,prediction:string)=>{
    const market=await row(broadcaster,prediction);
    if(!market?.provider_market_id||!BYTE_MARKET_ID.test(market.provider_market_id))return null;
    return {pm:market.provider_market_id,market:await partner.market(market.provider_market_id),outcomes:market.outcomes,timeoutAt:market.timeout_at,phase:market.phase};
  };
  const binding=async(broadcaster:string,prediction:string):Promise<ByteBinding|null>=>{
    const bound=await boundRow(broadcaster,prediction);
    return bound?{pm:bound.pm,market:bound.market,outcomes:bound.outcomes}:null;
  };
  return {
    binding,
    async exists(broadcaster,prediction){
      const pm=(await row(broadcaster,prediction))?.provider_market_id;
      return !!pm&&BYTE_MARKET_ID.test(pm);
    },
    async create(input){
      const {broadcaster,prediction}=input,who={broadcaster,prediction};
      const requestId=createHash('sha256').update(JSON.stringify([database.namespace,broadcaster,prediction])).digest('hex').slice(0,32);
      let created:ByteMarket,options:[string,string],incentiveWallet:string|undefined,stage:'precheck'|'config'|'send'='precheck';
      // The last failed attempt stays on the command for the operator panel; a retry keeps it visible until the new attempt answers.
      const record=(failure:ReturnType<typeof createFailure>)=>database.query("UPDATE plot_private.plot_chain_commands SET failure=$4::jsonb WHERE namespace=$1 AND broadcaster=$2 AND prediction=$3 AND operation='create'",
        [database.namespace,broadcaster,prediction,JSON.stringify(failure)]).catch(()=>{
          console.error(JSON.stringify({event:'byte_failure_save_failed',broadcaster,prediction,reason:failure.reason,...(failure.status===undefined?{}:{status:failure.status})}));
        });
      try{
        const market=await row(broadcaster,prediction);
        if(!market)throw new ProviderError('Market not found',404);
        const labels=market.outcomes.map(id=>market.outcome_labels?.[id]);
        if(!market.title||labels.length!==2||labels.some(label=>!label))throw new ProviderError('Byte needs the market title and option labels',409);
        options=labels as [string,string];
        const windowSecs=input.close-Math.floor(now()/1000);
        if(windowSecs<MIN_WINDOW_SECS||windowSecs>MAX_WINDOW_SECS)throw new ProviderError('Market window out of range for Byte',422);
        // Bounties go to the streamer's own wallet, a Crossmint (off-curve) one included. An operator market has no streamer
        // wallet (it holds Plot's), so it takes none.
        incentiveWallet=market.backed_outcome!==null&&!market.operator_managed?market.wallet:undefined;
        const body={title:market.title,options,windowSecs,currency:'usdc' as const,...(incentiveWallet?{incentiveWallet}:{})};
        // A read without side effects: if the config does not match, fail before creating anything.
        stage='config';
        await partner.config();
        stage='send';
        try{
          // Byte replays the same key and body, so a lost response is sent again once, right away, with the same body.
          try{created=await partner.create(body,{idempotencyKey:requestId});}
          catch(error){if(error instanceof ByteError&&error.kind==='ambiguous')created=await partner.create(body,{idempotencyKey:requestId});else throw error;}
        }catch(error){
          // Still unconfirmed: the reconciler never resends (the window, and so the body, changed); the operator resolves it.
          if(error instanceof ByteError&&error.kind==='ambiguous'){
            const failure=createFailure(error,stage);
            await d.alert('create_ambiguous',{...who,...(failure.status===undefined?{}:{status:failure.status})});
            await record(failure);
            return `ambiguous:${requestId}`;
          }
          throw error; // A rejection leaves the signature empty, so the reconciler retries after 120 s.
        }
      }catch(error){
        // One line per failed attempt, so the operator sees a market that never got created before its close.
        const failure=createFailure(error,stage);
        await d.alert('create_failed',{...who,...failure});
        await record(failure);
        throw error;
      }
      const rejected=async()=>{await d.alert('create_mismatch',{...who,detail:created.id});return `rejected:${created.id}`;};
      // Byte already created it: from here no error may leave the signature empty, or the reconciler would POST again.
      try{
        await assertUsdcMarket(d.connection,created,options,incentiveWallet);
        const {rowCount}=await database.query("UPDATE plot_private.plot_twitch_markets SET provider_market_id=$5 WHERE namespace=$1 AND broadcaster=$2 AND prediction=$3 AND provider_id=$4 AND (provider_market_id IS NULL OR provider_market_id !~ '^pm_')",
          [database.namespace,broadcaster,prediction,BYTE_PROVIDER_ID,created.id]);
        return rowCount?created.id:await rejected();
      }catch(error){
        if(error instanceof ByteError&&error.kind==='mismatch')return await rejected();
        // Unverified (RPC or database failure): the operator links the pm or declares it absent.
        await d.alert('create_ambiguous',{...who,detail:created.id});
        return `ambiguous:${requestId}`;
      }
    },
    // No marker allows an automatic resend; the only resend is the operator's.
    async landed(){return true;},
    async read(broadcaster,prediction):Promise<ChainMarketState>{
      const bound=await boundRow(broadcaster,prediction);
      if(!bound)throw new ProviderError('Market not created',409);
      const {pm,market,outcomes,timeoutAt,phase:plotPhase}=bound,phase=bytePhase(market,now());
      // A market Byte already ended, a Twitch cancel or a timeout cancel does not depend on the stake: an unreadable account must not hold it.
      const strict=phase!=='resolved'&&phase!=='canceled'&&plotPhase!=='canceled'&&now()<timeoutAt.getTime();
      const {pools,total:pool}=await observedPools(d.connection,market,{strict,onUndecodable:()=>d.alert('account_undecodable',{broadcaster,prediction,detail:pm})});
      const sides=pools.filter(stake=>stake>0n).length;
      if(phase==='resolved')return {phase,...(market.winner===null?{}:{winner:outcomes[market.winner]}),pool,sides};
      return {phase,pool,sides};
    },
    async lock(){return undefined;},
    async resolve(broadcaster,prediction,winner){
      const {pm,outcomes}=await linked(broadcaster,prediction),index=outcomes.indexOf(winner);
      if(index<0)throw new ProviderError('Invalid outcome',422);
      try{await partner.resolve(pm,index);}
      catch(error){if(error instanceof ByteError&&error.status===409)await d.alert('resolve_conflict',{broadcaster,prediction});throw error;}
    },
    async cancel(broadcaster,prediction){await partner.invalidate((await linked(broadcaster,prediction)).pm,'plot_canceled');},
    ...(d.payout?{payOut:d.payout}:{}),
  };
}
