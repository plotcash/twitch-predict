import type {PlotAuthenticatedTransport} from './plot-account-client.js';
import type {PlotStorage} from './storage.js';
import {isJustPrepared,type IntentState,type PlotRequest,type ShownBet} from './plot-intent-client.js';
import type {SolPurchase} from './sol-purchase.js';
import {PLOT_PACKAGES,type NewPlotPackageId} from './packages.js';
import {Buffer} from 'buffer';
import {PublicKey,Transaction,TransactionInstruction} from '@solana/web3.js';
import {validatePlotTransaction,type PlotSigningPolicy} from './plot-transaction-policy.js';

/**
 * A wallet whose key a provider holds (Crossmint smart wallet). The domain code only
 * describes what it needs, so providers are adapters and tests inject a fake.
 */
/**
 * Thrown by a provider when it can prove nothing was signed or broadcast (the user cancelled the
 * confirmation, or the signer could not authenticate). Callers may then roll back to retry safely;
 * any other error stays ambiguous and keeps the operation pending reconciliation.
 */
export class NotSubmittedError extends Error{constructor(message:string){super(message);this.name='NotSubmittedError';}}
export type ManagedInstruction={programId:string;accounts:{pubkey:string;isSigner:boolean;isWritable:boolean}[];data:string};
export type ManagedOutcome={hash?:string};
export type ManagedWalletClient={
  /** Shown in recovery copy ("revisá la operación en …"). */
  readonly providerName:string;
  /** Starts loading what the next send needs, so it can overlap with the server's work. Never signs. */
  prefetch?():void;
  /** Signs and broadcasts the instructions with the wallet as owner/payer; resolves with the signature. */
  executeInstructions(instructions:ManagedInstruction[],options:{idempotencyKey:string;onPrepared?:PreparedHook}):Promise<ManagedOutcome>;
  /** Pays SOL (lamports) or an SPL token (base units of `mint`); `memo` binds the payment to an order when supported. */
  pay(params:{destination:string;amount:string;mint?:string;memo?:string},hooks?:{onPrepared?:PreparedHook}):Promise<ManagedOutcome>;
  /** Asks the provider what happened to a prepared operation; `sent:false` proves nothing reached the network. */
  lookup?(ref:string):Promise<{sent:false}|{sent:true;hash?:string}>;
};
/**
 * Called with the provider's operation id before it is approved, so it can be persisted. Nothing can execute
 * until it returns; if it throws, the provider must not approve.
 */
export type PreparedHook=(ref:string)=>Promise<void>|void;

/** Independently bind a server-prepared managed instruction to the user's request. */
export function validateManagedInstruction(instruction:ManagedInstruction,request:PlotRequest,policy:PlotSigningPolicy){
 if(typeof instruction.data!=='string'||!/^[A-Za-z0-9+/]+={0,2}$/.test(instruction.data)||!Array.isArray(instruction.accounts))throw new Error('Invalid PLOT instruction.');
 const owner=new PublicKey(request.wallet),tx=new Transaction({feePayer:owner});
 tx.add(new TransactionInstruction({programId:new PublicKey(instruction.programId),keys:instruction.accounts.map(a=>({pubkey:new PublicKey(a.pubkey),isSigner:a.isSigner,isWritable:a.isWritable})),data:Buffer.from(instruction.data,'base64')}));
 validatePlotTransaction(tx,request,policy,{managed:true});
}

/** An approval needs a few seconds to land, and the server rejects what lands after the deadline. */
const APPROVAL_MARGIN_MS=10_000;
const assertInTime=(expiresAt:number)=>{if(Date.now()>=expiresAt-APPROVAL_MARGIN_MS)throw new NotSubmittedError('The confirmation took too long. Nothing was sent; you can try again.');};
const assertCurrent=(current:boolean)=>{if(!current)throw new NotSubmittedError('This operation was replaced in another tab. Nothing was sent.');};

const record=(value:unknown):value is Record<string,unknown>=>!!value&&typeof value==='object'&&!Array.isArray(value);
const lamports=(value:unknown):value is string=>typeof value==='string'&&/^[1-9][0-9]{0,19}$/.test(value);
const usdcQuote=(value:unknown,wallet:string):{recipient:string;lamports:string;expiresAt:string}=>{
  if(!record(value)||typeof value.recipient!=='string'||typeof value.units!=='string'||!/^[1-9][0-9]{0,19}$/.test(value.units)||typeof value.expiresAt!=='string'||!Number.isFinite(Date.parse(value.expiresAt)))throw new Error('Invalid quote.');
  if(value.recipient===wallet)throw new Error('The treasury cannot be your wallet.');
  return {recipient:value.recipient,lamports:value.units,expiresAt:value.expiresAt};
};
const quote=(value:unknown,wallet:string):{recipient:string;lamports:string;expiresAt:string}=>{
  if(!record(value)||typeof value.recipient!=='string'||!lamports(value.lamports)||typeof value.expiresAt!=='string'||!Number.isFinite(Date.parse(value.expiresAt)))throw new Error('Invalid quote.');
  if(value.recipient===wallet)throw new Error('The treasury cannot be your wallet.');
  return {recipient:value.recipient,lamports:value.lamports,expiresAt:value.expiresAt};
};

/** Purchase path for managed wallets: the provider submits the payment, we only reconcile. */
export class ManagedPurchaseClient {
  private readonly storageKey:string;private queue:Promise<unknown>=Promise.resolve();
  constructor(private store:PlotStorage,private api:PlotAuthenticatedTransport,scope:string,private wallet:string,private client:ManagedWalletClient,private currency:'SOL'|'USDC'='SOL',private mint?:string){this.storageKey=`plot.${currency.toLowerCase()}.purchase.v1.${scope}`;}
  private get path(){return this.currency==='USDC'?'/api/plot/v1/usdc/orders':'/api/plot/v1/orders';}
  private run<T>(work:()=>Promise<T>):Promise<T>{const task=this.queue.then(work);this.queue=task.catch(()=>{});return task;}
  private async load():Promise<SolPurchase|null>{const value=await this.store.getItem(this.storageKey);return value?JSON.parse(value) as SolPurchase:null;}
  private save(order:SolPurchase){return this.store.setItem(this.storageKey,JSON.stringify(order));}
  state(){return this.run(()=>this.load());}
  abandon(){return this.run(async()=>{const order=await this.load();if(!order||!['creating','pending','quoted'].includes(order.stage))throw new Error('A sent payment cannot be discarded.');await this.store.setItem(this.storageKey,'null');});}
  start(key:string,pack:'small'|'medium'|NewPlotPackageId){return this.run(async()=>{const old=await this.load();if(old&&!['finalized','expired_absent'].includes(old.stage))throw new Error('A purchase is already pending.');if(!key||key.length>128)throw new Error('Invalid key.');const order:SolPurchase={key,package:pack,currency:this.currency,stage:'creating'};await this.save(order);return this.create(order);});}
  private amount(pack:SolPurchase['package']){return pack==='small'?'600':pack==='medium'?'400':PLOT_PACKAGES[pack].plot;}
  private async create(order:SolPurchase){const raw=await this.api.request(this.path,{method:'POST',body:JSON.stringify({idempotencyKey:order.key,package:order.package})});if(!record(raw)||typeof raw.id!=='string'||!/^[0-9a-f]{64}$/.test(raw.id)||raw.wallet!==this.wallet||raw.amount!==this.amount(order.package))throw new Error('Invalid order.');order.orderId=raw.id;order.stage='pending';await this.save(order);return order;}
  resume(){return this.run(async()=>{const order=await this.load();if(!order)throw new Error('No pending purchase.');return order.stage==='creating'?this.create(order):order;});}
  quote(){return this.run(async()=>{const order=await this.load();if(!order||!['pending','quoted'].includes(order.stage))throw new Error('This purchase cannot be prepared.');const raw=await this.api.request(`${this.path}/${encodeURIComponent(order.orderId??order.key)}/prepare`,{method:'POST'});if(!order.orderId)throw new Error('Missing order identity.');const parsed=this.currency==='USDC'?usdcQuote(raw,this.wallet):quote(raw,this.wallet);order.quote={transaction:'',...parsed};order.stage='quoted';await this.save(order);return order;});}
  pay(){return this.run(async()=>{
    const order=await this.load();
    if(!order||order.stage!=='quoted'||!order.quote||!order.orderId)throw new Error('Prepare the purchase first.');
    if(Date.now()>=Date.parse(order.quote.expiresAt))throw new Error('The quote expired.');
    const expiresAt=Date.parse(order.quote.expiresAt);
    delete order.providerRef;
    // The provider may first ask for a code, and the user may leave. Only a transaction it already created can be
    // paid, so the uncertainty starts (and is saved) there: a lost response never leads to paying twice.
    const outcome=await this.client.pay({destination:order.quote.recipient,amount:order.quote.lamports,memo:`plot-order:${order.orderId}`,...this.currency==='USDC'&&this.mint?{mint:this.mint}:{}},{onPrepared:async ref=>{
      const stored=await this.load();assertCurrent(stored?.key===order.key&&stored.stage==='quoted');assertInTime(expiresAt);
      order.stage='submitted';order.providerRef=ref;await this.save(order);
    }}).catch(async(error:unknown)=>{
      // Still "quoted" here means nothing was created, so there is nothing to undo (or another tab owns the order).
      if(error instanceof NotSubmittedError){if(order.stage==='submitted'){order.stage='quoted';await this.save(order);}}
      else{order.stage='submitted';await this.save(order);}
      throw error;
    });
    order.stage='submitted';
    if(!outcome?.hash){await this.save(order);throw new Error(`Could not confirm the transfer. Check the operation in ${this.client.providerName} before paying again.`);}
    order.signature=outcome.hash;await this.save(order);
    return order;
  });}
  reconcile(){return this.run(async()=>{const order=await this.load();if(!order?.signature||!['signed','submitted'].includes(order.stage))throw new Error('No payment to check.');const result=await this.api.request(`${this.path}/${encodeURIComponent(order.orderId??order.key)}/payment`,{method:'POST',body:JSON.stringify({signature:order.signature})});if(!record(result)||result.wallet!==this.wallet||result.amount!==this.amount(order.package)||typeof result.finalized!=='boolean')throw new Error('Invalid receipt.');order.stage=result.finalized?'finalized':'submitted';await this.save(order);return order;});}
  /**
   * An ambiguous send (no signature): ask the provider. Proven unsent → back to "quoted" to retry or
   * cancel; sent with a hash → keep it so `reconcile` can verify; otherwise it stays pending.
   */
  recover(){return this.run(async()=>{
    const order=await this.load();
    if(!order||order.stage!=='submitted'||order.signature)return order;
    if(!order.providerRef||!this.client.lookup)return order;
    const found=await this.client.lookup(order.providerRef);
    if(!found.sent){order.stage='quoted';delete order.providerRef;}
    else if(found.hash)order.signature=found.hash;
    await this.save(order);return order;
  });}
  retryBroadcast(){return Promise.reject(new Error(`${this.client.providerName} sends the payment; there are no bytes to resend.`));}
  expireAbsent(){return Promise.reject(new Error(`${this.client.providerName} sends the payment; absence cannot be proven.`));}
}

export const MANAGED_INTENTS_PATH='/api/plot/v1/managed-intents';
/** Never start signing an instruction about to leave the window the server verifies on-chain. */
const EXPIRY_MARGIN_MS=30_000;

/** Managed-wallet intent path: the server returns the instruction, the provider submits it. */
export class ManagedIntentClient {
  private readonly storageKey:string;private queue:Promise<unknown>=Promise.resolve();
  /** The last validated instruction, usable once by the signature that follows it. Lost on reload. */
  private fresh:{id:string;preparedAt:number;expiresAt:number;instruction:ManagedInstruction}|null=null;
  constructor(private store:PlotStorage,private api:PlotAuthenticatedTransport,scope:string,private wallet:string,private client:ManagedWalletClient,private validate:(instruction:ManagedInstruction,request:PlotRequest)=>void,private path=MANAGED_INTENTS_PATH){this.storageKey=`plot.managed.intent.v1.${scope}`;}
  private run<T>(work:()=>Promise<T>):Promise<T>{const task=this.queue.then(work);this.queue=task.catch(()=>{});return task;}
  private async load():Promise<IntentState|null>{const value=await this.store.getItem(this.storageKey);return value?JSON.parse(value) as IntentState:null;}
  private save(state:IntentState){return this.store.setItem(this.storageKey,JSON.stringify(state));}
  state(){return this.run(()=>this.load());}
  /** `shown` is what the card showed; it is kept with the operation so a bet the server verified shows before it finalizes. */
  start(key:string,request:PlotRequest,shown?:ShownBet){return this.run(async()=>{
    if(!key||key.length>128||request.wallet!==this.wallet)throw new Error('Invalid intent or wallet.');
    // An unsigned intent never reached the provider, so a new operation may replace it.
    const previous=await this.load();if(previous&&['submitting','submitted'].includes(previous.stage))throw new Error('An operation is still being reconciled.');
    const state:IntentState={key,request,stage:'preparing',...(shown?{shown}:{})};await this.save(state);
    this.client.prefetch?.();
    return this.prepare(state);
  });}
  private async prepare(state:IntentState){this.fresh=null;const response=await this.api.request(this.path,{method:'POST',headers:{'Idempotency-Key':state.key},body:JSON.stringify({wallet:state.request.wallet,operation:state.request.operation,parameters:state.request.parameters})});
  // An unsigned intent past its window can never land; drop it so it stops blocking new bets.
  if(record(response)&&typeof response.expiresAt==='string'&&Date.parse(response.expiresAt)<=Date.now()&&!state.signature&&['preparing','prepared'].includes(state.stage)){state.stage='expired_absent';await this.save(state);throw new Error('That operation expired before it was signed. Nothing was charged; try again.');}
  if(!record(response)||typeof response.id!=='string'||(state.id&&state.id!==response.id)||!record(response.instruction)||typeof response.instruction.programId!=='string'||!Array.isArray(response.instruction.accounts)||typeof response.instruction.data!=='string'||typeof response.expiresAt!=='string'||!Number.isFinite(Date.parse(response.expiresAt))||Date.parse(response.expiresAt)<=Date.now()||(response.status!==undefined&&response.status!=='prepared'))throw new Error('The server did not return a valid instruction.');this.validate(response.instruction as ManagedInstruction,state.request);state.id=response.id;state.stage='prepared';await this.save(state);
  this.fresh={id:response.id,preparedAt:Date.now(),expiresAt:Date.parse(response.expiresAt),instruction:response.instruction as ManagedInstruction};return {state,prepared:response};}
  private takeFresh(id:string){const fresh=this.fresh;this.fresh=null;return fresh&&fresh.id===id&&isJustPrepared(fresh.preparedAt)&&fresh.expiresAt-Date.now()>EXPIRY_MARGIN_MS?fresh:null;}
  resumePreparation(){return this.run(async()=>{const state=await this.load();if(!state||!['preparing','prepared'].includes(state.stage))throw new Error('Nothing prepared to resume.');return this.prepare(state);});}
  /** `onSigned` runs once the signature is saved, before the server has accepted it. */
  signAndSubmit(onSigned?:(state:IntentState)=>void){return this.run(async()=>{
    const state=await this.load();if(!state||state.stage!=='prepared'||!state.id)throw new Error('Intent not prepared.');
    let ready=this.takeFresh(state.id);
    if(!ready){await this.prepare(state);ready=this.fresh!;this.fresh=null;}
    const {instruction,expiresAt}=ready;
    // The provider may first ask for a code, and the user may leave. Only a transaction it already created can
    // execute, so the operation blocks new ones from there on, and not while the code is pending.
    const outcome=await this.client.executeInstructions([instruction],{idempotencyKey:`plot-intent-${state.id}`,onPrepared:async ref=>{
      const stored=await this.load();assertCurrent(stored?.key===state.key&&stored.stage==='prepared');assertInTime(expiresAt);
      state.stage='submitting';state.providerRef=ref;await this.save(state);
    }}).catch(async(error:unknown)=>{
      if(error instanceof NotSubmittedError){if(state.stage==='submitting'){state.stage='prepared';await this.save(state);}}
      else{state.stage='submitting';await this.save(state);}
      throw error;
    });
    state.stage='submitting';
    if(!outcome?.hash){await this.save(state);throw new Error(`${this.client.providerName} did not return the operation signature.`);}
    state.signature=outcome.hash;await this.save(state);
    onSigned?.({...state});
    const response=await this.api.request(`${this.path}/${encodeURIComponent(state.id)}/submit`,{method:'POST',body:JSON.stringify({signature:outcome.hash})});
    state.stage=record(response)&&response.status==='confirmed'?'confirmed':'submitted';await this.save(state);return state;
  });}
  /** Ends a sent operation whose final state the caller learned from the server, so it stops blocking new ones. */
  finish(id:string,stage:'confirmed'|'failed'){return this.run(async()=>{
    const state=await this.load();if(state?.id!==id||!['submitting','submitted'].includes(state.stage))return;
    state.stage=stage;await this.save(state);
  });}
  reconcile(){return this.run(async()=>{
    const state=await this.load();if(!state?.id||!['submitting','submitted'].includes(state.stage))throw new Error('Nothing sent to reconcile.');
    // No signature yet: ask the wallet provider what happened to its transaction.
    if(state.stage==='submitting'&&!state.signature&&state.providerRef&&this.client.lookup){
     const found=await this.client.lookup(state.providerRef);
     if(!found.sent){state.stage='failed';await this.save(state);return state;}
     if(found.hash){state.signature=found.hash;await this.save(state);}
    }
    if(state.stage==='submitting'&&state.signature){
     await this.api.request(`${this.path}/${encodeURIComponent(state.id)}/submit`,{method:'POST',body:JSON.stringify({signature:state.signature})});
     state.stage='submitted';await this.save(state);
    }
    const response=await this.api.request(`${this.path}/${encodeURIComponent(state.id)}/reconcile`,{method:'POST'});
    if(!record(response)||typeof response.status!=='string')throw new Error('Invalid intent state.');
    const map:Record<string,IntentState['stage']>={prepared:'prepared',confirmed:'confirmed',failed:'failed',expired_absent:'expired_absent'};
    // A transaction may already have been broadcast even if the server never
    // received its signature. A server-side "prepared" is not proof of absence.
    state.stage=response.status==='prepared'?'submitting':map[response.status]??'submitted';await this.save(state);return state;
  });}
}
