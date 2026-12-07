import {ServiceIntentClient,providerConfig} from '../markets/client.js';
import type {IncentiveQuote,IncentiveRegistration,ProviderConfig} from '../markets/provider.js';
import {Buffer} from 'buffer';
import {PublicKey} from '@solana/web3.js';
import type {Transaction} from '@solana/web3.js';
import {PlotAccountClient,plotTransport,type PlotAccount,type PlotAuthenticatedTransport} from './plot-account-client.js';
import {PlotHttpReadClient,type PlotReadMarket} from './plot-read-client.js';
import {PlotHttpIntentApi,PlotIntentController,type IntentState,type PlotRequest,type ShownBet} from './plot-intent-client.js';
import {shownBet,withPendingBet,type ShownAccount} from './pending-bet.js';
import {PlotWalletSigner} from './plot-transaction-signer.js';
import type {PlotSigningPolicy} from './plot-transaction-policy.js';
import type {PlotStorage} from './storage.js';
import {accountFinalized,intentFinished,intentPending,marketPastClose,predictionAvailable} from './plot-action-guards.js';
import {MANAGED_INTENTS_PATH,ManagedIntentClient,validateManagedInstruction,type ManagedWalletClient} from './managed-wallet.js';
import {PhantomInstructionClient} from './phantom-instruction-client.js';
import {BYTE_PROVIDER_ID,BYTE_USDC_DECIMALS,BYTE_USDC_MINT,validateBytePlaceBet} from '../markets/byte/program.js';
import {BYTE_INCENTIVES_PATH,validateByteIncentive} from '../markets/byte/incentive.js';
import {formatAssetAmount} from '../markets/amount.js';
import {
 validatePredictionArgs,
 type PlotPredictionInput,
} from './ui-bridge.js';

export interface PlotUnifiedWallet {
 connect():Promise<{publicKey:PublicKey}>;
 signMessage(message:Uint8Array,expectedWallet:string):Promise<Uint8Array>;
 signTransaction(tx:Transaction):Promise<Transaction>;
}

export interface PlotControllerSnapshot {
 wallet:string|null;
 readOnly:boolean;
 /** Accounts and markets include the bet the server verified but that has not finalized; balance and read status never do. */
 account:ShownAccount|null;
 /** Account of each provider lane: the default one under its config id, Byte under its own. */
 accounts:Record<string,ShownAccount|null>;
 markets:PlotReadMarket[];
 /** False until the first market list arrives: an empty `markets` then means loading, not none. */
 marketsLoaded:boolean;
 intent:IntentState|null;
}

function encodeScope(base:string,wallet:string):string {
 return Buffer.from(`${base}|${wallet}`,'utf8').toString('base64').replace(/\+/g,'-').replace(/\//g,'_').replace(/=+$/,'');
}

type Intents=PlotIntentController|ManagedIntentClient|ServiceIntentClient;
/** A provider other than the default one. Without `intents` it only reads. */
type Lane={account:PlotAccountClient;intents:ManagedIntentClient|null};
type ActiveSession={
 wallet:string;
 transport:PlotAuthenticatedTransport;
 account:PlotAccountClient;
 intents:Intents;
 lanes:Map<string,Lane>;
 /** Bounties on Byte markets: their own operation, never one of the lanes, so they neither block nor show as bets. */
 bounty:ManagedIntentClient|null;
 /** Signed by a managed wallet: only its verified bets show before they finalize; Phantom's wait, as before. */
 managed:boolean;
};
const BYTE_INTENTS_PATH=`/api/plot/v1/providers/${BYTE_PROVIDER_ID}/managed-intents`;
const usdc=(units:bigint)=>formatAssetAmount(units,{id:BYTE_USDC_MINT,symbol:'USDC',decimals:BYTE_USDC_DECIMALS});
const BOUNTY_CLOSED='Bounties are closed for this market.';
const BOUNTY_UNAVAILABLE='Byte is unavailable. Nothing was charged.';
const BOUNTY_PREPARE_FAILED='Could not prepare your bounty. Nothing was charged.';
const BOUNTY_PENDING='Your last bounty is still confirming. Try again in a moment.';
const BOUNTY_PAUSED='Bounties are paused. Nothing was charged.';
const BOUNTY_NOT_SENT='Your bounty was not added. Nothing was charged; you can try again.';
const registrations:IncentiveRegistration[]=['prepared','pending','registered','rejected'];
const record=(value:unknown):value is Record<string,unknown>=>!!value&&typeof value==='object'&&!Array.isArray(value);
/** The HTTP status of a transport error (`… (NNN).`), or null. */
const httpStatus=(error:unknown)=>{const found=error instanceof Error&&/\((\d{3})\)\.?$/.exec(error.message);return found?Number(found[1]):null;};
/** The server's `code` carried by a transport error, if any. */
const errorCode=(error:unknown)=>{const code=error instanceof Error?(error as {code?:unknown}).code:undefined;return typeof code==='string'?code:null;};
/** A lane whose read failed is tried again after this long, unless the feed has its markets. */
const LANE_RETRY_MS=60_000;
const marketFinal=(market:PlotReadMarket|undefined)=>market?.chainStatus==='resolved'||market?.chainStatus==='canceled';
const marketOpen=(market:PlotReadMarket)=>market.chainStatus==='open'&&market.twitchStatus==='open'&&!marketPastClose(market);

/** Browser PLOT session, and prediction coordinator. */
export class PlotClientController {
 private active:ActiveSession|null=null;
 private provider:ProviderConfig|null=null;
 private async configuration(){return this.provider??=await providerConfig(this.options.base,this.fetcher);}
 private signingPolicy():PlotSigningPolicy{const config=this.provider;if(config?.execution!=='solana'||!config.program||!config.mint)throw new Error('Missing signing configuration');return {program:new PublicKey(config.program),mint:new PublicKey(config.mint)};}
 private readOnly=false;
 private marketsCache:PlotReadMarket[]=[];
 private marketsLoaded=false;
 /** Markets of this wallet's positions that the feed no longer lists, so "My bets" can show how they ended. */
 private extraMarkets=new Map<string,PlotReadMarket>();
 private accountCache:PlotAccount|null=null;
 private laneAccounts:Record<string,PlotAccount|null>={};
 /** Per lane of this wallet, whether its last read had positions or when it failed; a lane missing here has not been read yet. */
 private laneReads:{wallet:string;lanes:Map<string,{positions:boolean}|{failedAt:number}>}|null=null;
 private intentCache:IntentState|null=null;
 /** Lane of the shown operation; null is the default lane. */
 private intentLane:string|null=null;
 private lastRead=0;
 private marketsRead:{at:number;done:Promise<void>}|null=null;
 private appliedRead=0;
 private lastLogin=0;
 private readonly warmed=new Set<string>();

 constructor(
  private readonly options:{
   base:string;
   stateStore:PlotStorage;
   randomId:()=>string;
   fetchImpl?:typeof fetch;
  }
 ){}

 private get fetcher():typeof fetch {
  return this.options.fetchImpl??((url,init)=>fetch(url,init));
 }

 /** What the UI shows. Checks before acting read `accountCache` and `laneAccounts`, never this. */
 snapshot():PlotControllerSnapshot {
  const feed=this.extraMarkets.size?[...this.marketsCache,...[...this.extraMarkets.values()].filter(m=>!this.marketsCache.some(f=>f.id===m.id))]:this.marketsCache;
  const lane=this.intentLane,read=lane===null?this.accountCache:this.laneAccounts[lane]??null;
  const {markets,account}=withPendingBet(feed,read,this.intentCache);
  const accounts:Record<string,ShownAccount|null>={...this.provider?{[this.provider.id]:this.accountCache}:{},...this.laneAccounts},key=lane??this.provider?.id;
  if(key!==undefined&&account!==read)accounts[key]=account;
  return {
   wallet:this.active?.wallet??null,
   readOnly:this.readOnly,
   account:lane===null?account:this.accountCache,
   accounts,
   markets,
   marketsLoaded:this.marketsLoaded,
   intent:this.intentCache,
  };
 }

 /** Markets pushed by the stream (or its polling): they replace the list without a request. A GET that started earlier never undoes them. */
 applyMarkets(markets:PlotReadMarket[]):PlotControllerSnapshot {
  this.marketsCache=markets;
  this.marketsLoaded=true;
  this.marketsRead={at:Date.now(),done:Promise.resolve()};
  return this.snapshot();
 }

 async loadPublic():Promise<PlotControllerSnapshot> {
  if(!this.options.base)return this.snapshot();
  await this.readMarkets();
  return this.snapshot();
 }

 /** Each read applies on its own, so a slow account read never holds the markets back. */
 private readMarkets():Promise<void> {
  const read={at:Date.now(),done:Promise.resolve()};
  read.done=this.readClient().markets().then(markets=>{
   if(!this.marketsRead||read.at>=this.marketsRead.at)this.marketsCache=markets;
   this.marketsLoaded=true;
  },error=>{if(this.marketsRead===read)this.marketsRead=null;throw error;});
  this.marketsRead=read;
  return read.done;
 }

 private readClient(){return new PlotHttpReadClient(this.options.base,(url,init)=>this.fetcher(url,init));}

 /** Asks for the positions' markets missing from the feed, except those already final. A failure is retried on the next refresh. */
 private async readExtraMarkets(wallet:string,marketIds:string[]):Promise<void> {
  const missing=[...new Set(marketIds)].filter(id=>!id.includes(',')&&!this.marketsCache.some(m=>m.id===id)&&!marketFinal(this.extraMarkets.get(id)));
  const batches=[];
  for(let i=0;i<missing.length;i+=100)batches.push(this.readClient().markets(missing.slice(i,i+100)).catch(():PlotReadMarket[]=>[]));
  const found=(await Promise.all(batches)).flat();
  if(this.active?.wallet!==wallet)return;
  for(const market of found)this.extraMarkets.set(market.id,market);
 }

 private transactionSigner(adapter:PlotUnifiedWallet){
  return {sign:(tx:string,expected:string,request:Parameters<PlotWalletSigner['sign']>[2])=>new PlotWalletSigner(adapter,this.signingPolicy()).sign(tx,expected,request)};
 }

 /**
  * Opens a session the server already issued. With a managed `client` or a browser `signer` it can bet;
  * with neither it only reads. Opening it never prompts the wallet: that happens when signing.
  */
 async loginWithSession(input:{wallet:string;token:string;client?:ManagedWalletClient;signer?:PlotUnifiedWallet}):Promise<PlotControllerSnapshot> {
  if(!this.options.base)throw new Error('Configure the server under Connection first.');
  const login=++this.lastLogin;
  const config=await this.configuration();
  if(config.execution==='solana'&&!/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(input.wallet)||!/^[a-f0-9]{64}$/.test(input.token))throw new Error('The managed wallet session is invalid.');
  const {wallet,token,client,signer}=input;
  const transport=plotTransport(this.options.base,()=>Promise.resolve(token),(url,init)=>this.fetcher(url,init));
  const scope=encodeScope(this.options.base,wallet);
  const intents=config.execution!=='solana'?new ServiceIntentClient(transport,this.options.stateStore,scope,config):client?new ManagedIntentClient(this.options.stateStore,transport,scope,wallet,client,(ix,request)=>validateManagedInstruction(ix,request,this.signingPolicy())):new PlotIntentController(this.options.stateStore,new PlotHttpIntentApi(transport),signer?this.transactionSigner(signer):{sign:async():Promise<string>=>{throw new Error('Session has no signer.');}},scope);
  const lanes=new Map<string,Lane>();
  // Byte bets need a managed wallet or a browser signer; without either its positions are still read.
  const byteClient=client??(signer?new PhantomInstructionClient(signer,transport,wallet,BYTE_INTENTS_PATH):null);
  if(config.execution==='solana')lanes.set(BYTE_PROVIDER_ID,{account:new PlotAccountClient(transport,wallet,BYTE_PROVIDER_ID),intents:byteClient?new ManagedIntentClient(this.options.stateStore,transport,`${scope}.${BYTE_PROVIDER_ID}`,wallet,byteClient,(ix,request)=>validateBytePlaceBet(ix,request,this.byteMarket(request)?.venue?.account),BYTE_INTENTS_PATH):null});
  // Phantom broadcasts a bounty on its own route, so it gets its own client.
  const bountyClient=client??(signer?new PhantomInstructionClient(signer,transport,wallet,BYTE_INCENTIVES_PATH,BOUNTY_NOT_SENT):null);
  const bounty=config.execution==='solana'&&bountyClient?new ManagedIntentClient(this.options.stateStore,transport,`${scope}.${BYTE_PROVIDER_ID}.incentive`,wallet,bountyClient,validateByteIncentive,BYTE_INCENTIVES_PATH):null;
  const session:ActiveSession={wallet,transport,account:new PlotAccountClient(transport,wallet),intents,lanes,bounty,managed:!!client};
  const intent=await this.currentIntent(session,null);
  // A later login, such as the wallet becoming ready, replaces this one.
  if(login!==this.lastLogin)return this.snapshot();
  if(this.active?.wallet!==wallet)this.extraMarkets.clear();
  this.readOnly=config.execution==='solana'&&!client&&!signer;
  this.intentLane=intent.lane;
  this.intentCache=intent.state;
  this.active=session;
  return this.snapshot();
 }

 private byteMarket(request:PlotRequest){
  return this.marketsCache.find(m=>m.providerId===BYTE_PROVIDER_ID&&m.marketIdentity===request.parameters.marketIdentity);
 }

 /** The operation of the lane with one pending; if none, of the last lane used. */
 private async currentIntent(session:ActiveSession,last:string|null):Promise<{lane:string|null;state:IntentState|null}> {
  const lanes:[string|null,Intents][]=[[null,session.intents]];
  for(const [id,lane] of session.lanes)if(lane.intents)lanes.push([id,lane.intents]);
  const states=await Promise.all(lanes.map(([,intents])=>intents.state()));
  const pending=states.findIndex(intentPending),index=pending>=0?pending:Math.max(0,lanes.findIndex(([id])=>id===last));
  return {lane:lanes[index][0],state:states[index]};
 }

 private intentsOf(session:ActiveSession,lane:string|null):Intents {
  const intents=lane===null?session.intents:session.lanes.get(lane)?.intents;
  if(!intents)throw new Error('This market cannot take bets.');
  return intents;
 }

 /** The lane that takes bets on a market, or null when this session cannot bet on it. */
 private route(market:PlotReadMarket):{lane:string|null;account:PlotAccount|null;intents:Intents}|null {
  const current=this.active;
  if(!current)return null;
  if(!market.providerId||market.providerId===this.provider?.id)return {lane:null,account:this.accountCache,intents:current.intents};
  const lane=current.lanes.get(market.providerId);
  if(!lane?.intents||!market.venue)return null;
  return {lane:market.providerId,account:this.laneAccounts[market.providerId]??null,intents:lane.intents};
 }

 /** Whether this session can bet on the market now, with the account of the market's lane. */
 predictionAvailable(marketId:string):boolean {
  const market=this.marketsCache.find(m=>m.id===marketId),route=market&&this.route(market);
  return !!market&&!!route&&(route.lane!==null||!this.readOnly)&&predictionAvailable(route.account,market);
 }

 /** `marketsMaxAge` reuses the market list when it was asked that recently (ms), as on the first load.
  *  `onMarkets` gets the markets as soon as they arrive, without waiting for the account. */
 async refresh(marketsMaxAge=0,onMarkets?:(snapshot:PlotControllerSnapshot)=>void):Promise<PlotControllerSnapshot> {
  if(!this.options.base)return this.snapshot();
  if(!this.active)return this.loadPublic();
  const current=this.active,read=++this.lastRead;
  const markets=this.marketsRead&&Date.now()-this.marketsRead.at<marketsMaxAge?this.marketsRead.done:this.readMarkets();
  if(onMarkets)void markets.then(()=>onMarkets(this.snapshot()),()=>{});
  // A lane is read first to find older bets, then while it has positions or the feed has its markets, and a failed one again after a while.
  // If it fails, the default lane still works.
  const seen=this.laneReads?.wallet===current.wallet?this.laneReads.lanes:new Map<string,{positions:boolean}|{failedAt:number}>();
  const lanes=Promise.all([...current.lanes].map(async([id,lane])=>{
   const last=seen.get(id),due=!last||('positions' in last?last.positions:Date.now()-last.failedAt>=LANE_RETRY_MS);
   const hasMarkets=()=>this.marketsCache.some(m=>m.providerId===id);
   // The previous feed already had this lane's markets: read it alongside the new feed instead of after it.
   if(!due&&!hasMarkets()&&!await markets.then(hasMarkets))return [];
   return [[id,await lane.account.read().catch(()=>null)] as const];
  })).then(found=>found.flat());
  const [account,,intent,laneAccounts]=await Promise.all([
   current.account.read(),
   markets,
   this.currentIntent(current,this.intentLane),
   lanes,
  ]);
  await this.readExtraMarkets(current.wallet,[account,...laneAccounts.map(([,lane])=>lane)].flatMap(a=>a?.positions.map(p=>p.marketId)??[]));
  // A read that started earlier may finish later; it must not undo a newer one.
  if(this.active?.wallet!==current.wallet||read<this.appliedRead)return this.snapshot();
  this.appliedRead=read;
  this.accountCache=account;
  this.laneAccounts={...this.laneAccounts,...Object.fromEntries(laneAccounts)};
  // A lane that had positions keeps being read on every refresh after a failure, so a blip never hides its bets for long.
  for(const [id,lane] of laneAccounts){const last=seen.get(id);seen.set(id,lane?{positions:lane.positions.length>0}:last&&'positions' in last&&last.positions?last:{failedAt:Date.now()});}
  this.laneReads={wallet:current.wallet,lanes:seen};
  // The wallet may have become ready meanwhile; its own operations are the ones that count.
  if(this.active===current){this.intentLane=intent.lane;this.intentCache=intent.state;}
  return this.snapshot();
 }

 private requireActive():ActiveSession {
  if(!this.active)throw new Error('Sign in with your wallet first.');
  return this.active;
 }

 /** Keeps the operation's new state; only a finished one changes the balance, so only then read again. */
 private async applyIntent(state:IntentState):Promise<PlotControllerSnapshot> {
  this.intentCache=state;
  if(!intentFinished(state))return this.snapshot();
  // The operation already ended: a failing read must not make it look failed.
  try{return await this.refresh();}catch{return this.snapshot();}
 }

 /**
  * Lets the server fund this wallet's first bet in a market while the user types the amount.
  * Best effort: the bet works the same if this fails or the server does not support it.
  */
 warmPrediction(marketId:string):void {
  const current=this.active,market=this.marketsCache.find(m=>m.id===marketId);
  if(!current||!(current.intents instanceof ManagedIntentClient)||!market||(market.providerId&&market.providerId!==this.provider?.id)||!this.accountCache||!predictionAvailable(this.accountCache,market))return;
  const key=`${current.wallet}|${market.marketIdentity}`;
  if(this.warmed.has(key)||this.accountCache.positions.some(p=>p.marketId===market.id))return;
  this.warmed.add(key);
  void current.transport.request(`${MANAGED_INTENTS_PATH}/warm`,{method:'POST',body:JSON.stringify({wallet:current.wallet,marketIdentity:market.marketIdentity})}).catch(()=>{});
 }

 async preparePrediction(rawInput:PlotPredictionInput):Promise<PlotControllerSnapshot> {
  const input=validatePredictionArgs(rawInput);
  if(this.provider?.execution==='solana')this.signingPolicy();
  const current=this.requireActive();
  const market=this.marketsCache.find(m=>m.id===input.marketId),route=market&&this.route(market);
  if(!market||!route||!route.account||!predictionAvailable(route.account,market))throw new Error('Market not confirmed yet.');
  const account=route.account;
  const option=market.options.find(o=>o.id===input.optionId);
  if(!option||option.optionIndex===null)throw new Error('Pick a confirmed option.');
  const position=account.positions.find(p=>p.marketId===market.id);
  if(position&&position.optionId!==option.id)throw new Error('You already picked another option in this market.');
  if(route.lane===null){if(!accountFinalized(account)||BigInt(input.amount)>BigInt(account.balance))throw new Error('Invalid amount or insufficient PLOT balance.');}
  else assertVenueLimits(market,input.amount);
  const request={
   wallet:current.wallet,
   operation:'place_prediction' as const,
   parameters:{
    marketIdentity:market.marketIdentity,
    option:option.optionIndex,
    amount:input.amount,
    sequence:position?.sequence??'0',
   },
  };
  return this.startIntent(route.lane,route.intents,request,current.managed?shownBet(market,account,option.id):undefined);
 }

 private async startIntent(lane:string|null,intents:Intents,request:PlotRequest,shown?:ShownBet):Promise<PlotControllerSnapshot> {
  this.intentLane=lane;
  await intents.start(this.options.randomId(),request,shown);
  this.intentCache=await intents.state();
  return this.snapshot();
 }

 /** `onSigned` receives the pending operation as soon as it is signed, before the server confirms it. */
 async signAndSubmitIntent(onSigned?:(snapshot:PlotControllerSnapshot)=>void):Promise<PlotControllerSnapshot> {
  if(this.provider?.execution==='solana')this.signingPolicy();
  return this.applyIntent(await this.intentsOf(this.requireActive(),this.intentLane).signAndSubmit(state=>{this.intentCache=state;onSigned?.(this.snapshot());}));
 }

 async reconcileIntent():Promise<PlotControllerSnapshot> {
  return this.applyIntent(await this.intentsOf(this.requireActive(),this.intentLane).reconcile());
 }

 /** Whether this session can add a bounty to the market now: the market takes them, is open, and the wallet can sign. */
 incentiveAvailable(marketId:string):boolean {
  const market=this.marketsCache.find(m=>m.id===marketId);
  return !!market?.incentives?.canAdd&&marketOpen(market)&&!!this.active?.bounty&&!this.readOnly;
 }

 /** The window the venue allows for a bounty on the option. Nothing is charged by asking. */
 async incentiveQuote(marketId:string,outcomeId:string):Promise<IncentiveQuote> {
  const current=this.requireActive(),market=this.marketsCache.find(m=>m.id===marketId);
  if(!market)throw new Error(BOUNTY_CLOSED);
  const raw=await current.transport.request(`/api/plot/v1/markets/${encodeURIComponent(market.broadcasterId)}/${encodeURIComponent(market.predictionId)}/incentive-quote?option=${encodeURIComponent(outcomeId)}`,{method:'GET',signal:AbortSignal.timeout(20_000)})
   .catch((error:unknown)=>{throw httpStatus(error)===503?new Error(BOUNTY_UNAVAILABLE):error;});
  const units=(value:unknown):value is string=>typeof value==='string'&&/^(0|[1-9][0-9]{0,19})$/.test(value);
  if(!record(raw)||raw.outcomeId!==outcomeId||typeof raw.open!=='boolean'||!units(raw.minUnits)||!units(raw.maxUnits)||typeof raw.deadline!=='string'||!Number.isFinite(Date.parse(raw.deadline)))throw new Error(BOUNTY_UNAVAILABLE);
  return {outcomeId,open:raw.open,minUnits:raw.minUnits,maxUnits:raw.maxUnits,deadline:raw.deadline};
 }

 /**
  * Adds a bounty to the market's backable option: prepares the transfer, validates it is exactly the one asked for,
  * signs it and reports how Byte's registration went. A bounty still confirming is checked first and blocks a new one.
  */
 async addIncentive(input:{marketId:string;outcomeId:string;amount:string},onSigned?:()=>void):Promise<{registration:IncentiveRegistration|'failed'}> {
  const current=this.requireActive(),bounty=current.bounty,market=this.marketsCache.find(m=>m.id===input.marketId);
  if(!bounty||!market||!this.incentiveAvailable(market.id))throw new Error(BOUNTY_CLOSED);
  const option=market.options.find(o=>o.id===input.outcomeId);
  if(!option||option.optionIndex===null||market.incentives?.backedOutcomeId!==option.id)throw new Error('This option does not take bounties.');
  if(!/^[1-9][0-9]{0,19}$/.test(input.amount))throw new Error(BOUNTY_PREPARE_FAILED);
  const previous=await bounty.state();
  if(intentPending(previous)&&intentPending(await bounty.reconcile().catch(()=>previous)))throw new Error(BOUNTY_PENDING);
  await bounty.start(this.options.randomId(),{wallet:current.wallet,operation:'add_incentive',parameters:{marketIdentity:market.marketIdentity,option:option.optionIndex,amount:input.amount}}).catch((error:unknown)=>{
   const status=httpStatus(error),code=errorCode(error);
   if(error instanceof Error&&error.message==='Invalid Byte bounty.'||status===422)throw new Error(BOUNTY_PREPARE_FAILED);
   // A 409 is a closed market or window, or a reused key (nothing prepared either way); a 503, paused bounties or Byte down.
   if(status===409)throw new Error(code==='idempotency_conflict'?BOUNTY_PREPARE_FAILED:BOUNTY_CLOSED);
   if(status===503)throw new Error(code==='incentives_paused'?BOUNTY_PAUSED:BOUNTY_UNAVAILABLE);
   throw error;
  });
  let state:IntentState;
  try{state=await bounty.signAndSubmit(()=>onSigned?.());}
  catch(error){
   // Signed and maybe sent: the server verifies it and the worker registers it, so it is not a failure to show. A Phantom
   // broadcast with an unknown outcome (5xx, 409, a cut) only has the wallet's reference, which reconcile looks up.
   const after=await bounty.state();
   if(!intentPending(after)||!(after.signature??after.providerRef))throw error;
   return {registration:'pending'};
  }
  const registration=await this.bountyRegistration(current,state,'pending');
  // The totals and the USDC balance changed.
  await this.refresh().catch(()=>{});
  return {registration};
 }

 /** How the server reports a signed bounty: failed (nothing charged), or its registration with Byte; `unknown` if it does not answer. */
 private async bountyRegistration(current:ActiveSession,state:IntentState,unknown:IncentiveRegistration):Promise<IncentiveRegistration|'failed'> {
  if(['failed','expired_absent'].includes(state.stage))return 'failed';
  const found=await current.transport.request(`${BYTE_INCENTIVES_PATH}/${encodeURIComponent(state.id!)}`,{method:'GET'}).catch(()=>null);
  return record(found)&&found.status==='failed'?'failed':record(found)&&registrations.includes(found.registration as IncentiveRegistration)?found.registration as IncentiveRegistration:unknown;
 }

 /**
  * The last bounty this session signed, as the server sees it now: a send still confirming is reconciled first (the same
  * signature is submitted again). Null when nothing was signed; `marketId` is null while its market is not listed. Call it
  * on load and while the registration is `prepared` or `pending`.
  */
 async incentiveStatus():Promise<{marketId:string|null;outcomeId:string|null;amount:string;registration:IncentiveRegistration|'failed'}|null> {
  const current=this.active,bounty=current?.bounty;
  if(!current||!bounty)return null;
  const saved=await bounty.state(),pending=intentPending(saved);
  // Never signed (or proven unsent and retried): nothing was charged and there is nothing to follow.
  if(!saved?.id||saved.request.operation!=='add_incentive'||saved.stage!=='failed'&&!saved.signature&&!pending)return null;
  const state=pending?await bounty.reconcile().catch(()=>saved):saved;
  const {marketIdentity,option,amount}=state.request.parameters as {marketIdentity:string;option:number;amount:string};
  const market=this.marketsCache.find(m=>m.providerId===BYTE_PROVIDER_ID&&m.marketIdentity===marketIdentity),outcome=market?.options.find(o=>o.optionIndex===option);
  const registration=await this.bountyRegistration(current,state,'prepared');
  // Final on the server (a rejection may leave the intent unverified): it stops blocking the next bounty.
  if(intentPending(state)&&(registration==='registered'||registration==='rejected'||registration==='failed'))await bounty.finish(state.id!,registration==='failed'?'failed':'confirmed');
  return {marketId:market&&outcome?market.id:null,outcomeId:outcome?.id??null,amount,registration};
 }
}

/** Same limits and copy as the bet sheet; the server checks them again. */
function assertVenueLimits(market:PlotReadMarket,amount:string){
 const venue=market.venue;
 if(!venue)throw new Error('Market not confirmed yet.');
 const value=BigInt(amount),min=BigInt(venue.minBet),max=BigInt(venue.maxBet);
 const total=market.options.reduce((sum,o)=>sum+BigInt(o.stake??'0'),0n),left=BigInt(venue.maxPool)>total?BigInt(venue.maxPool)-total:0n;
 if(value<min)throw new Error(`Minimum bet is ${usdc(min)} USDC.`);
 if(value>max)throw new Error(`Maximum bet is ${usdc(max)} USDC.`);
 if(value>left)throw new Error(`This market can take up to ${usdc(left)} USDC more.`);
}
