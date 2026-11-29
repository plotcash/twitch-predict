import type {PlotAuthenticatedTransport} from '../../mobile/src/lib/plot-account-client.js';
import type {PlotStorage} from '../../mobile/src/lib/plot-fixture-client.js';
import type {IntentState,PlotRequest} from '../../mobile/src/lib/plot-intent-client.js';
import type {SolPurchase} from './sol-purchase.js';
import {PLOT_PACKAGES,type NewPlotPackageId} from './packages.js';
import {Buffer} from 'buffer';
import {PublicKey,Transaction,TransactionInstruction} from '@solana/web3.js';
import {validatePlotTransaction,type PlotSigningPolicy} from '../../mobile/src/lib/plot-transaction-policy.js';

export type PollarInstruction={programId:string;accounts:{pubkey:string;isSigner:boolean;isWritable:boolean}[];data:string|Uint8Array};
export type PollarOutcome={status?:string;hash?:string};
export type PollarActionClient={
  solana:{callProgram(params:{instructions:PollarInstruction[]},opts?:{idempotencyKey?:string}):Promise<PollarOutcome>};
  sendPayment(params:{chain:'SOLANA';destination:string;amount:string;mint?:string}):Promise<PollarOutcome>;
};
/** Independently bind a server-prepared managed instruction to the user's request. */
export function validatePollarInstruction(instruction:PollarInstruction,request:PlotRequest,policy:PlotSigningPolicy){
 if(typeof instruction.data!=='string'||!/^[A-Za-z0-9+/]+={0,2}$/.test(instruction.data)||!Array.isArray(instruction.accounts))throw new Error('Instrucción PLOT inválida.');
 const owner=new PublicKey(request.wallet),tx=new Transaction({feePayer:owner});
 tx.add(new TransactionInstruction({programId:new PublicKey(instruction.programId),keys:instruction.accounts.map(a=>({pubkey:new PublicKey(a.pubkey),isSigner:a.isSigner,isWritable:a.isWritable})),data:Buffer.from(instruction.data,'base64')}));
 validatePlotTransaction(tx,request,policy,{managed:true});
}

const record=(value:unknown):value is Record<string,unknown>=>!!value&&typeof value==='object'&&!Array.isArray(value);
const lamports=(value:unknown):value is string=>typeof value==='string'&&/^[1-9][0-9]{0,19}$/.test(value);
const usdcQuote=(value:unknown,wallet:string):{recipient:string;lamports:string;expiresAt:string}=>{
  if(!record(value)||typeof value.recipient!=='string'||typeof value.units!=='string'||!/^[1-9][0-9]{0,19}$/.test(value.units)||typeof value.expiresAt!=='string'||!Number.isFinite(Date.parse(value.expiresAt)))throw new Error('Cotización inválida.');
  if(value.recipient===wallet)throw new Error('La tesorería no puede ser tu wallet.');
  return {recipient:value.recipient,lamports:value.units,expiresAt:value.expiresAt};
};
const quote=(value:unknown,wallet:string):{recipient:string;lamports:string;expiresAt:string}=>{
  if(!record(value)||typeof value.recipient!=='string'||!lamports(value.lamports)||typeof value.expiresAt!=='string'||!Number.isFinite(Date.parse(value.expiresAt)))throw new Error('Cotización inválida.');
  if(value.recipient===wallet)throw new Error('La tesorería no puede ser tu wallet.');
  return {recipient:value.recipient,lamports:value.lamports,expiresAt:value.expiresAt};
};

/** Purchase path for wallets whose key Pollar holds: `sendPayment` submits, we only reconcile. */
export class PollarPurchaseClient {
  private readonly storageKey:string;private queue:Promise<unknown>=Promise.resolve();
  constructor(private store:PlotStorage,private api:PlotAuthenticatedTransport,scope:string,private wallet:string,private client:PollarActionClient,private currency:'SOL'|'USDC'='SOL',private mint?:string){this.storageKey=`plot.${currency.toLowerCase()}.purchase.v1.${scope}`;}
  private get path(){return this.currency==='USDC'?'/api/plot/v1/usdc/orders':'/api/plot/v1/orders';}
  private run<T>(work:()=>Promise<T>):Promise<T>{const task=this.queue.then(work);this.queue=task.catch(()=>{});return task;}
  private async load():Promise<SolPurchase|null>{const value=await this.store.getItem(this.storageKey);return value?JSON.parse(value) as SolPurchase:null;}
  private save(order:SolPurchase){return this.store.setItem(this.storageKey,JSON.stringify(order));}
  state(){return this.run(()=>this.load());}
  abandon(){return this.run(async()=>{const order=await this.load();if(!order||!['creating','pending','quoted'].includes(order.stage))throw new Error('No se puede descartar un pago enviado.');await this.store.setItem(this.storageKey,'null');});}
  start(key:string,pack:'small'|'medium'|NewPlotPackageId){return this.run(async()=>{const old=await this.load();if(old&&!['finalized','expired_absent'].includes(old.stage))throw new Error('Hay una compra pendiente.');if(!key||key.length>128)throw new Error('Clave inválida.');const order:SolPurchase={key,package:pack,currency:this.currency,stage:'creating'};await this.save(order);return this.create(order);});}
  private amount(pack:SolPurchase['package']){return pack==='small'?'600':pack==='medium'?'400':PLOT_PACKAGES[pack].plot;}
  private async create(order:SolPurchase){const raw=await this.api.request(this.path,{method:'POST',body:JSON.stringify({idempotencyKey:order.key,package:order.package})});if(!record(raw)||typeof raw.id!=='string'||!/^[0-9a-f]{64}$/.test(raw.id)||raw.wallet!==this.wallet||raw.amount!==this.amount(order.package))throw new Error('Orden inválida.');order.orderId=raw.id;order.stage='pending';await this.save(order);return order;}
  resume(){return this.run(async()=>{const order=await this.load();if(!order)throw new Error('No hay compra pendiente.');return order.stage==='creating'?this.create(order):order;});}
  quote(){return this.run(async()=>{const order=await this.load();if(!order||!['pending','quoted'].includes(order.stage))throw new Error('No se puede preparar esta compra.');const raw=await this.api.request(`${this.path}/${encodeURIComponent(order.key)}/prepare`,{method:'POST'});if(!order.orderId)throw new Error('Falta identidad de orden.');const parsed=this.currency==='USDC'?usdcQuote(raw,this.wallet):quote(raw,this.wallet);order.quote={transaction:'',...parsed};order.stage='quoted';await this.save(order);return order;});}
  pay(){return this.run(async()=>{
    const order=await this.load();
    if(!order||order.stage!=='quoted'||!order.quote)throw new Error('Prepará la compra primero.');
    if(Date.now()>=Date.parse(order.quote.expiresAt))throw new Error('La cotización venció.');
    // Pollar broadcasts internally. Persist uncertainty before calling it so a lost
    // response cannot lead the user to send the same purchase a second time.
    order.stage='submitted';await this.save(order);
    const outcome=await this.client.sendPayment({chain:'SOLANA',destination:order.quote.recipient,amount:order.quote.lamports,...this.currency==='USDC'&&this.mint?{mint:this.mint}:{}});
    if(!outcome?.hash)throw new Error('No se pudo confirmar el envío. Revisá la operación en Pollar antes de volver a pagar.');
    order.signature=outcome.hash;order.stage='submitted';await this.save(order);
    return order;
  });}
  reconcile(){return this.run(async()=>{const order=await this.load();if(!order?.signature||!['signed','submitted'].includes(order.stage))throw new Error('No hay pago para revisar.');const result=await this.api.request(`${this.path}/${encodeURIComponent(order.key)}/payment`,{method:'POST',body:JSON.stringify({signature:order.signature})});if(!record(result)||result.wallet!==this.wallet||result.amount!==this.amount(order.package)||typeof result.finalized!=='boolean')throw new Error('Recibo inválido.');order.stage=result.finalized?'finalized':'submitted';await this.save(order);return order;});}
  retryBroadcast(){return Promise.reject(new Error('Pollar envía el pago; no hay bytes para reenviar.'));}
  expireAbsent(){return Promise.reject(new Error('Pollar envía el pago; no se puede demostrar ausencia.'));}
}

/** Managed-wallet intent path: the server returns the instruction, Pollar submits it. */
export class PollarIntentClient {
  private readonly storageKey:string;private queue:Promise<unknown>=Promise.resolve();
  constructor(private store:PlotStorage,private api:PlotAuthenticatedTransport,scope:string,private wallet:string,private client:PollarActionClient,private validate:(instruction:PollarInstruction,request:PlotRequest)=>void){this.storageKey=`plot.pollar.intent.v1.${scope}`;}
  private run<T>(work:()=>Promise<T>):Promise<T>{const task=this.queue.then(work);this.queue=task.catch(()=>{});return task;}
  private async load():Promise<IntentState|null>{const value=await this.store.getItem(this.storageKey);return value?JSON.parse(value) as IntentState:null;}
  private save(state:IntentState){return this.store.setItem(this.storageKey,JSON.stringify(state));}
  state(){return this.run(()=>this.load());}
  start(key:string,request:PlotRequest){return this.run(async()=>{
    if(!key||key.length>128||request.wallet!==this.wallet)throw new Error('Intención o wallet inválida.');
    const previous=await this.load();if(previous&&!['confirmed','failed','expired_absent'].includes(previous.stage))throw new Error('Hay una operación pendiente de reconciliación.');
    const state:IntentState={key,request,stage:'preparing'};await this.save(state);return this.prepare(state);
  });}
  private async prepare(state:IntentState){const response=await this.api.request('/api/plot/v1/pollar-intents',{method:'POST',headers:{'Idempotency-Key':state.key},body:JSON.stringify({wallet:state.request.wallet,operation:state.request.operation,parameters:state.request.parameters})});if(!record(response)||typeof response.id!=='string'||(state.id&&state.id!==response.id)||!record(response.instruction)||typeof response.instruction.programId!=='string'||!Array.isArray(response.instruction.accounts)||typeof response.instruction.data!=='string'||typeof response.expiresAt!=='string'||!Number.isFinite(Date.parse(response.expiresAt))||Date.parse(response.expiresAt)<=Date.now()||(response.status!==undefined&&response.status!=='prepared'))throw new Error('El servidor no devolvió una instrucción válida.');this.validate(response.instruction as PollarInstruction,state.request);state.id=response.id;state.stage='prepared';await this.save(state);return {state,prepared:response};}
  resumePreparation(){return this.run(async()=>{const state=await this.load();if(!state||!['preparing','prepared'].includes(state.stage))throw new Error('No hay preparación recuperable.');return this.prepare(state);});}
  signAndSubmit(){return this.run(async()=>{
    const state=await this.load();if(!state||state.stage!=='prepared'||!state.id)throw new Error('Intención no preparada.');
    const {prepared}=await this.prepare(state);
    const instruction=prepared.instruction as PollarInstruction;
    state.stage='submitting';await this.save(state);
    const outcome=await this.client.solana.callProgram({instructions:[instruction]},{idempotencyKey:`pollar-intent-${state.id}`});
    if(!outcome?.hash)throw new Error('Pollar no devolvió la firma de la apuesta.');
    state.signature=outcome.hash;await this.save(state);
    await this.api.request(`/api/plot/v1/pollar-intents/${encodeURIComponent(state.id)}/submit`,{method:'POST',body:JSON.stringify({signature:outcome.hash})});
    state.stage='submitted';await this.save(state);return state;
  });}
  reconcile(){return this.run(async()=>{
    const state=await this.load();if(!state?.id||!['submitting','submitted'].includes(state.stage))throw new Error('No hay envío para reconciliar.');
    if(state.stage==='submitting'&&state.signature){
     await this.api.request(`/api/plot/v1/pollar-intents/${encodeURIComponent(state.id)}/submit`,{method:'POST',body:JSON.stringify({signature:state.signature})});
     state.stage='submitted';await this.save(state);
    }
    const response=await this.api.request(`/api/plot/v1/pollar-intents/${encodeURIComponent(state.id)}/reconcile`,{method:'POST'});
    if(!record(response)||typeof response.status!=='string')throw new Error('Estado de intención inválido.');
    const map:Record<string,IntentState['stage']>={prepared:'prepared',confirmed:'confirmed',failed:'failed',expired_absent:'expired_absent'};
    // A transaction may already have been broadcast even if the server never
    // received its signature. A server-side "prepared" is not proof of absence.
    state.stage=response.status==='prepared'?'submitting':map[response.status]??'submitted';await this.save(state);return state;
  });}
}
