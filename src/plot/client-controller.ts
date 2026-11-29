import {Buffer} from 'buffer';
import {PublicKey} from '@solana/web3.js';
import type {Transaction} from '@solana/web3.js';
import {PlotSessionClient,type PlotSessionStore} from '../../mobile/src/lib/plot-session-client.js';
import {PlotAccountClient,plotTransport,type PlotAccount} from '../../mobile/src/lib/plot-account-client.js';
import {PlotHttpReadClient,type PlotReadMarket} from '../../mobile/src/lib/plot-read-client.js';
import {PlotHttpIntentApi,PlotIntentController,type IntentState} from '../../mobile/src/lib/plot-intent-client.js';
import {PlotWalletSigner} from '../../mobile/src/lib/plot-transaction-signer.js';
import type {PlotSigningPolicy} from '../../mobile/src/lib/plot-transaction-policy.js';
import type {PlotStorage} from '../../mobile/src/lib/plot-fixture-client.js';
import {accountFinalized,claimAvailable,predictionAvailable} from '../../mobile/src/lib/plot-action-guards.js';
import {apiSolBroadcaster} from './sol-broadcast.js';
import {SolPurchaseClient,type SolPurchase,type SolPurchaseBroadcast} from './sol-purchase.js';
import {PollarIntentClient,PollarPurchaseClient,validatePollarInstruction,type PollarActionClient} from './pollar-actions.js';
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
 adapter:PlotUnifiedWallet;
 account:PlotAccountClient;
 intents:PlotIntentController|PollarIntentClient;
 solPurchase:SolPurchaseClient|PollarPurchaseClient;
 usdcPurchase:PollarPurchaseClient|null;
 purchase:SolPurchaseClient|PollarPurchaseClient;
};

/** Portable PLOT session, purchase, prediction, and claim coordinator shared by Web and Android. */
export class PlotClientController {
 private active:ActiveSession|null=null;
 private readOnly=false;
 private marketsCache:PlotReadMarket[]=[];
 private packagesCache:PlotPackageOffer[]=DEFAULT_PACKAGES;
 private accountCache:PlotAccount|null=null;
 private purchaseCache:SolPurchase|null=null;
 private intentCache:IntentState|null=null;

 constructor(
  private readonly options:{
   base:string;
   sessionStore:PlotSessionStore;
   stateStore:PlotStorage;
   broadcaster?:SolPurchaseBroadcast;
   signingPolicy:()=>PlotSigningPolicy;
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
   this.fetcher(`${this.options.base}/api/plot/v1/packages`,{headers:{accept:'application/json'}})
    .then(async r=>r.ok?parsePackages(await r.json()):DEFAULT_PACKAGES)
    .catch(()=>DEFAULT_PACKAGES),
  ]);
  this.marketsCache=markets;
  this.packagesCache=packages;
  return this.snapshot();
 }

 async login(adapter:PlotUnifiedWallet):Promise<PlotControllerSnapshot> {
  if(!this.options.base)throw new Error('Configurá primero el servidor en Conexión.');
  const session=new PlotSessionClient(this.options.base,adapter,this.options.sessionStore,(url,init)=>this.fetcher(url,init));
  const {wallet}=await session.login();
  const transport=plotTransport(this.options.base,()=>session.token(wallet),(url,init)=>this.fetcher(url,init));
  const scope=encodeScope(this.options.base,wallet);
  const signer={sign:(tx:string,expected:string,request:Parameters<PlotWalletSigner['sign']>[2])=>new PlotWalletSigner(adapter,this.options.signingPolicy()).sign(tx,expected,request)};
  const broadcaster=this.options.broadcaster??apiSolBroadcaster(this.options.base,()=>session.token(wallet),(url,init)=>this.fetcher(url,init));
  this.readOnly=false;
  const solPurchase=new SolPurchaseClient(this.options.stateStore,transport,scope,wallet,adapter,broadcaster);
  this.active={wallet,adapter,account:new PlotAccountClient(transport,wallet),intents:new PlotIntentController(this.options.stateStore,new PlotHttpIntentApi(transport),signer,scope),solPurchase,usdcPurchase:null,purchase:solPurchase};
  return this.refresh();
 }

 async loginWithSession(input:{wallet:string;token:string;client?:PollarActionClient}):Promise<PlotControllerSnapshot> {
  if(!this.options.base)throw new Error('Configurá primero el servidor en Conexión.');
  if(!/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(input.wallet)||!/^[a-f0-9]{64}$/.test(input.token))throw new Error('La sesión de Pollar no es válida.');
  const {wallet,token,client}=input;
  const adapter={
   connect:async()=>({publicKey:new PublicKey(wallet)}),
   signMessage:async()=>{throw new Error('La sesión de Pollar no firma mensajes.');},
   signTransaction:async()=>{throw new Error('La sesión de Pollar no firma transacciones; usá sus acciones.');},
  } as unknown as PlotUnifiedWallet;
  const transport=plotTransport(this.options.base,()=>Promise.resolve(token),(url,init)=>this.fetcher(url,init));
  const scope=encodeScope(this.options.base,wallet);
  this.readOnly=!client;
  const solPurchase=client?new PollarPurchaseClient(this.options.stateStore,transport,scope,wallet,client):new SolPurchaseClient(this.options.stateStore,transport,scope,wallet,adapter,{send:async():Promise<string>=>{throw new Error('Sesión sin firma.');},expiredAbsent:async():Promise<boolean>=>{throw new Error('Sesión sin firma.');}});
  const usdcPurchase=client?new PollarPurchaseClient(this.options.stateStore,transport,scope,wallet,client,'USDC','4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU'):null;
  const pendingUsdc=await usdcPurchase?.state();
  const purchase=pendingUsdc&&!['finalized','expired_absent'].includes(pendingUsdc.stage)?usdcPurchase!:solPurchase;
  this.active={wallet,adapter,account:new PlotAccountClient(transport,wallet),intents:client?new PollarIntentClient(this.options.stateStore,transport,scope,wallet,client,(ix,request)=>validatePollarInstruction(ix,request,this.options.signingPolicy())):new PlotIntentController(this.options.stateStore,new PlotHttpIntentApi(transport),{sign:async():Promise<string>=>{throw new Error('Sesión sin firma.');}},scope),solPurchase,usdcPurchase,purchase};
  // The session is already valid; a failing read must not undo the login.
  try{return await this.refresh();}catch{return this.snapshot();}
 }
 async disconnect():Promise<PlotControllerSnapshot> {
  const current=this.active;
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
  const current=this.active;
  const readClient=new PlotHttpReadClient(this.options.base,(url,init)=>this.fetcher(url,init));
  const [account,markets,intent,purchase,packages]=await Promise.all([
   current.account.read(),
   readClient.markets(),
   current.intents.state(),
   current.purchase.state(),
   this.fetcher(`${this.options.base}/api/plot/v1/packages`,{headers:{accept:'application/json'}})
    .then(async r=>r.ok?parsePackages(await r.json()):this.packagesCache)
    .catch(()=>this.packagesCache),
  ]);
  this.accountCache=account;
  this.marketsCache=markets;
  this.intentCache=intent;
  this.purchaseCache=purchase;
  this.packagesCache=packages;
  return this.snapshot();
 }

 private requireActive():ActiveSession {
  if(!this.active)throw new Error('Iniciá sesión con tu wallet primero.');
  return this.active;
 }

 async startPurchase(rawPack:PlotPackageId,currency:'SOL'|'USDC'='SOL'):Promise<PlotControllerSnapshot> {
  const pack=validatePackageId(rawPack);
  if(currency!=='SOL'&&currency!=='USDC')throw new Error('Moneda inválida.');
  const current=this.requireActive();
  const target=currency==='USDC'?current.usdcPurchase:current.solPurchase;
  if(!target)throw new Error('USDC no está disponible para esta sesión.');
  const other=currency==='USDC'?current.solPurchase:current.usdcPurchase;
  const otherOrder=other?await other.state():null;
  if(otherOrder&&!['finalized','expired_absent'].includes(otherOrder.stage))throw new Error('Hay una compra pendiente en la otra moneda.');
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

 async preparePrediction(rawInput:PlotPredictionInput):Promise<PlotControllerSnapshot> {
  const input=validatePredictionArgs(rawInput);
  this.options.signingPolicy();
  const current=this.requireActive();
  const market=this.marketsCache.find(m=>m.id===input.marketId);
  if(!market||!this.accountCache||!predictionAvailable(this.accountCache,market))throw new Error('Mercado aún no confirmado.');
  const option=market.options.find(o=>o.id===input.optionId);
  if(!option||option.optionIndex===null)throw new Error('Elegí una opción confirmada.');
  const position=this.accountCache.positions.find(p=>p.marketId===market.id);
  if(position&&position.optionId!==option.id)throw new Error('Ya elegiste otra opción en este mercado.');
  if(!accountFinalized(this.accountCache)||BigInt(input.amount)>BigInt(this.accountCache.balance))throw new Error('Monto inválido o saldo PLOT insuficiente.');
  await current.intents.start(this.options.randomId(),{
   wallet:current.wallet,
   operation:'place_prediction',
   parameters:{
    marketIdentity:market.marketIdentity,
    option:option.optionIndex,
    amount:input.amount,
    sequence:position?.sequence??'0',
   },
  });
  return this.refresh();
 }

 async prepareClaim(rawInput:PlotClaimInput):Promise<PlotControllerSnapshot> {
  const input=validateClaimArgs(rawInput);
  this.options.signingPolicy();
  const current=this.requireActive();
  const market=this.marketsCache.find(m=>m.id===input.marketId);
  if(!market||!this.accountCache||!claimAvailable(this.accountCache,market))throw new Error('No hay cobro confirmado disponible.');
  await current.intents.start(this.options.randomId(),{
   wallet:current.wallet,
   operation:'claim',
   parameters:{marketIdentity:market.marketIdentity},
  });
  return this.refresh();
 }

 async resumeIntent():Promise<PlotControllerSnapshot> {
  await this.requireActive().intents.resumePreparation();
  return this.refresh();
 }

 async signAndSubmitIntent():Promise<PlotControllerSnapshot> {
  this.options.signingPolicy();
  await this.requireActive().intents.signAndSubmit();
  return this.refresh();
 }

 async reconcileIntent():Promise<PlotControllerSnapshot> {
  await this.requireActive().intents.reconcile();
  return this.refresh();
 }
}
