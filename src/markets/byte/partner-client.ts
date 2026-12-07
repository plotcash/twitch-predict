import {z} from 'zod';
import {BYTE_PROGRAM,BYTE_TOKEN_PROGRAM,BYTE_USDC_DECIMALS,BYTE_USDC_MINT} from './program.js';

export class ByteError extends Error {
  constructor(readonly kind:'ambiguous'|'rejected'|'mismatch',readonly status:number|null,message:string){super(message);}
}

export type ByteMarket={id:string;title:string;options:string[];currency:string;status:'open'|'resolved'|'invalid';openMs:number;closeMs:number;
  chain:{market:string;settled:boolean};pools:bigint[];total:bigint;winner:number|null;incentives:ByteIncentives|null;
  /** Where Byte pays the bounties of a winning option; null when the market takes none. Fixed at creation. */
  incentiveWallet:string|null};
export type ByteConfig={programId:string;cluster:'devnet';usdc:{mint:string;decimals:number;tokenProgram:string};maxBet:bigint;maxPool:bigint;escrow:string|null};
/** Bounty per option in base units; backers per option when Byte's list can be read. */
export type ByteIncentives={totals:bigint[];backers:number[]|null};
/** Byte's window for a bounty on one option, in base units; `deadline` in ms. */
export type ByteIncentiveQuote={open:boolean;min:bigint;room:bigint;max:bigint|null;deadline:number};

const DEFAULT_BASE='https://app.bytearena.fun';
const CONFIG_TTL_MS=60_000;
const MARKET_TTL_MS=3_000;
const PAUSED='Byte bets are paused.';
const UNCONFIRMED='Could not confirm the Byte response. Check the market before retrying.';
const UNVERIFIABLE='Byte returned an unverifiable response. Check the market before retrying.';
// Never relay upstream bodies: they may contain credentials, HTML or internal details.
const messages:Record<number,string>={
  400:'Byte rejected the request data.',
  422:'Byte rejected the request data.',
  401:'The Byte API key is not valid.',
  403:'Byte has not enabled this partner key, or predictions are disabled.',
  404:'The market does not exist or does not belong to this partner.',
  409:'The market changed state or still accepts bets.',
  429:'The partner market limit was reached.',
  502:'Byte could not open the market on-chain.',
  503:'Byte is unavailable or out of devnet funds.',
};

const address=z.string().regex(/^[1-9A-HJ-NP-Za-km-z]{32,44}$/);
const amount=z.union([z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),z.string().regex(/^(0|[1-9]\d*)$/)]).transform(value=>BigInt(value));
const marketSchema=z.object({
  id:z.string().regex(/^pm_[a-zA-Z0-9_-]{1,100}$/),title:z.string(),options:z.array(z.string()).min(2).max(6),currency:z.string(),
  status:z.enum(['open','resolved','invalid']),openMs:z.number().int().nonnegative(),closeMs:z.number().int().nonnegative(),
  chain:z.object({market:address,settled:z.boolean()}),pools:z.array(amount).min(2).max(6),total:amount,
  // weightNow is ignored: Byte sends it as a decimal (0.98) and its own client bets with minWeight 0.
  winner:z.number().int().min(0).max(5).nullable(),incentiveWallet:address.nullable().optional().transform(value=>value??null),
}).refine(market=>market.pools.length===market.options.length&&(market.winner===null||market.winner<market.options.length));
const configSchema=z.object({sol:z.object({
  programId:z.string(),cluster:z.string(),usdcMaxBet:amount,usdcMaxPool:amount,escrow:address.optional(),
  usdc:z.object({mint:z.string(),decimals:z.number().int(),tokenProgram:z.string()}),
})});

const quoteSchema=z.object({open:z.boolean(),min:amount,room:amount,max:amount.nullable().optional(),deadline:z.number().int().nonnegative()});
const backerSchema=z.array(z.object({option:z.number().int().min(0).max(5)}));

export class BytePartnerClient {
  private readonly key:string;
  private readonly base:string;
  private readonly transport:typeof fetch;
  private readonly timeoutMs:number;
  private readonly now:()=>number;
  private cachedConfig?:{at:number;config:ByteConfig};
  private readonly markets=new Map<string,{at:number;market:ByteMarket}>();

  constructor(o:{key:string;base?:string;fetch?:typeof fetch;timeoutMs?:number;now?:()=>number}){
    const url=new URL(o.base??DEFAULT_BASE);
    if((url.protocol!=='https:'&&!(url.protocol==='http:'&&['127.0.0.1','localhost'].includes(url.hostname)))||url.username||url.password||url.search||url.hash)
      throw new Error('BYTE_BASE_URL must be HTTPS (HTTP only for local fixtures) without credentials, query or hash.');
    this.base=url.href.replace(/\/$/,'');
    this.key=o.key;
    this.transport=o.fetch??fetch;
    this.timeoutMs=o.timeoutMs??20_000;
    this.now=o.now??Date.now;
  }

  async config():Promise<ByteConfig>{
    const cached=this.cachedConfig;
    if(cached&&this.now()-cached.at<CONFIG_TTL_MS)return cached.config;
    // An unreadable config is treated like a contradicting one: nothing can be checked against it.
    const paused=()=>new ByteError('mismatch',503,PAUSED);
    const parsed=configSchema.safeParse(await this.request('/api/bets/open',{authenticated:false,unreadable:paused}));
    if(!parsed.success)throw paused();
    const {programId,cluster,usdc,usdcMaxBet,usdcMaxPool,escrow}=parsed.data.sol;
    if(programId!==BYTE_PROGRAM||cluster!=='devnet'||usdc.mint!==BYTE_USDC_MINT||usdc.tokenProgram!==BYTE_TOKEN_PROGRAM||usdc.decimals!==BYTE_USDC_DECIMALS)
      throw paused();
    const config:ByteConfig={programId,cluster,usdc:{mint:usdc.mint,decimals:usdc.decimals,tokenProgram:usdc.tokenProgram},maxBet:usdcMaxBet,maxPool:usdcMaxPool,escrow:escrow??null};
    this.cachedConfig={at:this.now(),config};
    return config;
  }

  /**
   * Byte replays the market for the same key and body, even for concurrent requests, and answers 422 for the same key with
   * another body. Without `incentiveWallet` the market takes no bounties.
   */
  async create(body:{title:string;options:[string,string];windowSecs:number;currency:'usdc';incentiveWallet?:string},o:{idempotencyKey:string}):Promise<ByteMarket>{
    const {title,options,windowSecs,currency,incentiveWallet}=body;
    return this.parseMarket(await this.request('/api/partner/markets',{body:{title,options,windowSecs,currency,...(incentiveWallet?{incentiveWallet}:{})},headers:{'idempotency-key':o.idempotencyKey}}));
  }

  async market(id:string):Promise<ByteMarket>{
    const cached=this.markets.get(id);
    if(cached&&this.now()-cached.at<MARKET_TTL_MS)return cached.market;
    const market=this.parseMarket(await this.request(`/api/partner/markets/${encodeURIComponent(id)}`));
    this.markets.set(id,{at:this.now(),market});
    return market;
  }

  async resolve(id:string,winner:number):Promise<void>{
    this.markets.delete(id);
    await this.request(`/api/partner/markets/${encodeURIComponent(id)}/resolve`,{body:{winner}});
  }

  async invalidate(id:string,reason:string):Promise<void>{
    this.markets.delete(id);
    await this.request(`/api/partner/markets/${encodeURIComponent(id)}/invalidate`,{body:{reason}});
  }

  /** Byte's current window for a bounty on one option. Never cached: it moves with every bet. */
  async incentiveQuote(pm:string,option:number):Promise<ByteIncentiveQuote>{
    const parsed=quoteSchema.safeParse(await this.request(`/api/predictions/${encodeURIComponent(pm)}/incentive-quote?option=${option}&bet=0`,{authenticated:false}));
    if(!parsed.success)throw new ByteError('ambiguous',null,UNVERIFIABLE);
    const {open,min,room,max,deadline}=parsed.data;
    return {open,min,room,max:max??null,deadline};
  }

  /** Registers a bounty transfer already confirmed on-chain. Byte dedupes by the idempotency key and the signature. */
  async addIncentive(pm:string,body:{option:number;tx:string},o:{idempotencyKey:string}):Promise<void>{
    this.markets.delete(pm);
    // Any 2xx means Byte recorded it, whatever the body; a timeout or rate limit proves nothing, so the worker retries.
    try{await this.request(`/api/partner/markets/${encodeURIComponent(pm)}/incentives`,{body:{option:body.option,tx:body.tx},headers:{'idempotency-key':o.idempotencyKey},noBody:true,retryable:[408,429]});}
    catch(error){
      // Byte answers 409 for a deposit it already took ("that deposit was already used"), e.g. after a lost response.
      // It counts as recorded only if the market lists that signature on that option.
      if(!(error instanceof ByteError&&error.status===409))throw error;
      const listed=z.object({market:z.object({incentives:z.array(z.object({option:z.number(),tx:z.string()}))})}).safeParse(await this.request(`/api/partner/markets/${encodeURIComponent(pm)}`));
      if(!listed.success)throw new ByteError('ambiguous',null,UNVERIFIABLE);
      if(!listed.data.market.incentives.some(entry=>entry.tx===body.tx&&entry.option===body.option))throw error;
    }
  }

  async chainSync(id:string,wallet:string):Promise<void>{
    try{await this.request(`/api/predictions/${encodeURIComponent(id)}/chain-sync?wallet=${encodeURIComponent(wallet)}`,{body:{},authenticated:false});}
    catch{/* Best effort: Byte also indexes the transaction on its own. */}
  }

  private parseMarket(data:unknown):ByteMarket{
    const parsed=z.object({market:marketSchema}).safeParse(data);
    if(!parsed.success)throw new ByteError('ambiguous',null,UNVERIFIABLE);
    const market=parsed.data.market;
    return {...market,incentives:this.parseIncentives(data,market.options.length)};
  }

  /** Read apart from the market: a missing or broken bounty never stops bets. */
  private parseIncentives(data:unknown,options:number):ByteIncentives|null{
    const raw=(data as {market:{incentiveTotals?:unknown;incentives?:unknown}}).market;
    const totals=z.array(amount).length(options).safeParse(raw.incentiveTotals);
    if(!totals.success)return null;
    const list=backerSchema.safeParse(raw.incentives);
    const backers=list.success&&list.data.every(entry=>entry.option<options)
      ?totals.data.map((_,option)=>list.data.filter(entry=>entry.option===option).length):null;
    return {totals:totals.data,backers};
  }

  /** `noBody`: the status is the whole answer, the body is never read. `retryable`: 4xx statuses that stay ambiguous. */
  private async request(path:string,o:{body?:unknown;headers?:Record<string,string>;authenticated?:boolean;unreadable?:()=>ByteError;noBody?:boolean;retryable?:number[]}={}):Promise<unknown>{
    const authenticated=o.authenticated??true;
    let response:Response;
    try{
      response=await this.transport(this.base+path,{
        method:o.body===undefined?'GET':'POST',
        headers:{accept:'application/json',...(o.body===undefined?{}:{'content-type':'application/json'}),...(authenticated?{authorization:`Bearer ${this.key}`}:{}),...o.headers},
        body:o.body===undefined?undefined:JSON.stringify(o.body),
        signal:AbortSignal.timeout(this.timeoutMs),
        redirect:'error',
      });
    }catch{throw new ByteError('ambiguous',null,UNCONFIRMED);}
    if(!response.ok){
      const message=messages[response.status]??'Byte returned an error. Check the market before retrying.';
      throw new ByteError(response.status>=400&&response.status<500&&!o.retryable?.includes(response.status)?'rejected':'ambiguous',response.status,message);
    }
    if(o.noBody){void response.body?.cancel().catch(()=>{});return undefined;}
    try{return await response.json();}
    catch{throw o.unreadable?.()??new ByteError('ambiguous',null,UNVERIFIABLE);}
  }
}
