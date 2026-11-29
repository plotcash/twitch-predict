import type {PlotAuthenticatedTransport} from '../../mobile/src/lib/plot-account-client.js';
import type {PlotStorage} from '../../mobile/src/lib/plot-fixture-client.js';
import type {IntentState,PlotRequest} from '../../mobile/src/lib/plot-intent-client.js';
import type {SolPurchase} from './sol-purchase.js';

export type PollarInstruction={programId:string;accounts:{pubkey:string;isSigner:boolean;isWritable:boolean}[];data:string|Uint8Array};
export type PollarOutcome={status?:string;hash?:string};
export type PollarActionClient={
  solana:{callProgram(params:{instructions:PollarInstruction[]},opts?:{idempotencyKey?:string}):Promise<PollarOutcome>};
  sendPayment(params:{chain:'SOLANA';destination:string;amount:string;mint?:string}):Promise<PollarOutcome>;
};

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
  start(key:string,pack:'small'|'medium'){return this.run(async()=>{const old=await this.load();if(old&&!['finalized','expired_absent'].includes(old.stage))throw new Error('Hay una compra pendiente.');if(!key||key.length>128)throw new Error('Clave inválida.');const order:SolPurchase={key,package:pack,currency:this.currency,stage:'creating'};await this.save(order);return this.create(order);});}
  private async create(order:SolPurchase){const raw=await this.api.request(this.path,{method:'POST',body:JSON.stringify({idempotencyKey:order.key,package:order.package})});if(!record(raw)||typeof raw.id!=='string'||!/^[0-9a-f]{64}$/.test(raw.id)||raw.wallet!==this.wallet||raw.amount!==(order.package==='small'?'600':'400'))throw new Error('Orden inválida.');order.orderId=raw.id;order.stage='pending';await this.save(order);return order;}
  resume(){return this.run(async()=>{const order=await this.load();if(!order)throw new Error('No hay compra pendiente.');return order.stage==='creating'?this.create(order):order;});}
  quote(){return this.run(async()=>{const order=await this.load();if(!order||!['pending','quoted'].includes(order.stage))throw new Error('No se puede preparar esta compra.');const raw=await this.api.request(`${this.path}/${encodeURIComponent(order.key)}/prepare`,{method:'POST'});if(!order.orderId)throw new Error('Falta identidad de orden.');const parsed=this.currency==='USDC'?usdcQuote(raw,this.wallet):quote(raw,this.wallet);order.quote={transaction:'',...parsed};order.stage='quoted';await this.save(order);return order;});}
  pay(){return this.run(async()=>{
    const order=await this.load();
    if(!order||order.stage!=='quoted'||!order.quote)throw new Error('Prepará la compra primero.');
    if(Date.now()>=Date.parse(order.quote.expiresAt))throw new Error('La cotización venció.');
    const outcome=await this.client.sendPayment({chain:'SOLANA',destination:order.quote.recipient,amount:order.quote.lamports,...this.currency==='USDC'&&this.mint?{mint:this.mint}:{}});
    if(!outcome?.hash)throw new Error('Pollar no devolvió la firma del pago.');
    order.signature=outcome.hash;order.stage='submitted';await this.save(order);
    return order;
  });}
  reconcile(){return this.run(async()=>{const order=await this.load();if(!order?.signature||!['signed','submitted'].includes(order.stage))throw new Error('No hay pago para revisar.');const result=await this.api.request(`${this.path}/${encodeURIComponent(order.key)}/payment`,{method:'POST',body:JSON.stringify({signature:order.signature})});if(!record(result)||result.wallet!==this.wallet||result.amount!==(order.package==='small'?'600':'400')||typeof result.finalized!=='boolean')throw new Error('Recibo inválido.');order.stage=result.finalized?'finalized':'submitted';await this.save(order);return order;});}
  retryBroadcast(){return Promise.reject(new Error('Pollar envía el pago; no hay bytes para reenviar.'));}
  expireAbsent(){return Promise.reject(new Error('Pollar envía el pago; no se puede demostrar ausencia.'));}
}

/** Managed-wallet intent path: the server returns the instruction, Pollar submits it. */
export class PollarIntentClient {
  private readonly storageKey:string;private queue:Promise<unknown>=Promise.resolve();
  constructor(private store:PlotStorage,private api:PlotAuthenticatedTransport,scope:string,private wallet:string,private client:PollarActionClient){this.storageKey=`plot.pollar.intent.v1.${scope}`;}
  private run<T>(work:()=>Promise<T>):Promise<T>{const task=this.queue.then(work);this.queue=task.catch(()=>{});return task;}
  private async load():Promise<IntentState|null>{const value=await this.store.getItem(this.storageKey);return value?JSON.parse(value) as IntentState:null;}
  private save(state:IntentState){return this.store.setItem(this.storageKey,JSON.stringify(state));}
  state(){return this.run(()=>this.load());}
  start(key:string,request:PlotRequest){return this.run(async()=>{
    if(!key||key.length>128)throw new Error('Clave de intención inválida.');
    const previous=await this.load();if(previous&&!['confirmed','failed','expired_absent'].includes(previous.stage))throw new Error('Hay una operación pendiente de reconciliación.');
    const state:IntentState={key,request,stage:'preparing'};await this.save(state);return this.prepare(state);
  });}
  private async prepare(state:IntentState){const response=await this.api.request('/api/plot/v1/pollar-intents',{method:'POST',headers:{'Idempotency-Key':state.key},body:JSON.stringify({wallet:state.request.wallet,operation:state.request.operation,parameters:state.request.parameters})});if(!record(response)||typeof response.id!=='string'||!record(response.instruction)||typeof response.instruction.programId!=='string'||!Array.isArray(response.instruction.accounts)||typeof response.instruction.data!=='string'||typeof response.expiresAt!=='string')throw new Error('El servidor no devolvió una instrucción válida.');state.id=response.id;state.stage='prepared';await this.save(state);return {state,prepared:response};}
  resumePreparation(){return this.run(async()=>{const state=await this.load();if(!state||!['preparing','prepared'].includes(state.stage))throw new Error('No hay preparación recuperable.');return this.prepare(state);});}
  signAndSubmit(){return this.run(async()=>{
    const state=await this.load();if(!state||state.stage!=='prepared'||!state.id)throw new Error('Intención no preparada.');
    const {prepared}=await this.prepare(state);
    const instruction=prepared.instruction as PollarInstruction;
    const outcome=await this.client.solana.callProgram({instructions:[instruction]},{idempotencyKey:`pollar-intent-${state.id}`});
    if(!outcome?.hash)throw new Error('Pollar no devolvió la firma de la apuesta.');
    state.stage='submitting';await this.save(state);
    await this.api.request(`/api/plot/v1/pollar-intents/${encodeURIComponent(state.id)}/submit`,{method:'POST',body:JSON.stringify({signature:outcome.hash})});
    state.stage='submitted';await this.save(state);return state;
  });}
  reconcile(){return this.run(async()=>{
    const state=await this.load();if(!state?.id||!['submitting','submitted'].includes(state.stage))throw new Error('No hay envío para reconciliar.');
    const response=await this.api.request(`/api/plot/v1/pollar-intents/${encodeURIComponent(state.id)}/reconcile`,{method:'POST'});
    if(!record(response)||typeof response.status!=='string')throw new Error('Estado de intención inválido.');
    const map:Record<string,IntentState['stage']>={prepared:'prepared',confirmed:'confirmed',failed:'failed',expired_absent:'expired_absent'};
    state.stage=map[response.status]??'submitted';await this.save(state);return state;
  });}
}
