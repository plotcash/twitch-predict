import {Buffer} from 'buffer';
import bs58 from 'bs58';
import {PublicKey,SystemInstruction,SystemProgram,Transaction} from '@solana/web3.js';
import type {PlotAuthenticatedTransport} from '../../mobile/src/lib/plot-account-client.js';
import type {PlotStorage} from '../../mobile/src/lib/plot-fixture-client.js';

const memoProgram=new PublicKey('MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr');
export type SolPurchase={key:string;package:'small'|'medium';stage:'creating'|'pending'|'quoted'|'signed'|'submitted'|'finalized';orderId?:string;quote?:{transaction:string;recipient:string;lamports:string;expiresAt:string};signed?:string;signature?:string};
export interface SolPurchaseWallet {connect():Promise<{publicKey:PublicKey}>;signTransaction(tx:Transaction):Promise<Transaction>}
export interface SolPurchaseBroadcast {send(bytes:Uint8Array):Promise<string>}
function validateQuote(raw:unknown,wallet:string,orderId:string){
 if(!raw||typeof raw!=='object')throw new Error('Cotización inválida.');
 const q=raw as Record<string,unknown>;
 if(typeof q.transaction!=='string'||q.transaction.length>2000||!/^[A-Za-z0-9+/]+={0,2}$/.test(q.transaction)||typeof q.recipient!=='string'||typeof q.lamports!=='string'||!/^[1-9][0-9]*$/.test(q.lamports)||BigInt(q.lamports)>BigInt(Number.MAX_SAFE_INTEGER)||typeof q.expiresAt!=='string'||!Number.isFinite(Date.parse(q.expiresAt))||Date.parse(q.expiresAt)<=Date.now())throw new Error('Cotización inválida o vencida.');
 const tx=Transaction.from(Buffer.from(q.transaction,'base64')),payer=new PublicKey(wallet),recipient=new PublicKey(q.recipient);
 if(payer.equals(recipient)||!tx.feePayer?.equals(payer)||tx.instructions.length!==2||!tx.instructions[0].programId.equals(SystemProgram.programId))throw new Error('Transacción de pago inválida.');
 const transfer=SystemInstruction.decodeTransfer(tx.instructions[0]);
 if(!transfer.fromPubkey.equals(payer)||!transfer.toPubkey.equals(recipient)||BigInt(transfer.lamports)!==BigInt(q.lamports)||!tx.instructions[1].programId.equals(memoProgram)||tx.instructions[1].keys.length||tx.instructions[1].data.toString('utf8')!==`plot-order:${orderId}`)throw new Error('La transacción no coincide con la cotización.');
 return {transaction:q.transaction,recipient:q.recipient,lamports:q.lamports,expiresAt:q.expiresAt};
}
/** Signed bytes are persisted before broadcast, so a retry cannot sign a second payment. */
export class SolPurchaseClient {
 private readonly storageKey:string;private queue:Promise<unknown>=Promise.resolve();
 constructor(private store:PlotStorage,private api:PlotAuthenticatedTransport,scope:string,private wallet:string,private signer:SolPurchaseWallet,private broadcaster:SolPurchaseBroadcast){this.storageKey=`plot.sol.purchase.v1.${scope}`;}
 private run<T>(fn:()=>Promise<T>){const task=this.queue.then(fn);this.queue=task.catch(()=>{});return task;}
 private async load():Promise<SolPurchase|null>{const value=await this.store.getItem(this.storageKey);return value?JSON.parse(value):null;}
 private save(value:SolPurchase){return this.store.setItem(this.storageKey,JSON.stringify(value));}
 state(){return this.run(()=>this.load());}
 start(key:string,pack:'small'|'medium'){return this.run(async()=>{const old=await this.load();if(old&&old.stage!=='finalized')throw new Error('Hay una compra pendiente.');if(!key||key.length>128)throw new Error('Clave inválida.');const order:SolPurchase={key,package:pack,stage:'creating'};await this.save(order);return this.create(order);});}
 private async create(order:SolPurchase){const raw=await this.api.request('/api/plot/v1/orders',{method:'POST',body:JSON.stringify({idempotencyKey:order.key,package:order.package})});if(!raw||typeof raw!=='object'||!('id' in raw)||typeof raw.id!=='string'||!/^[0-9a-f]{64}$/.test(raw.id)||!('wallet' in raw)||raw.wallet!==this.wallet||!('amount' in raw)||raw.amount!==(order.package==='small'?'600':'400'))throw new Error('Orden inválida.');order.orderId=raw.id;order.stage='pending';await this.save(order);return order;}
 resume(){return this.run(async()=>{const order=await this.load();if(!order)throw new Error('No hay compra pendiente.');return order.stage==='creating'?this.create(order):order;});}
 quote(){return this.run(async()=>{const order=await this.load();if(!order||!['pending','quoted'].includes(order.stage))throw new Error('No se puede preparar esta compra.');const raw=await this.api.request(`/api/plot/v1/orders/${encodeURIComponent(order.key)}/prepare`,{method:'POST'});if(!order.orderId)throw new Error('Falta identidad de orden.');order.quote=validateQuote(raw,this.wallet,order.orderId);order.stage='quoted';await this.save(order);return order;});}
 pay(){return this.run(async()=>{const order=await this.load();if(!order||order.stage!=='quoted'||!order.quote)throw new Error('Prepará la compra primero.');if(!order.orderId)throw new Error('Falta identidad de orden.');const q=validateQuote(order.quote,this.wallet,order.orderId),tx=Transaction.from(Buffer.from(q.transaction,'base64'));const account=await this.signer.connect();if(account.publicKey.toBase58()!==this.wallet)throw new Error('La wallet cambió.');const message=Buffer.from(tx.serializeMessage()),signed=await this.signer.signTransaction(tx);if(!Buffer.from(signed.serializeMessage()).equals(message)||!signed.verifySignatures()||!signed.signature)throw new Error('Firma de pago inválida.');order.signed=Buffer.from(signed.serialize()).toString('base64');order.signature=bs58.encode(signed.signature);order.stage='signed';await this.save(order);return this.send(order);});}
 private async send(order:SolPurchase){if(!order.signed||!order.signature)throw new Error('Falta el pago firmado.');const signature=await this.broadcaster.send(Buffer.from(order.signed,'base64'));if(signature!==order.signature)throw new Error('Firma de envío inesperada.');order.stage='submitted';await this.save(order);return order;}
 retryBroadcast(){return this.run(async()=>{const order=await this.load();if(!order||order.stage!=='signed')throw new Error('No hay envío recuperable.');return this.send(order);});}
 reconcile(){return this.run(async()=>{const order=await this.load();if(!order||!order.signature||!['signed','submitted'].includes(order.stage))throw new Error('No hay pago para revisar.');const result=await this.api.request(`/api/plot/v1/orders/${encodeURIComponent(order.key)}/payment`,{method:'POST',body:JSON.stringify({signature:order.signature})});if(!result||typeof result!=='object'||!('wallet' in result)||result.wallet!==this.wallet||!('amount' in result)||result.amount!==(order.package==='small'?'600':'400')||!('finalized' in result)||typeof result.finalized!=='boolean')throw new Error('Recibo inválido.');order.stage=result.finalized?'finalized':'submitted';if(result.finalized)delete order.signed;await this.save(order);return order;});}
}
