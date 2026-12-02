import {test} from 'node:test';
import assert from 'node:assert/strict';
import bs58 from 'bs58';
import {Keypair,PublicKey,type ParsedTransactionWithMeta,type VersionedTransactionResponse} from '@solana/web3.js';
import {verifyManagedIntent} from '../src/cloud/plot/managed-intents.js';
import {verifyFinalizedSolPayment} from '../src/cloud/plot/sol-payment.js';
import {verifyFinalizedUsdcPayment,USDC_DEVNET} from '../src/cloud/plot/usdc-payment.js';
import {SWIG_PROGRAM} from '../src/cloud/plot/swig-execution.js';

// A Crossmint smart wallet: role key signs top-level, Swig signs for the wallet PDA by CPI.
const role=Keypair.generate().publicKey.toBase58();
const wallet=Keypair.generate().publicKey.toBase58();
const config=Keypair.generate().publicKey.toBase58();
const program=Keypair.generate().publicKey.toBase58();
const system=PublicKey.default.toBase58();
const compute='ComputeBudget111111111111111111111111111111';
const secp256r1='Secp256r1SigVerify1111111111111111111111111';
const data=Buffer.from([1,2,3,4]).toString('base64');
const proof={programId:program,wallet,data,accounts:[{pubkey:wallet,isSigner:true},{pubkey:system,isSigner:false}],createdAt:900_000,expiresAt:1_100_000};

type Ix={program:string;accounts:string[];data?:string;stackHeight?:number};
function swigIntent({top=[compute,secp256r1,SWIG_PROGRAM],inner=[{program,accounts:[wallet,system],data,stackHeight:2},{program:system,accounts:[wallet],stackHeight:3}] as Ix[],swigIndex=2}={}){
  const keys=[role,config,wallet,system,program,SWIG_PROGRAM,compute,secp256r1];
  const at=(key:string)=>{const index=keys.indexOf(key);assert.ok(index>=0,key);return index;};
  return {
    meta:{err:null,innerInstructions:[{index:swigIndex,instructions:inner.map(ix=>({programIdIndex:at(ix.program),accounts:ix.accounts.map(at),data:bs58.encode(Buffer.from(ix.data??'','base64')),stackHeight:ix.stackHeight}))}]},
    blockTime:1000,
    transaction:{message:{accountKeys:keys.map(key=>new PublicKey(key)),instructions:top.map(p=>({programIdIndex:at(p),accounts:p===SWIG_PROGRAM?[at(config),at(wallet),at(role)]:[],data:''})),isAccountSigner:(index:number)=>index===0}},
  } as unknown as VersionedTransactionResponse;
}

test('a Swig smart wallet intent is accepted when Swig directly invokes the stored instruction',()=>{
  verifyManagedIntent(swigIntent(),proof);
});
test('a Swig execution must invoke the stored instruction exactly once with the same accounts and data',()=>{
  const twice=[{program,accounts:[wallet,system],data,stackHeight:2},{program,accounts:[wallet,system],data,stackHeight:2}];
  assert.throws(()=>verifyManagedIntent(swigIntent({inner:twice}),proof),/The transaction did not run the expected instruction\./);
  assert.throws(()=>verifyManagedIntent(swigIntent({inner:[{program,accounts:[wallet,system],data:Buffer.from([9]).toString('base64'),stackHeight:2}]}),proof),/The arguments do not match\./);
  assert.throws(()=>verifyManagedIntent(swigIntent({inner:[{program,accounts:[config,system],data,stackHeight:2}]}),proof),/accounts/);
});
test('an instruction nested below another program inside Swig does not count',()=>{
  assert.throws(()=>verifyManagedIntent(swigIntent({inner:[{program:system,accounts:[wallet],stackHeight:2},{program,accounts:[wallet,system],data,stackHeight:3}]}),proof),/The transaction did not run the expected instruction\./);
});
test('a transaction that is not a single Swig execution is rejected when the wallet did not sign',()=>{
  assert.throws(()=>verifyManagedIntent(swigIntent({top:[program],swigIndex:0}),proof),/did not sign/);
  assert.throws(()=>verifyManagedIntent(swigIntent({top:[SWIG_PROGRAM,program],swigIndex:0}),proof),/did not sign/);
});

const recipient=Keypair.generate().publicKey.toBase58();
const orderId='a'.repeat(64);
function parsedSwig(inner:unknown[],top:string[]=[compute,SWIG_PROGRAM]){
  return {
    meta:{err:null,innerInstructions:[{index:top.indexOf(SWIG_PROGRAM),instructions:inner}]},
    blockTime:1000,
    transaction:{message:{accountKeys:[{pubkey:new PublicKey(role),signer:true},{pubkey:new PublicKey(wallet),signer:false}],instructions:top.map(p=>({programId:new PublicKey(p),accounts:[],data:''}))}},
  } as unknown as ParsedTransactionWithMeta;
}

test('a SOL purchase paid by a Swig smart wallet is accepted; terms are still enforced',()=>{
  const transfer=(lamports=1000)=>({program:'system',programId:new PublicKey(system),parsed:{type:'transfer',info:{source:wallet,destination:recipient,lamports}},stackHeight:2});
  const terms={id:orderId,wallet,recipient,lamports:1000,createdAt:900_000,expiresAt:1_100_000};
  verifyFinalizedSolPayment(parsedSwig([transfer()]),terms);
  assert.throws(()=>verifyFinalizedSolPayment(parsedSwig([transfer(999)]),terms),/mismatch/i);
  assert.throws(()=>verifyFinalizedSolPayment(parsedSwig([transfer()],[compute,program]),terms),/Wrong payer/);
});

test('a USDC purchase paid by a Swig smart wallet is accepted; extra wrapped instructions are rejected',()=>{
  const token=new PublicKey('TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA'),ataProgram=new PublicKey('ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL');
  const ata=(owner:string)=>PublicKey.findProgramAddressSync([new PublicKey(owner).toBuffer(),token.toBuffer(),new PublicKey(USDC_DEVNET).toBuffer()],ataProgram)[0].toBase58();
  const transfer={programId:token,parsed:{type:'transferChecked',info:{mint:USDC_DEVNET,authority:wallet,source:ata(wallet),destination:ata(recipient),tokenAmount:{amount:'1000000'}}},stackHeight:2};
  const terms={id:orderId,wallet,recipient,mint:USDC_DEVNET,units:'1000000',createdAt:900_000,expiresAt:1_100_000};
  verifyFinalizedUsdcPayment(parsedSwig([transfer]),terms);
  assert.throws(()=>verifyFinalizedUsdcPayment(parsedSwig([transfer,{programId:new PublicKey(program),accounts:[],data:'',stackHeight:2}]),terms),/Unexpected instructions/);
});
