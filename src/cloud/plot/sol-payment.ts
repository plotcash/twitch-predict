import {PublicKey,SystemProgram,Transaction,TransactionInstruction,type ParsedTransactionWithMeta} from '@solana/web3.js';

const MEMO_PROGRAM=new PublicKey('MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr');
export interface SolPaymentTerms { id:string; wallet:string; recipient:string; lamports:number; createdAt:number; expiresAt:number }

/** A wallet signs both the transfer and the order-bound memo. */
export function prepareSolPayment(terms:SolPaymentTerms,blockhash:string):Transaction {
 if(!/^[0-9a-f]{64}$/.test(terms.id)||!Number.isSafeInteger(terms.lamports)||terms.lamports<=0||!Number.isSafeInteger(terms.createdAt)||!Number.isSafeInteger(terms.expiresAt)||terms.expiresAt<=terms.createdAt)throw new Error('Invalid payment terms');
 const payer=new PublicKey(terms.wallet),recipient=new PublicKey(terms.recipient);
 if(payer.equals(recipient))throw new Error('Payment recipient equals payer');
 return new Transaction({feePayer:payer,recentBlockhash:blockhash}).add(
  SystemProgram.transfer({fromPubkey:payer,toPubkey:recipient,lamports:terms.lamports}),
  new TransactionInstruction({programId:MEMO_PROGRAM,keys:[],data:Buffer.from(`plot-order:${terms.id}`,'utf8')})
 );
}

/** Call only with getParsedTransaction(signature, {commitment:'finalized'}). */
export function verifyFinalizedSolPayment(tx:ParsedTransactionWithMeta|null,terms:SolPaymentTerms):void {
 if(!tx||!tx.meta||tx.meta.err||tx.blockTime==null||tx.blockTime*1000>terms.expiresAt||tx.blockTime*1000<terms.createdAt-1000)throw new Error('Payment not finalized within order validity');
 const accounts=tx.transaction.message.accountKeys;
 if(!accounts[0]?.signer||accounts[0].pubkey.toBase58()!==terms.wallet)throw new Error('Wrong payer');
 const instructions=tx.transaction.message.instructions;
 if(instructions.length!==2)throw new Error('Unexpected instructions');
 const [transfer,memo]=instructions;
 if(!('parsed' in transfer)||transfer.program!=='system'||transfer.parsed?.type!=='transfer')throw new Error('Invalid transfer');
 const info=transfer.parsed.info;
 if(info.source!==terms.wallet||info.destination!==terms.recipient||info.lamports!==terms.lamports)throw new Error('Payment terms mismatch');
 if(!('parsed' in memo)||memo.programId.toBase58()!==MEMO_PROGRAM.toBase58()||memo.parsed!==`plot-order:${terms.id}`)throw new Error('Order memo mismatch');
}

import type {Pool} from 'pg';
import type {Connection} from '@solana/web3.js';
import type {PaymentOrder,PaymentProvider} from './payment.js';

/** Stored terms are immutable, even if the operator changes the current package price. */
export class SolPaymentProvider implements PaymentProvider {
 readonly name='sol-devnet';
 constructor(private pool:Pool,private namespace:string,private connection:Connection,private recipient:string,private prices:Record<string,number>,private lifetimeSeconds=900){
  new PublicKey(recipient);
  if(!Number.isSafeInteger(lifetimeSeconds)||lifetimeSeconds<1||Object.values(prices).some(n=>!Number.isSafeInteger(n)||n<=0))throw new Error('Invalid SOL payment configuration');
 }
 async createOrder(input:{id:string;wallet:string;amount:string}):Promise<PaymentOrder>{
  if(new PublicKey(input.wallet).equals(new PublicKey(this.recipient)))throw new Error('Payment recipient equals payer');
  const price=this.prices[input.amount];if(!price)throw new Error('Unknown package');
  const {rows}=await this.pool.query(`INSERT INTO plot_private.plot_sol_payments(namespace,id,wallet,amount,recipient,lamports,expires_at)
   VALUES($1,$2,$3,$4,$5,$6,now()+($7 * interval '1 second')) ON CONFLICT(namespace,id) DO UPDATE SET id=excluded.id
   WHERE plot_sol_payments.wallet=excluded.wallet AND plot_sol_payments.amount=excluded.amount RETURNING *`,[this.namespace,input.id,input.wallet,input.amount,this.recipient,price,this.lifetimeSeconds]);
  if(!rows.length)throw new Error('Order conflict');return this.order(rows[0]);
 }
 private order(row:{id:string;wallet:string;amount:string;payment_signature:string|null}):PaymentOrder{return {id:row.id,wallet:row.wallet,amount:String(row.amount),environment:'test',status:row.payment_signature?'paid':'pending'};}
 private async row(id:string,wallet:string){const {rows}=await this.pool.query('SELECT * FROM plot_private.plot_sol_payments WHERE namespace=$1 AND id=$2 AND wallet=$3',[this.namespace,id,wallet]);if(!rows.length)throw new Error('Unknown order');return rows[0];}
 private terms(row:{id:string;wallet:string;recipient:string;lamports:string;created_at:Date;expires_at:Date}):SolPaymentTerms{return {id:row.id,wallet:row.wallet,recipient:row.recipient,lamports:Number(row.lamports),createdAt:row.created_at.getTime(),expiresAt:row.expires_at.getTime()};}
 async getOrder(id:string):Promise<PaymentOrder|null>{const {rows}=await this.pool.query('SELECT * FROM plot_private.plot_sol_payments WHERE namespace=$1 AND id=$2',[this.namespace,id]);return rows.length?this.order(rows[0]):null;}
 async prepare(id:string,wallet:string){const row=await this.row(id,wallet);if(row.payment_signature||Date.now()>=row.expires_at.getTime())throw new Error('Order unavailable');const {blockhash,lastValidBlockHeight}=await this.connection.getLatestBlockhash('finalized');const transaction=prepareSolPayment(this.terms(row),blockhash);return {transaction:transaction.serialize({requireAllSignatures:false,verifySignatures:false}).toString('base64'),lastValidBlockHeight,recipient:row.recipient,lamports:String(row.lamports),expiresAt:row.expires_at.toISOString()};}
 async confirm(id:string,wallet:string,signature:string){
  if(!/^[1-9A-HJ-NP-Za-km-z]{80,90}$/.test(signature))throw new Error('Invalid signature');
  const row=await this.row(id,wallet);if(row.payment_signature&&row.payment_signature!==signature)throw new Error('Order already paid');
  const tx=await this.connection.getParsedTransaction(signature,{commitment:'finalized',maxSupportedTransactionVersion:0});verifyFinalizedSolPayment(tx,this.terms(row));
  const result=await this.pool.query('UPDATE plot_private.plot_sol_payments SET payment_signature=$4 WHERE namespace=$1 AND id=$2 AND wallet=$3 AND (payment_signature IS NULL OR payment_signature=$4) RETURNING id',[this.namespace,id,wallet,signature]);
  if(!result.rowCount)throw new Error('Order conflict');
 }
}
