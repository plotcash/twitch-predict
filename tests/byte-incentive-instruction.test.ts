import {test} from 'node:test';
import assert from 'node:assert/strict';
import {Keypair,PublicKey,TransactionInstruction,type VersionedTransactionResponse} from '@solana/web3.js';
import {verifyManagedIntent,type ManagedInstruction,type ManagedIntentProof} from '../src/cloud/plot/managed-intents.js';
import {BYTE_ESCROW,BYTE_INCENTIVES_PATH,TRANSFER_CHECKED,buildByteIncentiveTransfer,decodeByteIncentiveTransfer,validateByteIncentive} from '../src/markets/byte/incentive.js';
import {BYTE_PROGRAM,BYTE_TOKEN_PROGRAM,BYTE_USDC_MINT,associatedTokenAddress} from '../src/markets/byte/program.js';
import type {PlotRequest} from '../src/plot/plot-intent-client.js';
import {swigExecution} from './fixtures/byte-transport.js';

const wallet=Keypair.generate().publicKey.toBase58();
const other=Keypair.generate().publicKey.toBase58();
const request=(amount='5000000',operation:string='add_incentive')=>({wallet,operation,parameters:{marketIdentity:'a'.repeat(64),option:0,amount}}) as PlotRequest;
const managed=(ix:TransactionInstruction):ManagedInstruction=>({programId:ix.programId.toBase58(),
  accounts:ix.keys.map(key=>({pubkey:key.pubkey.toBase58(),isSigner:key.isSigner,isWritable:key.isWritable})),data:Buffer.from(ix.data).toString('base64')});
const data=(units:bigint,decimals=6)=>{const out=Buffer.alloc(10);out[0]=TRANSFER_CHECKED;out.writeBigUInt64LE(units,1);out[9]=decimals;return out.toString('base64');};

test('the bounty transfer is a Tokenkeg transferChecked of USDC from the wallet to Byte escrow',()=>{
  const ix=managed(buildByteIncentiveTransfer({wallet,units:5_000_000n}));
  assert.equal(ix.programId,BYTE_TOKEN_PROGRAM);
  assert.equal(ix.data,data(5_000_000n));
  assert.deepEqual(ix.accounts,[
    {pubkey:associatedTokenAddress(wallet),isSigner:false,isWritable:true},
    {pubkey:BYTE_USDC_MINT,isSigner:false,isWritable:false},
    {pubkey:associatedTokenAddress(BYTE_ESCROW),isSigner:false,isWritable:true},
    {pubkey:wallet,isSigner:true,isWritable:false},
  ]);
  assert.deepEqual(decodeByteIncentiveTransfer(ix),{wallet,units:5_000_000n});
  assert.equal(BYTE_INCENTIVES_PATH,'/api/plot/v1/providers/byte-usdc-devnet/incentive-intents');
  validateByteIncentive(ix,request());
});

test('validateByteIncentive rejects other program, mint, escrow, source, amount or decimals',()=>{
  const exact=managed(buildByteIncentiveTransfer({wallet,units:5_000_000n}));
  const at=(index:number,pubkey:string)=>({...exact,accounts:exact.accounts.map((account,i)=>i===index?{...account,pubkey}:account)});
  const cases:Record<string,[ManagedInstruction,PlotRequest]>={
    program:[{...exact,programId:BYTE_PROGRAM},request()],
    mint:[at(1,'So11111111111111111111111111111111111111112'),request()],
    escrow:[at(2,associatedTokenAddress(other)),request()],
    'escrow owner instead of its token account':[at(2,BYTE_ESCROW),request()],
    source:[at(0,associatedTokenAddress(other)),request()],
    'another wallet signs':[at(3,other),request()],
    'amount in the instruction':[{...exact,data:data(5_000_001n)},request()],
    'amount in the request':[exact,request('4000000')],
    decimals:[{...exact,data:data(5_000_000n,9)},request()],
    'another Tokenkeg instruction':[{...exact,data:Buffer.from([3,...Buffer.from(data(5_000_000n),'base64').subarray(1,9)]).toString('base64')},request()],
    'wallet not a signer':[{...exact,accounts:exact.accounts.map((account,i)=>i===3?{...account,isSigner:false}:account)},request()],
    'escrow not writable':[{...exact,accounts:exact.accounts.map((account,i)=>i===2?{...account,isWritable:false}:account)},request()],
    'extra account':[{...exact,accounts:[...exact.accounts,{pubkey:other,isSigner:false,isWritable:false}]},request()],
    'not a bounty':[exact,request('5000000','place_prediction')],
    'another wallet in the request':[exact,{...request(),wallet:other}],
  };
  for(const [name,[ix,req]] of Object.entries(cases))assert.throws(()=>validateByteIncentive(ix,req),/^Error: Invalid Byte bounty\.$/,name);
});

const proofOf=(ix:ManagedInstruction,createdAt:number):ManagedIntentProof=>({programId:ix.programId,data:ix.data,wallet,
  accounts:ix.accounts.map(account=>({pubkey:account.pubkey,isSigner:account.isSigner})),createdAt,expiresAt:createdAt+120_000});
/** A compiled response where the wallet signs top-level (Phantom or a keypair wallet). */
const topLevel=(ixs:TransactionInstruction[],blockTime:number,signers=[wallet])=>{
  const keys=[...new Set([...signers,...ixs.flatMap(ix=>[...ix.keys.map(key=>key.pubkey.toBase58()),ix.programId.toBase58()])])];
  return {slot:1,blockTime,meta:{err:null,innerInstructions:[]},
    transaction:{message:{accountKeys:keys.map(key=>new PublicKey(key)),isAccountSigner:(index:number)=>signers.includes(keys[index]),
      instructions:ixs.map(ix=>({programIdIndex:keys.indexOf(ix.programId.toBase58()),accounts:ix.keys.map(key=>keys.indexOf(key.pubkey.toBase58())),data:ix.data}))}},
  } as unknown as VersionedTransactionResponse;
};

test('verifyManagedIntent accepts the exact transferChecked top-level and inside Swig',()=>{
  const ix=buildByteIncentiveTransfer({wallet,units:2_500_000n}),now=Math.floor(Date.now()/1000);
  const proof=proofOf(managed(ix),now*1000-1000);
  verifyManagedIntent(topLevel([ix],now),proof);
  verifyManagedIntent(swigExecution(ix,wallet),proof);
  // Exactly that transfer: another amount, or a second transfer riding along, is not the bounty.
  assert.throws(()=>verifyManagedIntent(topLevel([buildByteIncentiveTransfer({wallet,units:2_500_001n})],now),proof),/arguments do not match/);
  assert.throws(()=>verifyManagedIntent(topLevel([ix,buildByteIncentiveTransfer({wallet,units:1n})],now),proof),/did not run the expected instruction/);
});

test('verifyManagedIntent rejects outside the 2 minute window or unsigned',()=>{
  const ix=buildByteIncentiveTransfer({wallet,units:2_500_000n}),createdAt=Date.now()-60_000;
  const proof=proofOf(managed(ix),createdAt);
  verifyManagedIntent(topLevel([ix],Math.floor((createdAt+119_000)/1000)),proof);
  assert.throws(()=>verifyManagedIntent(topLevel([ix],Math.floor((createdAt+121_000)/1000)),proof),/outside its validity window/);
  assert.throws(()=>verifyManagedIntent(topLevel([ix],Math.floor((createdAt-5_000)/1000)),proof),/outside its validity window/);
  assert.throws(()=>verifyManagedIntent(topLevel([ix],Math.floor(createdAt/1000)+1,[other]),proof),/did not sign/);
});
