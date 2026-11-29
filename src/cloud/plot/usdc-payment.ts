import {PublicKey,type Connection,type ParsedTransactionWithMeta} from '@solana/web3.js';
import type {Pool} from 'pg';
import type {PaymentOrder,PaymentProvider} from './payment.js';

export const USDC_DEVNET='4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU';
const TOKEN_PROGRAM=new PublicKey('TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA');
const ATA_PROGRAM=new PublicKey('ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL');
const MEMO_PROGRAM=new PublicKey('MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr');
const COMPUTE='ComputeBudget111111111111111111111111111111';
const ata=(owner:string,mint:string)=>PublicKey.findProgramAddressSync([new PublicKey(owner).toBuffer(),TOKEN_PROGRAM.toBuffer(),new PublicKey(mint).toBuffer()],ATA_PROGRAM)[0];

export interface UsdcPaymentTerms{id:string;wallet:string;recipient:string;mint:string;units:string;createdAt:number;expiresAt:number}

/** Call only with getParsedTransaction(signature,{commitment:'finalized'}). */
export function verifyFinalizedUsdcPayment(tx:ParsedTransactionWithMeta|null,terms:UsdcPaymentTerms):void{
  if(!tx||!tx.meta||tx.meta.err||tx.blockTime==null||tx.blockTime*1000>terms.expiresAt||tx.blockTime*1000<terms.createdAt-1000)throw new Error('Payment not finalized within order validity');
  const accounts=tx.transaction.message.accountKeys;
  if(!accounts.some(account=>account.pubkey.toBase58()===terms.wallet&&account.signer))throw new Error('Wrong payer');
  const source=ata(terms.wallet,terms.mint).toBase58(),destination=ata(terms.recipient,terms.mint).toBase58();
  let transfer=false,memo:string|undefined;
  for(const instruction of tx.transaction.message.instructions){
    if('parsed' in instruction&&instruction.programId.equals(TOKEN_PROGRAM)){
      if(transfer)throw new Error('Unexpected instructions');
      const parsed=instruction.parsed as {type?:string;info?:{mint?:string;authority?:string;source?:string;destination?:string;tokenAmount?:{amount?:string}}};
      if(parsed.type!=='transferChecked'||parsed.info?.mint!==terms.mint||parsed.info?.authority!==terms.wallet||parsed.info?.source!==source||parsed.info?.destination!==destination||parsed.info?.tokenAmount?.amount!==terms.units)throw new Error('Payment terms mismatch');
      transfer=true;continue;
    }
    if('parsed' in instruction&&instruction.programId.equals(MEMO_PROGRAM)){memo=String(instruction.parsed);continue;}
    if(instruction.programId.equals(ATA_PROGRAM)||instruction.programId.toBase58()===COMPUTE)continue;
    throw new Error('Unexpected instructions');
  }
  if(!transfer)throw new Error('Invalid transfer');
  if(memo!==undefined&&memo!==`plot-order:${terms.id}`)throw new Error('Order memo mismatch');
}

export class UsdcPaymentProvider implements PaymentProvider{
  readonly name='usdc-devnet';
  constructor(private pool:Pool,private namespace:string,private connection:Connection,private recipient:string,private prices:Record<string,string>,private mint=USDC_DEVNET,private lifetimeSeconds=900){
    new PublicKey(recipient);new PublicKey(mint);
    if(Object.values(prices).some(units=>!/^[1-9][0-9]{0,19}$/.test(units)))throw new Error('Invalid USDC price');
  }
  async createOrder(input:{id:string;wallet:string;amount:string}):Promise<PaymentOrder>{
    const units=this.prices[input.amount];if(!units)throw new Error('Unknown package');
    if(new PublicKey(input.wallet).equals(new PublicKey(this.recipient)))throw new Error('Payment recipient equals payer');
    const {rows}=await this.pool.query(`INSERT INTO plot_private.plot_usdc_payments(namespace,id,wallet,amount,recipient,mint,units,expires_at)
      VALUES($1,$2,$3,$4,$5,$6,$7,now()+($8 * interval '1 second')) ON CONFLICT(namespace,id) DO UPDATE SET id=excluded.id
      WHERE plot_usdc_payments.wallet=excluded.wallet AND plot_usdc_payments.amount=excluded.amount AND plot_usdc_payments.units=excluded.units RETURNING *`,[this.namespace,input.id,input.wallet,input.amount,this.recipient,this.mint,units,this.lifetimeSeconds]);
    if(!rows.length)throw new Error('Order conflict');
    return {id:rows[0].id,wallet:rows[0].wallet,amount:String(rows[0].amount),environment:'test',status:rows[0].payment_signature?'paid':'pending'};
  }
  async getOrder(id:string):Promise<PaymentOrder|null>{
    const {rows}=await this.pool.query('SELECT * FROM plot_private.plot_usdc_payments WHERE namespace=$1 AND id=$2',[this.namespace,id]);
    if(!rows.length)return null;
    return {id:rows[0].id,wallet:rows[0].wallet,amount:String(rows[0].amount),environment:'test',status:rows[0].payment_signature?'paid':'pending'};
  }
  packages(){return Object.entries(this.prices).map(([plot,units])=>({plot,units}));}
  private async row(id:string,wallet:string){const {rows}=await this.pool.query('SELECT * FROM plot_private.plot_usdc_payments WHERE namespace=$1 AND id=$2 AND wallet=$3',[this.namespace,id,wallet]);if(!rows.length)throw new Error('Unknown order');return rows[0];}
  async prepare(id:string,wallet:string){
    const row=await this.row(id,wallet);if(row.payment_signature||Date.now()>=row.expires_at.getTime())throw new Error('Order unavailable');
    return {recipient:row.recipient,mint:row.mint,units:String(row.units),expiresAt:row.expires_at.toISOString()};
  }
  async confirm(id:string,wallet:string,signature:string){
    if(!/^[1-9A-HJ-NP-Za-km-z]{64,90}$/.test(signature))throw new Error('Invalid signature');
    const row=await this.row(id,wallet);
    if(row.payment_signature&&row.payment_signature!==signature)throw new Error('Order already paid');
    if(!row.payment_signature){const used=await this.pool.query('SELECT id FROM plot_private.plot_usdc_payments WHERE namespace=$1 AND payment_signature=$2 AND id<>$3',[this.namespace,signature,id]);if(used.rowCount)throw new Error('Payment already used');}
    const tx=await this.connection.getParsedTransaction(signature,{commitment:'finalized',maxSupportedTransactionVersion:0});
    verifyFinalizedUsdcPayment(tx,{id:row.id,wallet:row.wallet,recipient:row.recipient,mint:row.mint,units:String(row.units),createdAt:row.created_at.getTime(),expiresAt:row.expires_at.getTime()});
    const result=await this.pool.query('UPDATE plot_private.plot_usdc_payments SET payment_signature=$4 WHERE namespace=$1 AND id=$2 AND wallet=$3 AND (payment_signature IS NULL OR payment_signature=$4) RETURNING id',[this.namespace,id,wallet,signature]);
    if(!result.rowCount)throw new Error('Order conflict');
  }
}
