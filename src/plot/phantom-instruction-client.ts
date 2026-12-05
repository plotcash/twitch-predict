import {Buffer} from 'buffer';
import bs58 from 'bs58';
import {PublicKey,Transaction,TransactionInstruction} from '@solana/web3.js';
import {BYTE_PROVIDER_ID} from '../markets/byte/program.js';
import type {PlotAuthenticatedTransport} from './plot-account-client.js';
import {NotSubmittedError,type ManagedInstruction,type ManagedWalletClient,type PreparedHook} from './managed-wallet.js';

export type PhantomTransactionSigner={signTransaction(tx:Transaction):Promise<Transaction>};

const record=(value:unknown):value is Record<string,unknown>=>!!value&&typeof value==='object'&&!Array.isArray(value);
const NOT_PLACED='Your last bet was not placed and your balance was not charged. You can try again.';
/**
 * The server answered the broadcast with a 4xx before sending anything (invalid bytes, expired session, failed preflight).
 * 409 also covers an error the server could not classify, and 408, 5xx or a lost response prove nothing.
 */
const refused=(error:unknown)=>{
 const status=Number(error instanceof Error&&/\((\d{3})\)\.?$/.exec(error.message)?.[1]);
 return status>=400&&status<500&&status!==408&&status!==409;
};
const toInstruction=(ix:ManagedInstruction)=>new TransactionInstruction({programId:new PublicKey(ix.programId),keys:ix.accounts.map(a=>({pubkey:new PublicKey(a.pubkey),isSigner:a.isSigner,isWritable:a.isWritable})),data:Buffer.from(ix.data,'base64')});

/**
 * Injected browser wallet (Phantom) on a Byte market: the wallet signs the exact instruction as fee payer
 * and our server broadcasts those bytes. Everything before `onPrepared` is safely "not submitted", and so is a
 * broadcast the server refused.
 */
export class PhantomInstructionClient implements ManagedWalletClient {
 readonly providerName='Phantom';
 /** `notSent` is what the user reads when the server refused the broadcast: the bet copy by default, the bounty one on its route. */
 constructor(private readonly signer:PhantomTransactionSigner,private readonly api:PlotAuthenticatedTransport,private readonly wallet:string,private readonly path=`/api/plot/v1/providers/${BYTE_PROVIDER_ID}/managed-intents`,private readonly notSent=NOT_PLACED){}

 async executeInstructions(instructions:ManagedInstruction[],options:{idempotencyKey:string;onPrepared?:PreparedHook}){
  const id=/^plot-intent-([A-Za-z0-9-]{1,128})$/.exec(options.idempotencyKey)?.[1];
  if(!id||instructions.length!==1)throw new NotSubmittedError('Could not prepare the operation.');
  const response=await this.api.request('/api/managed-wallet/blockhash',{method:'GET'}).catch(()=>null);
  if(!record(response)||typeof response.blockhash!=='string')throw new NotSubmittedError('Could not prepare the transaction. Try again.');
  const tx=new Transaction({feePayer:new PublicKey(this.wallet),recentBlockhash:response.blockhash}).add(toInstruction(instructions[0]));
  const message=Buffer.from(tx.serializeMessage());
  const signed=await this.signer.signTransaction(tx).catch((error:unknown)=>{throw new NotSubmittedError(error instanceof Error&&error.message?error.message:'The wallet did not sign. Nothing was sent.');});
  // The same message (one identical instruction, our fee payer and blockhash) and a valid fee payer signature.
  const intact=(()=>{try{return Buffer.from(signed.serializeMessage()).equals(message)&&!!signed.signature&&signed.verifySignatures();}catch{return false;}})();
  if(!intact||!signed.signature)throw new NotSubmittedError('The wallet changed the transaction. Nothing was sent.');
  const signature=bs58.encode(signed.signature);
  await options.onPrepared?.(signature);
  await this.api.request(`${this.path}/${encodeURIComponent(id)}/broadcast`,{method:'POST',body:JSON.stringify({transaction:Buffer.from(signed.serialize()).toString('base64')})}).catch((error:unknown)=>{
   if(refused(error))throw new NotSubmittedError(this.notSent);
   throw error;
  });
  return {hash:signature};
 }

 pay():Promise<never>{return Promise.reject(new Error('Phantom pays from the wallet itself.'));}

 /** The reference is the signature itself, so the server can always look it up. */
 async lookup(ref:string){return {sent:true as const,hash:ref};}
}
