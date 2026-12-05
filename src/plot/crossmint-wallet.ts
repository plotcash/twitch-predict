import {Buffer} from 'buffer';
import bs58 from 'bs58';
import {PublicKey,SystemProgram,TransactionInstruction,TransactionMessage,VersionedTransaction} from '@solana/web3.js';
import {NotSubmittedError,type ManagedInstruction,type ManagedWalletClient,type PreparedHook} from './managed-wallet.js';

/**
 * Structural subset of `SolanaWallet.from(wallet)` from @crossmint/wallets-sdk. The SDK bundles its own
 * @solana/web3.js, so the transaction crosses the boundary serialized (base58), not as a class instance.
 * Sending is split in two: `prepareOnly` creates the transaction (nothing can execute without an
 * approval), then `approve` signs it and Crossmint broadcasts. `transaction(id)` reports its status.
 */
export type CrossmintSolanaWallet={
  address:string;
  sendTransaction(params:{serializedTransaction:string;options:{prepareOnly:true}}):Promise<{transactionId:string;hash?:string}>;
  approve(params:{transactionId:string}):Promise<{hash?:string}>;
  transaction(transactionId:string):Promise<{status?:string;onChain?:{txId?:string;txHash?:string}}>;
};

const MEMO_PROGRAM=new PublicKey('MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr');
const TOKEN_PROGRAM=new PublicKey('TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA');
const ATA_PROGRAM=new PublicKey('ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL');
/** Decimals of the SPL mints the app pays with; unknown mints are refused rather than guessed. */
const USDC_DEVNET='4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU';
export const MINT_DECIMALS:Record<string,number>={[USDC_DEVNET]:6};

/** Statuses in which Crossmint never put the transaction on chain (or it moved no funds). */
const UNSENT=new Set(['awaiting-approval','cancelled','failed']);
const unsentMessage=(error:unknown)=>error instanceof Error&&error.name==='AuthRejectedError'?'You canceled the confirmation. Nothing was sent; you can try again.':'The confirmation did not finish. Nothing was sent; you can try again.';
const EXPIRED_BEFORE_SEND='The transaction expired before it could be sent. Nothing was charged; you can try again.';
/** Crossmint rejects a transaction whose blockhash expired, e.g. while the user typed the device code.
 *  Signer-session and JWT expiries mention "session" and are not fixed by a new blockhash. */
const expiredBlockhash=(error:unknown)=>error instanceof Error&&/expired/i.test(error.message)&&!/session/i.test(error.message);
const notPrepared=(error:unknown)=>new NotSubmittedError(expiredBlockhash(error)?EXPIRED_BEFORE_SEND
  :error instanceof Error&&error.message?`Could not prepare the operation: ${error.message}`:'Could not prepare the operation.');

const ata=(owner:PublicKey,mint:PublicKey)=>PublicKey.findProgramAddressSync([owner.toBuffer(),TOKEN_PROGRAM.toBuffer(),mint.toBuffer()],ATA_PROGRAM)[0];
const units=(value:string)=>{if(!/^[1-9][0-9]{0,19}$/.test(value))throw new Error('Invalid amount.');const amount=BigInt(value);if(amount>0xffffffffffffffffn)throw new Error('Invalid amount.');return amount;};
const u64=(value:bigint)=>{const bytes=Buffer.alloc(8);bytes.writeBigUInt64LE(value);return bytes;};

function toInstruction(instruction:ManagedInstruction){
  return new TransactionInstruction({programId:new PublicKey(instruction.programId),keys:instruction.accounts.map(account=>({pubkey:new PublicKey(account.pubkey),isSigner:account.isSigner,isWritable:account.isWritable})),data:Buffer.from(instruction.data,'base64')});
}
function memo(text:string){return new TransactionInstruction({programId:MEMO_PROGRAM,keys:[],data:Buffer.from(text,'utf8')});}

/** Instructions for an SPL payment: create the recipient ATA if missing, then a checked transfer. */
export function splPaymentInstructions(owner:PublicKey,destination:PublicKey,mint:PublicKey,amount:bigint){
  const decimals=MINT_DECIMALS[mint.toBase58()];
  if(decimals===undefined)throw new Error('Token no soportado.');
  const source=ata(owner,mint),target=ata(destination,mint);
  return [
    // CreateIdempotent (1): no-op when the treasury ATA already exists.
    new TransactionInstruction({programId:ATA_PROGRAM,keys:[
      {pubkey:owner,isSigner:true,isWritable:true},{pubkey:target,isSigner:false,isWritable:true},{pubkey:destination,isSigner:false,isWritable:false},
      {pubkey:mint,isSigner:false,isWritable:false},{pubkey:SystemProgram.programId,isSigner:false,isWritable:false},{pubkey:TOKEN_PROGRAM,isSigner:false,isWritable:false},
    ],data:Buffer.from([1])}),
    // TransferChecked (12): amount u64 LE + decimals.
    new TransactionInstruction({programId:TOKEN_PROGRAM,keys:[
      {pubkey:source,isSigner:false,isWritable:true},{pubkey:mint,isSigner:false,isWritable:false},
      {pubkey:target,isSigner:false,isWritable:true},{pubkey:owner,isSigner:true,isWritable:false},
    ],data:Buffer.concat([Buffer.from([12]),u64(amount),Buffer.from([decimals])])}),
  ];
}

/**
 * Crossmint adapter. The transaction names the smart wallet as fee payer and owner, as Crossmint's
 * API expects; Crossmint wraps it in a Swig execution, pays the fee and broadcasts it. The server
 * verifies the landed transaction (see cloud/plot/swig-execution.ts), never this response.
 */
export function crossmintWallet(wallet:CrossmintSolanaWallet,options:{blockhash:()=>Promise<string>}):ManagedWalletClient{
  const owner=new PublicKey(wallet.address);
  let prefetched:{at:number;value:Promise<string|null>}|null=null;
  // A prefetched blockhash is used once and only while recent; otherwise ask for a new one.
  const blockhash=async()=>{const ready=prefetched;prefetched=null;return (ready&&Date.now()-ready.at<20_000?await ready.value:null)??options.blockhash();};
  const status=async(id:string)=>{const tx=await wallet.transaction(id);return {status:tx?.status??'',hash:tx?.onChain?.txId??tx?.onChain?.txHash};};
  const send=async(instructions:TransactionInstruction[],onPrepared?:PreparedHook)=>{
    // Preparing never executes anything: any failure here is safely "not submitted".
    const prepare=async(hash:()=>Promise<string>)=>{
      const recentBlockhash=await hash().catch((error:unknown)=>{throw new NotSubmittedError(error instanceof Error&&error.message?error.message:'Could not prepare the operation.');});
      const message=new TransactionMessage({payerKey:owner,recentBlockhash,instructions}).compileToV0Message();
      return wallet.sendTransaction({serializedTransaction:bs58.encode(new VersionedTransaction(message).serialize()),options:{prepareOnly:true}});
    };
    const prepared=await prepare(blockhash).catch((error:unknown)=>{
      if(error instanceof NotSubmittedError)throw error;
      if(!expiredBlockhash(error))throw notPrepared(error);
      // A new device asks for a code before Crossmint creates the transaction, and the blockhash can expire
      // meanwhile. Nothing exists yet and the signer is ready now: one more try with a newly fetched blockhash.
      return prepare(options.blockhash).catch((retry:unknown)=>{throw retry instanceof NotSubmittedError?retry:notPrepared(retry);});
    });
    await onPrepared?.(prepared.transactionId);
    try{
      const approved=await wallet.approve({transactionId:prepared.transactionId});
      if(approved?.hash)return {hash:approved.hash};
      // approve can resolve with a transaction that failed on-chain (e.g. a program error): nothing landed.
      const found=await status(prepared.transactionId);
      if(found.status==='failed')throw new NotSubmittedError('The bet could not be placed on-chain. Nothing was charged; you can try again.');
      return {hash:found.hash};
    }catch(error){
      // A slow or failed confirmation (expired code, cancelled prompt, signer error) is only
      // retryable when Crossmint itself says the transaction never went out.
      const found=await status(prepared.transactionId).catch(()=>null);
      if(found?.status==='failed')throw new NotSubmittedError('The bet could not be placed on-chain. Nothing was charged; you can try again.');
      if(found&&UNSENT.has(found.status))throw new NotSubmittedError(unsentMessage(error));
      throw error;
    }
  };
  return {
    providerName:'Crossmint',
    prefetch:()=>{prefetched={at:Date.now(),value:options.blockhash().catch(()=>null)};},
    executeInstructions:(instructions,{onPrepared}={idempotencyKey:''})=>send(instructions.map(toInstruction),onPrepared),
    pay:({destination,amount,mint,memo:text},hooks)=>{
      const to=new PublicKey(destination),value=units(amount);
      if(to.equals(owner))throw new Error('The treasury cannot be your wallet.');
      const transfer=mint?splPaymentInstructions(owner,to,new PublicKey(mint),value):[SystemProgram.transfer({fromPubkey:owner,toPubkey:to,lamports:value})];
      return send(text?[...transfer,memo(text)]:transfer,hooks?.onPrepared);
    },
    lookup:async ref=>{const found=await status(ref);return UNSENT.has(found.status)?{sent:false}:{sent:true,hash:found.hash};},
  };
}
