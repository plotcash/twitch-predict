import {Buffer} from 'node:buffer';
import bs58 from 'bs58';
import type {ParsedTransactionWithMeta,VersionedTransactionResponse} from '@solana/web3.js';

/**
 * Crossmint smart wallets on Solana are Swig PDAs. The wallet has no key of its own: a role key
 * signs a top-level Swig instruction and Swig runs the wrapped instructions by CPI, signing for
 * the wallet PDA. Those instructions therefore live in `meta.innerInstructions`, not in the message.
 *
 * Inner instructions carry no signer flags. Signer status is still enforced: the runtime only lets
 * the program that owns a PDA sign for it, and the callee (Plot, System, Token) rejects an
 * unsigned owner/authority. A successful inner instruction that names the wallet as its
 * owner/authority therefore proves the wallet authorized it.
 */
/** Crossmint's Swig deployment (observed on devnet, 2026-11-30). */
export const SWIG_PROGRAM='XmSwiXQsxSZYKVYbSAkkvQVvdrKo1nwwfvZBPQrLzbU';
/** Upstream Swig program (anagrambuild/swig-wallet), accepted for wallets on the canonical deployment. */
export const SWIG_UPSTREAM_PROGRAM='swigypWHEksbC64pWKwah1WTeh9JXwx8H1rJHLdbQMB';
const SWIG_PROGRAMS=new Set([SWIG_PROGRAM,SWIG_UPSTREAM_PROGRAM]);
/** Top-level instructions a Swig execution may carry besides the Swig call (fees, signature precompiles). */
const WRAPPER_PROGRAMS=new Set([
  'ComputeBudget111111111111111111111111111111',
  'Ed25519SigVerify111111111111111111111111111',
  'Secp256r1SigVerify1111111111111111111111111',
]);

type InnerGroup<T>={index:number;instructions:readonly T[]};
type WithHeight={stackHeight?:number|null};

/**
 * Returns the instructions Swig invoked directly (stack height 2). Throws unless the transaction is
 * exactly one Swig call plus allowed wrapper instructions, so nothing else can ride along.
 */
export function swigInvocations<T>(topLevelPrograms:readonly string[],inner:readonly InnerGroup<T>[]|null|undefined,failure:string):T[]{
  const calls=topLevelPrograms.map((program,index)=>({program,index})).filter(call=>!WRAPPER_PROGRAMS.has(call.program));
  if(calls.length!==1||!SWIG_PROGRAMS.has(calls[0].program))throw new Error(failure);
  const group=inner?.find(entry=>entry.index===calls[0].index);
  if(!group)throw new Error(failure);
  // Older RPCs omit stackHeight; then every inner instruction is kept and callers stay strict about extras.
  return group.instructions.filter(instruction=>{const height=(instruction as WithHeight).stackHeight;return height==null||height===2;});
}

export type DecodedInstruction={programId:string;accounts:string[];data:Buffer};
export type CompiledExecution={swig:boolean;instructions:DecodedInstruction[];isSigner:(key:string)=>boolean};

type RawCompiled={programIdIndex:number;accounts?:number[];accountKeyIndexes?:number[];data:Uint8Array|string;stackHeight?:number|null};
const toBase58=(key:unknown)=>typeof key==='string'?key:(key as {toBase58():string}).toBase58();
const decodeData=(data:Uint8Array|string)=>Buffer.from(typeof data==='string'?bs58.decode(data):data);

/**
 * Instructions the wallet executed in a compiled (getTransaction) response: the message itself when
 * the wallet signed top-level (Phantom, keypair-managed wallets), or Swig's direct CPIs otherwise.
 */
export function compiledExecution(tx:VersionedTransactionResponse,wallet:string,failure:string):CompiledExecution{
  const message=tx.transaction.message as unknown as {
    accountKeys?:unknown[];staticAccountKeys?:unknown[];
    instructions?:RawCompiled[];compiledInstructions?:RawCompiled[];
    isAccountSigner?:(index:number)=>boolean;
  };
  const loaded=tx.meta?.loadedAddresses;
  const keys=[...(message.accountKeys??message.staticAccountKeys??[]),...(loaded?.writable??[]),...(loaded?.readonly??[])].map(toBase58);
  const signers=new Set(keys.filter((_key,index)=>message.isAccountSigner?.(index)===true));
  const decode=(raw:RawCompiled):DecodedInstruction=>({programId:keys[raw.programIdIndex]??'',accounts:(raw.accounts??raw.accountKeyIndexes??[]).map(index=>keys[index]??''),data:decodeData(raw.data)});
  const top=message.compiledInstructions??message.instructions??[];
  if(signers.has(wallet))return {swig:false,instructions:top.map(decode),isSigner:key=>signers.has(key)};
  const inner=(tx.meta?.innerInstructions??[]) as unknown as InnerGroup<RawCompiled>[];
  const invoked=swigInvocations(top.map(raw=>keys[raw.programIdIndex]??''),inner,failure);
  return {swig:true,instructions:invoked.map(decode),isSigner:()=>false};
}

type ParsedInstruction=ParsedTransactionWithMeta['transaction']['message']['instructions'][number];

/** Same as `compiledExecution` for getParsedTransaction responses (payment verifiers). */
export function parsedExecution(tx:ParsedTransactionWithMeta,wallet:string,failure:string):ParsedInstruction[]{
  const message=tx.transaction.message;
  if(message.accountKeys.some(account=>account.pubkey.toBase58()===wallet&&account.signer))return message.instructions;
  const programs=message.instructions.map(instruction=>(instruction as {programId?:{toBase58():string}}).programId?.toBase58()??'');
  return swigInvocations(programs,tx.meta?.innerInstructions as InnerGroup<ParsedInstruction>[]|null|undefined,failure);
}
