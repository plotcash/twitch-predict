import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdirSync,mkdtempSync,rmSync,symlinkSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {Keypair,type TransactionInstruction} from '@solana/web3.js';
import {BYTE_PROGRAM,decodePlaceBetToken} from '../src/markets/byte/program.js';
import {byteLiveConfig,counterSkip} from './live/byte-config.js';
import {counterBetInstruction,loadKeypair} from './live/counter-bet.js';

const repo=join(tmpdir(),'plot-repo-for-tests');
const outside=join(tmpdir(),'plot-live-counter.json');
const decoded=(ix:TransactionInstruction)=>decodePlaceBetToken({programId:ix.programId.toBase58(),accounts:ix.keys.map(k=>({pubkey:k.pubkey.toBase58(),isSigner:k.isSigner,isWritable:k.isWritable})),data:Buffer.from(ix.data).toString('base64')});

test('invalid Byte live variables fail with the variable name and rule',()=>{
  const amountRule='must be a USDC amount of at least 0.1 with up to 6 decimals';
  for(const name of ['PLOT_LIVE_BYTE_AMOUNT','PLOT_LIVE_BYTE_COUNTER_AMOUNT','PLOT_LIVE_BYTE_BOUNTY'])
    for(const value of ['0.05','1.0000001','abc','-1','1,5',' 1'])
      assert.throws(()=>byteLiveConfig({[name]:value},repo),{message:`${name} ${amountRule}`},`${name}=${value}`);
  for(const value of ['30','59','1801','120.5','abc'])
    assert.throws(()=>byteLiveConfig({PLOT_LIVE_BYTE_WINDOW:value},repo),{message:'PLOT_LIVE_BYTE_WINDOW must be a whole number of seconds between 60 and 1800'},value);
  assert.equal(byteLiveConfig({PLOT_LIVE_BYTE_AMOUNT:'0.1',PLOT_LIVE_BYTE_WINDOW:'60'},repo).amount,'0.1');
  assert.equal(byteLiveConfig({PLOT_LIVE_BYTE_AMOUNT:'2.123456',PLOT_LIVE_BYTE_WINDOW:'1800'},repo).window,'1800');
});

test('Byte live defaults are 1 USDC, 1 USDC, min bounty and 300 s',()=>{
  assert.deepEqual(byteLiveConfig({},repo),{amount:'1',counterAmount:'1',bounty:null,window:'300',counter:null});
  assert.deepEqual(byteLiveConfig({PLOT_LIVE_BYTE_BOUNTY:'',PLOT_LIVE_BYTE_COUNTER_KEYPAIR:''},repo),{amount:'1',counterAmount:'1',bounty:null,window:'300',counter:null});
  assert.deepEqual(byteLiveConfig({PLOT_LIVE_BYTE_BOUNTY:'0.5',PLOT_LIVE_BYTE_COUNTER_KEYPAIR:outside},repo).counter,{keypairFile:outside,rpcUrl:'https://api.devnet.solana.com'});
  assert.equal(byteLiveConfig({PLOT_LIVE_BYTE_BOUNTY:'0.5'},repo).bounty,'0.5');
  assert.equal(byteLiveConfig({PLOT_LIVE_BYTE_COUNTER_KEYPAIR:outside,PLOT_LIVE_RPC_URL:'https://rpc.example/devnet'},repo).counter?.rpcUrl,'https://rpc.example/devnet');
});

test('a counter keypair inside the repository is rejected',()=>{
  const message='PLOT_LIVE_BYTE_COUNTER_KEYPAIR must point outside the repository';
  for(const file of [join(repo,'keys','counter.json'),join(repo,'counter.json'),`${repo}/sub/../counter.json`])
    assert.throws(()=>byteLiveConfig({PLOT_LIVE_BYTE_COUNTER_KEYPAIR:file},repo),{message},file);
  // A sibling folder whose name starts like the repository is outside it.
  assert.equal(byteLiveConfig({PLOT_LIVE_BYTE_COUNTER_KEYPAIR:`${repo}-keys/counter.json`},repo).counter?.keypairFile,`${repo}-keys/counter.json`);
});

test('a symlink cannot hide a counter keypair inside the repository',()=>{
  const dir=mkdtempSync(join(tmpdir(),'plot-live-link-'));
  try{
    const realRepo=join(dir,'repo'),inside=join(realRepo,'counter.json'),outsideFile=join(dir,'outside.json');
    mkdirSync(realRepo);writeFileSync(inside,'[]');writeFileSync(outsideFile,'[]');
    const message='PLOT_LIVE_BYTE_COUNTER_KEYPAIR must point outside the repository';
    // A link outside the repository to a file inside it.
    symlinkSync(inside,join(dir,'link.json'));
    assert.throws(()=>byteLiveConfig({PLOT_LIVE_BYTE_COUNTER_KEYPAIR:join(dir,'link.json')},realRepo),{message});
    // The repository reached through a link, with the keypair given by its real path.
    symlinkSync(realRepo,join(dir,'repo-link'));
    assert.throws(()=>byteLiveConfig({PLOT_LIVE_BYTE_COUNTER_KEYPAIR:inside},join(dir,'repo-link')),{message});
    // A link inside the repository pointing at a file outside is still a path inside it.
    symlinkSync(outsideFile,join(realRepo,'link.json'));
    assert.throws(()=>byteLiveConfig({PLOT_LIVE_BYTE_COUNTER_KEYPAIR:join(realRepo,'link.json')},realRepo),{message});
    assert.equal(byteLiveConfig({PLOT_LIVE_BYTE_COUNTER_KEYPAIR:outsideFile},realRepo).counter?.keypairFile,outsideFile);
  }finally{rmSync(dir,{recursive:true,force:true});}
});

test('without a counter keypair the resolution test is skipped with a clear message',()=>{
  assert.equal(counterSkip(byteLiveConfig({},repo)),'Byte resolution skipped: set PLOT_LIVE_BYTE_COUNTER_KEYPAIR to a funded devnet keypair (outside the repo) to bet on No');
  assert.equal(counterSkip(byteLiveConfig({PLOT_LIVE_BYTE_COUNTER_KEYPAIR:outside},repo)),null);
});

test('counterBetInstruction is a PlaceBetToken on No signed by the counter keypair',()=>{
  const market=Keypair.generate().publicKey.toBase58(),bettor=Keypair.generate().publicKey.toBase58();
  const ix=counterBetInstruction({market,bettor,option:1,amount:1_000_000n,nonce:42n});
  assert.equal(ix.programId.toBase58(),BYTE_PROGRAM);
  assert.deepEqual(decoded(ix),{market,bettor,option:1,amount:1_000_000n,nonce:42n,minWeight:0n});
  assert.deepEqual(ix.keys.filter(k=>k.isSigner).map(k=>k.pubkey.toBase58()),[bettor,bettor]);
});

test('loadKeypair errors never include the file contents',async()=>{
  const dir=mkdtempSync(join(tmpdir(),'plot-live-key-'));
  try{
    const marker='SECRET-MARKER-91f3';
    const message='PLOT_LIVE_BYTE_COUNTER_KEYPAIR is not a readable Solana keypair JSON file';
    for(const [name,body] of [['bad.json',`[1,2,"${marker}"`],['short.json',`[1,2,3] ${marker}`],['wrong.json',JSON.stringify([1,2,3,marker.length])]] as const){
      writeFileSync(join(dir,name),body);
      await assert.rejects(loadKeypair(join(dir,name)),(error:unknown)=>{
        assert.ok(error instanceof Error);
        assert.equal(error.message,message);
        assert.ok(!error.message.includes(marker)&&!String(error.stack).includes(marker)&&error.cause===undefined);
        return true;
      });
    }
    await assert.rejects(loadKeypair(join(dir,'missing.json')),{message});
    const keypair=Keypair.generate();
    writeFileSync(join(dir,'ok.json'),JSON.stringify(Array.from(keypair.secretKey)));
    assert.equal((await loadKeypair(join(dir,'ok.json'))).publicKey.toBase58(),keypair.publicKey.toBase58());
  }finally{rmSync(dir,{recursive:true,force:true});}
});
