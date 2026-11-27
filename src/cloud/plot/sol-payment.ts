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
