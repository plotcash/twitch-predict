import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {Keypair,PublicKey,type VersionedTransactionResponse} from '@solana/web3.js';
import {Points} from '../src/points.js';
import {Auth} from '../src/auth.js';
import {MEMO_PROGRAM,memoProofOf} from '../src/pollar-memo.js';

const wallet=Keypair.generate().publicKey;
type VerifierState={memo:string;fail:boolean;calls:number};

function memoTransaction(owner:PublicKey,memo:string):VersionedTransactionResponse{
  return {
    meta:{err:null},
    transaction:{message:{accountKeys:[owner,MEMO_PROGRAM],instructions:[{programIdIndex:1,accounts:[0],data:Buffer.from(memo)}],isAccountSigner:(index:number)=>index===0}},
  } as unknown as VersionedTransactionResponse;
}

async function fixture(run:(points:Points,auth:Auth,tick:(ms:number)=>void,state:VerifierState)=>Promise<void>){
  const dir=await mkdtemp(`${tmpdir()}/pollar-auth-`);
  let clock=Date.now();
  const state:VerifierState={memo:'',fail:false,calls:0};
  try{
    const points=new Points(dir);await points.load();
    const auth=new Auth(points,()=>clock,async()=>{
      state.calls+=1;
      if(state.fail)throw new Error('La transacción del memo todavía no está confirmada.');
      return {wallet:wallet.toBase58(),memo:state.memo};
    });
    await run(points,auth,ms=>{clock+=ms;},state);
  }finally{await rm(dir,{recursive:true,force:true});}
}

test('memo proof returns the single signer and the memo text',()=>{
  const proof=memoProofOf(memoTransaction(wallet,'PLOT:abc123'));
  assert.equal(proof.wallet,wallet.toBase58());
  assert.equal(proof.memo,'PLOT:abc123');
});

test('memo proof reads versioned messages that use accountKeyIndexes',()=>{
  const tx={
    meta:{err:null},
    transaction:{message:{
      staticAccountKeys:[wallet,MEMO_PROGRAM],
      compiledInstructions:[{programIdIndex:1,accountKeyIndexes:[0],data:Buffer.from('PLOT:def456')}],
      isAccountSigner:(index:number)=>index===0,
    }},
  } as unknown as VersionedTransactionResponse;
  const proof=memoProofOf(tx);
  assert.equal(proof.wallet,wallet.toBase58());
  assert.equal(proof.memo,'PLOT:def456');
});

test('memo proof rejects a transaction signed by two wallets',()=>{
  const tx=memoTransaction(wallet,'PLOT:abc123');
  const message=tx.transaction.message as unknown as {accountKeys:PublicKey[];instructions:{programIdIndex:number;accounts:number[];data:Buffer}[];isAccountSigner:(index:number)=>boolean};
  message.accountKeys.push(Keypair.generate().publicKey);
  message.instructions[0].accounts=[0,2];
  message.isAccountSigner=(index)=>index===0||index===2;
  assert.throws(()=>memoProofOf(tx),/una sola wallet/);
});

test('pollar challenge issues a memo nonce and the verified memo opens a session once',()=>fixture(async(points,auth,_tick,state)=>{
  const challenge=auth.pollarChallenge();
  assert.match(challenge.nonce,/^[a-f0-9]{24}$/);
  assert.equal(challenge.memo,`PLOT:${challenge.nonce}`);
  state.memo=challenge.memo;
  const result=await auth.pollarAuthenticate(challenge.nonce,'sig');
  assert.equal(result.account.wallet,wallet.toBase58());
  assert.equal(points.me(result.token).wallet,wallet.toBase58());
  await assert.rejects(()=>auth.pollarAuthenticate(challenge.nonce,'sig'),/venció/);
}));

test('an unconfirmed memo keeps the nonce for the retry',()=>fixture(async(_points,auth,_tick,state)=>{
  const challenge=auth.pollarChallenge();
  state.memo=challenge.memo;
  state.fail=true;
  await assert.rejects(()=>auth.pollarAuthenticate(challenge.nonce,'sig'),/todavía no está confirmada/);
  state.fail=false;
  const result=await auth.pollarAuthenticate(challenge.nonce,'sig');
  assert.equal(result.account.wallet,wallet.toBase58());
}));

test('a memo for another nonce is rejected and the nonce survives',()=>fixture(async(_points,auth,_tick,state)=>{
  const challenge=auth.pollarChallenge();
  state.memo='PLOT:000000000000000000000000';
  await assert.rejects(()=>auth.pollarAuthenticate(challenge.nonce,'sig'),/no corresponde/);
  state.memo=challenge.memo;
  const result=await auth.pollarAuthenticate(challenge.nonce,'sig');
  assert.equal(result.account.wallet,wallet.toBase58());
}));

test('an expired pollar nonce is rejected',()=>fixture(async(_points,auth,tick)=>{
  const challenge=auth.pollarChallenge();
  tick(6*60_000);
  await assert.rejects(()=>auth.pollarAuthenticate(challenge.nonce,'sig'),/venció/);
}));

test('pollar state survives an export and import',()=>fixture(async(_points,auth)=>{
  const challenge=auth.pollarChallenge();
  const restored=new Auth(_points,undefined,async()=>({wallet:wallet.toBase58(),memo:challenge.memo}));
  restored.importState(auth.exportState());
  const result=await restored.pollarAuthenticate(challenge.nonce,'sig');
  assert.equal(result.account.wallet,wallet.toBase58());
}));

test('pollar challenge is unavailable without a verifier',async()=>{
  const dir=await mkdtemp(`${tmpdir()}/pollar-auth-`);
  try{
    const points=new Points(dir);await points.load();
    const auth=new Auth(points);
    assert.throws(()=>auth.pollarChallenge(),/no está habilitado/);
  }finally{await rm(dir,{recursive:true,force:true});}
});
