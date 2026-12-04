import {ServiceIntentClient,providerConfig} from '../markets/client.js';
import type {ProviderConfig} from '../markets/provider.js';
import {Buffer} from 'buffer';
import {PublicKey} from '@solana/web3.js';
import type {Transaction} from '@solana/web3.js';
import {PlotAccountClient,plotTransport,type PlotAccount,type PlotAuthenticatedTransport} from './plot-account-client.js';
import {PlotHttpReadClient,type PlotReadMarket} from './plot-read-client.js';
import {PlotHttpIntentApi,PlotIntentController,type IntentState,type PlotRequest} from './plot-intent-client.js';
import {PlotWalletSigner} from './plot-transaction-signer.js';
import type {PlotSigningPolicy} from './plot-transaction-policy.js';
import type {PlotStorage} from './storage.js';
import {accountFinalized,claimAvailable,intentFinished,predictionAvailable} from './plot-action-guards.js';
import {MANAGED_INTENTS_PATH,ManagedIntentClient,validateManagedInstruction,type ManagedWalletClient} from './managed-wallet.js';
import {
 validateClaimArgs,
 validatePredictionArgs,
 type PlotClaimInput,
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
 account:PlotAccount|null;
 markets:PlotReadMarket[];
 /** False until the first market list arrives: an empty `markets` then means loading, not none. */
 marketsLoaded:boolean;
 intent:IntentState|null;
}

function encodeScope(base:string,wallet:string):string {
 return Buffer.from(`${base}|${wallet}`,'utf8').toString('base64').replace(/\+/g,'-').replace(/\//g,'_').replace(/=+$/,'');
}

type ActiveSession={
 wallet:string;
 transport:PlotAuthenticatedTransport;
 account:PlotAccountClient;
 intents:PlotIntentController|ManagedIntentClient|ServiceIntentClient;
};

/** Browser PLOT session, prediction and claim coordinator. */
export class PlotClientController {
 private active:ActiveSession|null=null;
 private provider:ProviderConfig|null=null;
 private async configuration(){return this.provider??=await providerConfig(this.options.base,this.fetcher);}
 private signingPolicy():PlotSigningPolicy{const config=this.provider;if(config?.execution!=='solana'||!config.program||!config.mint)throw new Error('Missing signing configuration');return {program:new PublicKey(config.program),mint:new PublicKey(config.mint)};}
 private readOnly=false;
 private marketsCache:PlotReadMarket[]=[];
 private marketsLoaded=false;
 private accountCache:PlotAccount|null=null;
 private intentCache:IntentState|null=null;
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

 snapshot():PlotControllerSnapshot {
  return {
   wallet:this.active?.wallet??null,
   readOnly:this.readOnly,
   account:this.accountCache,
   markets:this.marketsCache,
   marketsLoaded:this.marketsLoaded,
   intent:this.intentCache,
  };
 }

 async loadPublic():Promise<PlotControllerSnapshot> {
  if(!this.options.base)return this.snapshot();
  await this.readMarkets();
  return this.snapshot();
 }

 /** Each read applies on its own, so a slow account read never holds the markets back. */
 private readMarkets():Promise<void> {
  const read={at:Date.now(),done:Promise.resolve()};
  read.done=new PlotHttpReadClient(this.options.base,(url,init)=>this.fetcher(url,init)).markets().then(markets=>{
   if(!this.marketsRead||read.at>=this.marketsRead.at)this.marketsCache=markets;
   this.marketsLoaded=true;
  },error=>{if(this.marketsRead===read)this.marketsRead=null;throw error;});
  this.marketsRead=read;
  return read.done;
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
  const intent=await intents.state();
  // A later login, such as the wallet becoming ready, replaces this one.
  if(login!==this.lastLogin)return this.snapshot();
  this.readOnly=config.execution==='solana'&&!client&&!signer;
  this.intentCache=intent;
  this.active={wallet,transport,account:new PlotAccountClient(transport,wallet),intents};
  return this.snapshot();
 }

 /** `marketsMaxAge` reuses the market list when it was asked that recently (ms), as on the first load.
  *  `onMarkets` gets the markets as soon as they arrive, without waiting for the account. */
 async refresh(marketsMaxAge=0,onMarkets?:(snapshot:PlotControllerSnapshot)=>void):Promise<PlotControllerSnapshot> {
  if(!this.options.base)return this.snapshot();
  if(!this.active)return this.loadPublic();
  const current=this.active,read=++this.lastRead;
  const markets=this.marketsRead&&Date.now()-this.marketsRead.at<marketsMaxAge?this.marketsRead.done:this.readMarkets();
  if(onMarkets)void markets.then(()=>onMarkets(this.snapshot()),()=>{});
  const [account,,intent]=await Promise.all([
   current.account.read(),
   markets,
   current.intents.state(),
  ]);
  // A read that started earlier may finish later; it must not undo a newer one.
  if(this.active?.wallet!==current.wallet||read<this.appliedRead)return this.snapshot();
  this.appliedRead=read;
  this.accountCache=account;
  // The wallet may have become ready meanwhile; its own operations are the ones that count.
  if(this.active===current)this.intentCache=intent;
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
  if(!current||!(current.intents instanceof ManagedIntentClient)||!market||!this.accountCache||!predictionAvailable(this.accountCache,market))return;
  const key=`${current.wallet}|${market.marketIdentity}`;
  if(this.warmed.has(key)||this.accountCache.positions.some(p=>p.marketId===market.id))return;
  this.warmed.add(key);
  void current.transport.request(`${MANAGED_INTENTS_PATH}/warm`,{method:'POST',body:JSON.stringify({wallet:current.wallet,marketIdentity:market.marketIdentity})}).catch(()=>{});
 }

 async preparePrediction(rawInput:PlotPredictionInput):Promise<PlotControllerSnapshot> {
  const input=validatePredictionArgs(rawInput);
  if(this.provider?.execution==='solana')this.signingPolicy();
  const current=this.requireActive();
  const market=this.marketsCache.find(m=>m.id===input.marketId);
  if(!market||!this.accountCache||!predictionAvailable(this.accountCache,market))throw new Error('Market not confirmed yet.');
  const option=market.options.find(o=>o.id===input.optionId);
  if(!option||option.optionIndex===null)throw new Error('Pick a confirmed option.');
  const position=this.accountCache.positions.find(p=>p.marketId===market.id);
  if(position&&position.optionId!==option.id)throw new Error('You already picked another option in this market.');
  if(!accountFinalized(this.accountCache)||BigInt(input.amount)>BigInt(this.accountCache.balance))throw new Error('Invalid amount or insufficient PLOT balance.');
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
  return this.startIntent(current,request);
 }

 async prepareClaim(rawInput:PlotClaimInput):Promise<PlotControllerSnapshot> {
  const input=validateClaimArgs(rawInput);
  if(this.provider?.execution==='solana')this.signingPolicy();
  const current=this.requireActive();
  const market=this.marketsCache.find(m=>m.id===input.marketId);
  if(!market||!this.accountCache||!claimAvailable(this.accountCache,market))throw new Error('No confirmed claim available.');
  return this.startIntent(current,{wallet:current.wallet,operation:'claim',parameters:{marketIdentity:market.marketIdentity}});
 }

 private async startIntent(current:ActiveSession,request:PlotRequest):Promise<PlotControllerSnapshot> {
  await current.intents.start(this.options.randomId(),request);
  this.intentCache=await current.intents.state();
  return this.snapshot();
 }

 /** `onSigned` receives the pending operation as soon as it is signed, before the server confirms it. */
 async signAndSubmitIntent(onSigned?:(snapshot:PlotControllerSnapshot)=>void):Promise<PlotControllerSnapshot> {
  if(this.provider?.execution==='solana')this.signingPolicy();
  return this.applyIntent(await this.requireActive().intents.signAndSubmit(state=>{this.intentCache=state;onSigned?.(this.snapshot());}));
 }

 async reconcileIntent():Promise<PlotControllerSnapshot> {
  return this.applyIntent(await this.requireActive().intents.reconcile());
 }
}
