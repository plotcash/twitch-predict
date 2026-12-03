import {ServiceIntentClient,providerConfig} from '../markets/client.js';
import type {ProviderConfig} from '../markets/provider.js';
import {Buffer} from 'buffer';
import {PublicKey} from '@solana/web3.js';
import type {Transaction} from '@solana/web3.js';
import {PlotSessionClient,type PlotSessionStore} from './plot-session-client.js';
import {PlotAccountClient,plotTransport,type PlotAccount,type PlotAuthenticatedTransport} from './plot-account-client.js';
import {PlotHttpReadClient,type PlotReadMarket} from './plot-read-client.js';
import {PlotHttpIntentApi,PlotIntentController,type IntentState,type PlotRequest} from './plot-intent-client.js';
import {PlotWalletSigner} from './plot-transaction-signer.js';
import type {PlotSigningPolicy} from './plot-transaction-policy.js';
import type {PlotStorage} from './storage.js';
import {accountFinalized,claimAvailable,intentFinished,predictionAvailable} from './plot-action-guards.js';
import {apiSolBroadcaster} from './sol-broadcast.js';
import {SolPurchaseClient,type SolPurchase,type SolPurchaseBroadcast} from './sol-purchase.js';
import {MANAGED_INTENTS_PATH,ManagedIntentClient,ManagedPurchaseClient,validateManagedInstruction,type ManagedWalletClient} from './managed-wallet.js';
import {
 isDecimalU64,
 validateClaimArgs,
 validatePackageId,
 validatePredictionArgs,
 type PlotClaimInput,
 type PlotPackageId,
 type PlotPackageOffer,
 type PlotPredictionInput,
} from './ui-bridge.js';

export interface PlotUnifiedWallet {
 connect():Promise<{publicKey:PublicKey}>;
 signMessage(message:Uint8Array,expectedWallet:string):Promise<Uint8Array>;
 signTransaction(tx:Transaction):Promise<Transaction>;
 disconnect?():Promise<void>;
}

export interface PlotControllerSnapshot {
 wallet:string|null;
 readOnly:boolean;
 usdcEnabled:boolean;
 account:PlotAccount|null;
 markets:PlotReadMarket[];
 packages:PlotPackageOffer[];
 purchase:SolPurchase|null;
 intent:IntentState|null;
}

const DEFAULT_PACKAGES:PlotPackageOffer[]=[
 {id:'small',plot:'600',lamports:null,usdc:null},
 {id:'medium',plot:'400',lamports:null,usdc:null},
];

function encodeScope(base:string,wallet:string):string {
 return Buffer.from(`${base}|${wallet}`,'utf8').toString('base64').replace(/\+/g,'-').replace(/\//g,'_').replace(/=+$/,'');
}

function parsePackages(raw:unknown):PlotPackageOffer[] {
 if(!raw||typeof raw!=='object'||!('packages' in raw)||!Array.isArray((raw as {packages:unknown}).packages))return DEFAULT_PACKAGES;
 const parsed:PlotPackageOffer[]=[];
 for(const item of (raw as {packages:unknown[]}).packages){
  if(!item||typeof item!=='object')continue;
  const r=item as Record<string,unknown>;
  if((r.id==='small'||r.id==='medium')&&isDecimalU64(r.plot,false)&&(r.lamports===null||isDecimalU64(r.lamports,false))){
   parsed.push({id:r.id,plot:r.plot,lamports:r.lamports as string|null,usdc:r.usdc===null||r.usdc===undefined?null:(isDecimalU64(r.usdc,false)?r.usdc:null)});
  }
 }
 return parsed.length===2?parsed:DEFAULT_PACKAGES;
}

type ActiveSession={
 wallet:string;
 transport:PlotAuthenticatedTransport;
 adapter:PlotUnifiedWallet;
 account:PlotAccountClient;
 intents:PlotIntentController|ManagedIntentClient|ServiceIntentClient;
 solPurchase:SolPurchaseClient|ManagedPurchaseClient;
 usdcPurchase:ManagedPurchaseClient|null;
 purchase:SolPurchaseClient|ManagedPurchaseClient;
};

/** Browser PLOT session, purchase, prediction, and claim coordinator. */
export class PlotClientController {
 private active:ActiveSession|null=null;
 private provider:ProviderConfig|null=null;
 private async configuration(){return this.provider??=await providerConfig(this.options.base,this.fetcher);}
 private signingPolicy(){const config=this.provider;if(config?.execution!=='solana')return this.options.signingPolicy();if(!config.program||!config.mint)throw new Error('Missing signing configuration');return {program:new PublicKey(config.program),mint:new PublicKey(config.mint)};}
 private readOnly=false;
 private marketsCache:PlotReadMarket[]=[];
 private packagesCache:PlotPackageOffer[]=DEFAULT_PACKAGES;
 private accountCache:PlotAccount|null=null;
 private purchaseCache:SolPurchase|null=null;
 private intentCache:IntentState|null=null;
 private lastRead=0;
 private appliedRead=0;
 private lastLogin=0;
 private readonly warmed=new Set<string>();

 constructor(
  private readonly options:{
   base:string;
   sessionStore:PlotSessionStore;
   stateStore:PlotStorage;
   broadcaster?:SolPurchaseBroadcast;
   signingPolicy:()=>PlotSigningPolicy;
   randomId:()=>string;
   /** Reads the purchase packages with every refresh. Only the screens that sell PLOT need them. */
   packages?:boolean;
   fetchImpl?:typeof fetch;
  }
 ){}

 private get fetcher():typeof fetch {
  return this.options.fetchImpl??((url,init)=>fetch(url,init));
 }

 private readPackages():Promise<PlotPackageOffer[]> {
  if(!this.options.packages)return Promise.resolve(this.packagesCache);
  return this.fetcher(`${this.options.base}/api/plot/v1/packages`,{headers:{accept:'application/json'}})
   .then(async r=>r.ok?parsePackages(await r.json()):this.packagesCache)
   .catch(()=>this.packagesCache);
 }

 snapshot():PlotControllerSnapshot {
  return {
   wallet:this.active?.wallet??null,
   readOnly:this.readOnly,
   usdcEnabled:!!this.active?.usdcPurchase&&this.packagesCache.some(offer=>offer.usdc!==null),
   account:this.accountCache,
   markets:this.marketsCache,
   packages:this.packagesCache,
   purchase:this.purchaseCache,
   intent:this.intentCache,
  };
 }

 async loadPublic():Promise<PlotControllerSnapshot> {
  if(!this.options.base)return this.snapshot();
  const readClient=new PlotHttpReadClient(this.options.base,(url,init)=>this.fetcher(url,init));
  const [markets,packages]=await Promise.all([
   readClient.markets(),
   this.readPackages(),
  ]);
  this.marketsCache=markets;
  this.packagesCache=packages;
  return this.snapshot();
 }

 private transactionSigner(adapter:PlotUnifiedWallet){
  return {sign:(tx:string,expected:string,request:Parameters<PlotWalletSigner['sign']>[2])=>new PlotWalletSigner(adapter,this.signingPolicy()).sign(tx,expected,request)};
 }

 async login(adapter:PlotUnifiedWallet):Promise<PlotControllerSnapshot> {
  if(!this.options.base)throw new Error('Configure the server under Connection first.');
  await this.configuration();
  const session=new PlotSessionClient(this.options.base,adapter,this.options.sessionStore,(url,init)=>this.fetcher(url,init));
  const {wallet}=await session.login();
  const transport=plotTransport(this.options.base,()=>session.token(wallet),(url,init)=>this.fetcher(url,init));
  const scope=encodeScope(this.options.base,wallet);
  const signer=this.transactionSigner(adapter);
  const broadcaster=this.options.broadcaster??apiSolBroadcaster(this.options.base,()=>session.token(wallet),(url,init)=>this.fetcher(url,init));
  this.readOnly=false;
  const solPurchase=new SolPurchaseClient(this.options.stateStore,transport,scope,wallet,adapter,broadcaster);
  this.active={wallet,transport,adapter,account:new PlotAccountClient(transport,wallet),intents:new PlotIntentController(this.options.stateStore,new PlotHttpIntentApi(transport),signer,scope),solPurchase,usdcPurchase:null,purchase:solPurchase};
  return this.refresh();
 }

 /**
  * Opens a session the server already issued. With a managed `client` or a browser `signer` it can bet;
  * with neither it only reads. Opening it never prompts the wallet: that happens when signing.
  */
 async loginWithSession(input:{wallet:string;token:string;client?:ManagedWalletClient;signer?:PlotUnifiedWallet;refresh?:boolean}):Promise<PlotControllerSnapshot> {
  if(!this.options.base)throw new Error('Configure the server under Connection first.');
  const login=++this.lastLogin;
  const config=await this.configuration();
  if(config.execution==='solana'&&!/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(input.wallet)||!/^[a-f0-9]{64}$/.test(input.token))throw new Error('The managed wallet session is invalid.');
  const {wallet,token,client,signer}=input;
  const adapter=signer??{
   connect:async()=>({publicKey:new PublicKey(wallet)}),
   signMessage:async()=>{throw new Error('La wallet gestionada no firma mensajes.');},
   signTransaction:async()=>{throw new Error('The managed wallet does not sign transactions; use its actions.');},
  } as unknown as PlotUnifiedWallet;
  const transport=plotTransport(this.options.base,()=>Promise.resolve(token),(url,init)=>this.fetcher(url,init));
  const scope=encodeScope(this.options.base,wallet);
  const solPurchase=client?new ManagedPurchaseClient(this.options.stateStore,transport,scope,wallet,client):new SolPurchaseClient(this.options.stateStore,transport,scope,wallet,adapter,signer?this.options.broadcaster??apiSolBroadcaster(this.options.base,()=>Promise.resolve(token),(url,init)=>this.fetcher(url,init)):{send:async():Promise<string>=>{throw new Error('Session has no signer.');},expiredAbsent:async():Promise<boolean>=>{throw new Error('Session has no signer.');}});
  const usdcPurchase=client?new ManagedPurchaseClient(this.options.stateStore,transport,scope,wallet,client,'USDC','4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU'):null;
  const pendingUsdc=await usdcPurchase?.state();
  const purchase=pendingUsdc&&!['finalized','expired_absent'].includes(pendingUsdc.stage)?usdcPurchase!:solPurchase;
  const intents=config.execution!=='solana'?new ServiceIntentClient(transport,this.options.stateStore,scope,config):client?new ManagedIntentClient(this.options.stateStore,transport,scope,wallet,client,(ix,request)=>validateManagedInstruction(ix,request,this.signingPolicy())):new PlotIntentController(this.options.stateStore,new PlotHttpIntentApi(transport),signer?this.transactionSigner(signer):{sign:async():Promise<string>=>{throw new Error('Session has no signer.');}},scope);
  const intent=await intents.state();
  // A later login, such as the wallet becoming ready, replaces this one.
  if(login!==this.lastLogin)return this.snapshot();
  this.readOnly=config.execution==='solana'&&!client&&!signer;
  this.intentCache=intent;
  this.active={wallet,transport,adapter,account:new PlotAccountClient(transport,wallet),intents,solPurchase,usdcPurchase,purchase};
  if(input.refresh===false)return this.snapshot();
  // The session is already valid; a failing read must not undo the login.
  try{return await this.refresh();}catch{return this.snapshot();}
 }
 async disconnect():Promise<PlotControllerSnapshot> {
  const current=this.active;
  this.lastLogin++;
  this.active=null;
  this.readOnly=false;
  this.accountCache=null;
  this.purchaseCache=null;
  this.intentCache=null;
  if(current?.adapter.disconnect)await current.adapter.disconnect();
  return this.snapshot();
 }

 async refresh():Promise<PlotControllerSnapshot> {
  if(!this.options.base)return this.snapshot();
  if(!this.active)return this.loadPublic();
  const current=this.active,read=++this.lastRead;
  const readClient=new PlotHttpReadClient(this.options.base,(url,init)=>this.fetcher(url,init));
  const [account,markets,intent,purchase,packages]=await Promise.all([
   current.account.read(),
   readClient.markets(),
   current.intents.state(),
   current.purchase.state(),
   this.readPackages(),
  ]);
  // A read that started earlier may finish later; it must not undo a newer one.
  if(this.active?.wallet!==current.wallet||read<this.appliedRead)return this.snapshot();
  this.appliedRead=read;
  this.accountCache=account;
  this.marketsCache=markets;
  // The wallet may have become ready meanwhile; its own operations are the ones that count.
  if(this.active===current){this.intentCache=intent;this.purchaseCache=purchase;}
  this.packagesCache=packages;
  return this.snapshot();
 }

 private requireActive():ActiveSession {
  if(!this.active)throw new Error('Sign in with your wallet first.');
  return this.active;
 }

 async startPurchase(rawPack:PlotPackageId,currency:'SOL'|'USDC'='SOL'):Promise<PlotControllerSnapshot> {
  const pack=validatePackageId(rawPack);
  if(currency!=='SOL'&&currency!=='USDC')throw new Error('Invalid currency.');
  const current=this.requireActive();
  const target=currency==='USDC'?current.usdcPurchase:current.solPurchase;
  if(!target)throw new Error('USDC is not available for this session.');
  const other=currency==='USDC'?current.solPurchase:current.usdcPurchase;
  const otherOrder=other?await other.state():null;
  if(otherOrder&&!['finalized','expired_absent'].includes(otherOrder.stage))throw new Error('A purchase is pending in the other currency.');
  current.purchase=target;
  await target.start(this.options.randomId(),pack);
  await target.quote();
  return this.refresh();
 }

 async abandonPurchase():Promise<PlotControllerSnapshot> {
  await this.requireActive().purchase.abandon();
  return this.refresh();
 }

 async resumePurchase():Promise<PlotControllerSnapshot> {
  await this.requireActive().purchase.resume();
  return this.refresh();
 }

 async quotePurchase():Promise<PlotControllerSnapshot> {
  await this.requireActive().purchase.quote();
  return this.refresh();
 }

 async payPurchase():Promise<PlotControllerSnapshot> {
  await this.requireActive().purchase.pay();
  return this.refresh();
 }

 async retryPurchaseBroadcast():Promise<PlotControllerSnapshot> {
  await this.requireActive().purchase.retryBroadcast();
  return this.refresh();
 }

 async expirePurchaseAbsent():Promise<PlotControllerSnapshot> {
  await this.requireActive().purchase.expireAbsent();
  return this.refresh();
 }

 async reconcilePurchase():Promise<PlotControllerSnapshot> {
  await this.requireActive().purchase.reconcile();
  return this.refresh();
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

 async resumeIntent():Promise<PlotControllerSnapshot> {
  const current=this.requireActive();
  await current.intents.resumePreparation();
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
