import {readFile} from 'node:fs/promises';
import {Connection,Keypair,Transaction,type TransactionInstruction} from '@solana/web3.js';
import {DEVNET_GENESIS,buildPlaceBetToken} from '../../src/markets/byte/program.js';

// The counterparty's bet on No, straight on Byte from a devnet keypair, so the market has two sides and resolves with a payout.
// The secret key stays inside these functions: never logged, annotated or quoted in an error.

/** Reads the keypair. Errors never quote the file: a parse error could include the secret key. */
export async function loadKeypair(file:string):Promise<Keypair>{
  try{return Keypair.fromSecretKey(Uint8Array.from(JSON.parse(await readFile(file,'utf8')) as number[]));}
  catch{throw new Error('PLOT_LIVE_BYTE_COUNTER_KEYPAIR is not a readable Solana keypair JSON file');}
}

/** Pure instruction: buildPlaceBetToken({market,bettor,option,amount,nonce,minWeight:0n}). */
export function counterBetInstruction(o:{market:string;bettor:string;option:number;amount:bigint;nonce:bigint}):TransactionInstruction{
  return buildPlaceBetToken({...o,minWeight:0n});
}

/** Checks the devnet genesis before signing, signs as fee payer, sends and confirms 'confirmed'. Returns the signature and pubkey. */
export async function placeCounterBet(o:{keypairFile:string;rpcUrl:string;market:string;option:number;amount:bigint}):Promise<{signature:string;bettor:string}>{
  const connection=new Connection(o.rpcUrl,'confirmed');
  if(await connection.getGenesisHash()!==DEVNET_GENESIS)throw new Error('PLOT_LIVE_RPC_URL is not Solana devnet (genesis mismatch)');
  const signer=await loadKeypair(o.keypairFile);
  const bettor=signer.publicKey.toBase58();
  const ix=counterBetInstruction({market:o.market,bettor,option:o.option,amount:o.amount,nonce:BigInt(Date.now())});
  const {blockhash,lastValidBlockHeight}=await connection.getLatestBlockhash('confirmed');
  const tx=new Transaction({feePayer:signer.publicKey,blockhash,lastValidBlockHeight}).add(ix);
  tx.sign(signer);
  const signature=await connection.sendRawTransaction(tx.serialize());
  const {value}=await connection.confirmTransaction({signature,blockhash,lastValidBlockHeight},'confirmed');
  if(value.err)throw new Error(`the counter bet ${signature} failed on-chain`);
  return {signature,bettor};
}
