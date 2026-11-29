import {Buffer} from 'node:buffer';
import {Connection,PublicKey,type VersionedTransactionResponse} from '@solana/web3.js';

export const MEMO_PROGRAM=new PublicKey('MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr');
const signaturePattern=/^[1-9A-HJ-NP-Za-km-z]{64,90}$/;

export type MemoProof={wallet:string;memo:string};
export type MemoVerifier=(signature:string)=>Promise<MemoProof>;

/** Reads a finalized transaction and returns the single signer of its Memo instruction. */
export function memoProofOf(tx:VersionedTransactionResponse,memoProgram:PublicKey=MEMO_PROGRAM):MemoProof{
  if(tx.meta?.err)throw new Error('La transacción del memo falló.');
  const message=tx.transaction.message as unknown as {
    accountKeys?:PublicKey[];staticAccountKeys?:PublicKey[];
    instructions?:{programIdIndex:number;accounts:number[];data:Uint8Array}[];
    compiledInstructions?:{programIdIndex:number;accounts?:number[];accountKeyIndexes?:number[];data:Uint8Array}[];
    isAccountSigner?:(index:number)=>boolean;
  };
  const keys=message.accountKeys??message.staticAccountKeys??[];
  const instructions=(message.compiledInstructions??message.instructions??[]).map((instruction)=>{
    const raw=instruction as {programIdIndex:number;accounts?:number[];accountKeyIndexes?:number[];data:Uint8Array};
    return {programIdIndex:raw.programIdIndex,accounts:raw.accounts??raw.accountKeyIndexes??[],data:raw.data};
  });
  const isSigner=(index:number)=>message.isAccountSigner?.(index)===true;
  const matches=instructions.filter((instruction)=>keys[instruction.programIdIndex]?.equals(memoProgram));
  if(matches.length!==1)throw new Error('La transacción no tiene un memo de acceso.');
  const [instruction]=matches;
  const signers=instruction.accounts.filter((_account,index)=>isSigner(instruction.accounts[index])).map(index=>keys[index]);
  if(signers.length!==1)throw new Error('El memo tiene que estar firmado por una sola wallet.');
  return {wallet:signers[0].toBase58(),memo:Buffer.from(instruction.data).toString('utf8')};
}

export function createMemoVerifier(connection:Connection,memoProgram:PublicKey=MEMO_PROGRAM):MemoVerifier{
  return async(signature)=>{
    if(!signaturePattern.test(signature))throw new Error('Firma de Solana inválida.');
    const tx=await connection.getTransaction(signature,{commitment:'confirmed',maxSupportedTransactionVersion:0});
    if(!tx)throw new Error('La transacción del memo todavía no está confirmada.');
    return memoProofOf(tx,memoProgram);
  };
}
