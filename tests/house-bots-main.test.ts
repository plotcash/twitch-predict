import {test} from 'node:test';
import assert from 'node:assert/strict';
import {chmod,mkdtemp,readFile,readdir,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import bs58 from 'bs58';
import {Keypair} from '@solana/web3.js';
import {HOUSE_BOTS_ENV,loadConfig,main} from '../src/house-bots/main.js';
import type {LogLine} from '../src/house-bots/run.js';
import {fakeBotRpc,fakePlotApi} from './fixtures/house-bots.js';

/** Two solana-keygen files with mode 600 in a fresh temporary directory. */
async function keypairs(){
  const dir=await mkdtemp(join(tmpdir(),'house-bots-')),a=Keypair.generate(),b=Keypair.generate();
  const file=async(name:string,content:string,mode=0o600)=>{const path=join(dir,name);await writeFile(path,content);await chmod(path,mode);return path;};
  const env={HOUSE_BOTS_API_URL:'http://127.0.0.1:4010',HOUSE_BOTS_RPC_URL:'http://127.0.0.1:8899',
    HOUSE_BOTS_KEYPAIR_A_FILE:await file('a.json',JSON.stringify(Array.from(a.secretKey))),HOUSE_BOTS_KEYPAIR_B_FILE:await file('b.json',JSON.stringify(Array.from(b.secretKey)))};
  const secrets=[a,b].flatMap(k=>[JSON.stringify(Array.from(k.secretKey)),bs58.encode(k.secretKey),Buffer.from(k.secretKey).toString('base64'),bs58.encode(k.secretKey.subarray(0,32))]);
  return {dir,a,b,env,file,secrets,cleanup:()=>rm(dir,{recursive:true,force:true})};
}
const stopAfterStart=(lines:LogLine[])=>{
  const controller=new AbortController();
  return {signal:controller.signal,log:(line:LogLine)=>{lines.push(line);if(line.event==='house_bots_started')setTimeout(()=>controller.abort(),50);}};
};

test('loads two distinct chmod 600 keypairs and logs only public data',async()=>{
  const k=await keypairs();
  try{
    const loaded=await loadConfig(k.env);
    assert.ok(loaded.ok,JSON.stringify(loaded));
    assert.equal(loaded.config.api,'http://127.0.0.1:4010');
    assert.equal(loaded.config.authOrigin,'http://127.0.0.1:4010','the login message names the API origin by default');
    assert.equal(loaded.config.rpc,'http://127.0.0.1:8899');
    assert.equal(loaded.config.keypairs.a.publicKey.toBase58(),k.a.publicKey.toBase58());
    assert.equal(loaded.config.keypairs.b.publicKey.toBase58(),k.b.publicKey.toBase58());
    assert.deepEqual(loaded.config.settings,{amount:null,pollMs:15_000,closeMarginMs:20_000,minSolLamports:10_000_000});
    const custom=await loadConfig({...k.env,HOUSE_BOTS_API_URL:'https://plot.cash',HOUSE_BOTS_AMOUNT:'250000',HOUSE_BOTS_POLL_SECONDS:'5',HOUSE_BOTS_CLOSE_MARGIN_SECONDS:'10',HOUSE_BOTS_MIN_SOL_LAMPORTS:'0'});
    assert.ok(custom.ok);
    assert.equal(custom.config.api,'https://plot.cash');
    assert.equal(custom.config.authOrigin,'https://plot.cash');
    const local=await loadConfig({...k.env,HOUSE_BOTS_AUTH_ORIGIN:'https://plot.example'});
    assert.ok(local.ok);
    assert.equal(local.config.authOrigin,'https://plot.example');
    assert.equal(local.config.api,'http://127.0.0.1:4010');
    assert.deepEqual(custom.config.settings,{amount:250_000n,pollMs:15_000,closeMarginMs:16_000,minSolLamports:0});
    const slow=await loadConfig({...k.env,HOUSE_BOTS_POLL_SECONDS:'60',HOUSE_BOTS_CLOSE_MARGIN_SECONDS:'45',HOUSE_BOTS_AMOUNT:''});
    assert.ok(slow.ok);
    assert.deepEqual(slow.config.settings,{amount:null,pollMs:60_000,closeMarginMs:45_000,minSolLamports:10_000_000});

    const lines:LogLine[]=[],api=fakePlotApi(),stop=stopAfterStart(lines);
    assert.equal(await main(k.env,undefined,stop.signal,{fetch:api.fetch,rpc:fakeBotRpc().rpc,log:stop.log}),0);
    assert.deepEqual(lines,[
      {event:'house_bots_started',wallets:{a:k.a.publicKey.toBase58(),b:k.b.publicKey.toBase58()},api:'http://127.0.0.1:4010',amount:'minBet',pollSeconds:15,closeMarginSeconds:20,minSolLamports:10_000_000},
      {event:'house_bots_stopped',code:0},
    ]);
    const text=JSON.stringify(lines);
    for(const secret of k.secrets)assert.ok(!text.includes(secret));
    assert.deepEqual(HOUSE_BOTS_ENV,['HOUSE_BOTS_API_URL','HOUSE_BOTS_RPC_URL','HOUSE_BOTS_KEYPAIR_A_FILE','HOUSE_BOTS_KEYPAIR_B_FILE','HOUSE_BOTS_AMOUNT','HOUSE_BOTS_POLL_SECONDS','HOUSE_BOTS_CLOSE_MARGIN_SECONDS','HOUSE_BOTS_MIN_SOL_LAMPORTS','HOUSE_BOTS_AUTH_ORIGIN']);
  }finally{await k.cleanup();}
});

test('rejects bad configuration naming the variable and never the content',async()=>{
  const k=await keypairs();
  try{
    const SENTINEL='SENTINEL-7f3a-do-not-log';
    const broken=await k.file('broken.json',`[12,34,"${SENTINEL}"`);
    const short=await k.file('short.json',JSON.stringify([1,2,3]));
    const open=await k.file('open.json',await readFile(k.env.HOUSE_BOTS_KEYPAIR_A_FILE,'utf8'),0o644);
    const cases:[Record<string,string|undefined>,string,string][]=[
      [{HOUSE_BOTS_API_URL:undefined},'HOUSE_BOTS_API_URL','missing'],
      [{HOUSE_BOTS_API_URL:''},'HOUSE_BOTS_API_URL','missing'],
      [{HOUSE_BOTS_RPC_URL:undefined},'HOUSE_BOTS_RPC_URL','missing'],
      [{HOUSE_BOTS_KEYPAIR_A_FILE:undefined},'HOUSE_BOTS_KEYPAIR_A_FILE','missing'],
      [{HOUSE_BOTS_KEYPAIR_B_FILE:join(k.dir,'nope.json')},'HOUSE_BOTS_KEYPAIR_B_FILE','not found'],
      [{HOUSE_BOTS_KEYPAIR_A_FILE:broken},'HOUSE_BOTS_KEYPAIR_A_FILE','not a solana-keygen keypair'],
      [{HOUSE_BOTS_KEYPAIR_A_FILE:short},'HOUSE_BOTS_KEYPAIR_A_FILE','not a solana-keygen keypair'],
      [{HOUSE_BOTS_KEYPAIR_A_FILE:open},'HOUSE_BOTS_KEYPAIR_A_FILE','must be chmod 600'],
      [{HOUSE_BOTS_KEYPAIR_B_FILE:k.env.HOUSE_BOTS_KEYPAIR_A_FILE},'HOUSE_BOTS_KEYPAIR_B_FILE','same wallet as HOUSE_BOTS_KEYPAIR_A_FILE'],
      [{HOUSE_BOTS_API_URL:'http://plot.cash'},'HOUSE_BOTS_API_URL','not https'],
      [{HOUSE_BOTS_API_URL:'ftp://127.0.0.1'},'HOUSE_BOTS_API_URL','not https'],
      [{HOUSE_BOTS_API_URL:'https://plot.cash/api'},'HOUSE_BOTS_API_URL','must not have a path'],
      [{HOUSE_BOTS_API_URL:'plot.cash'},'HOUSE_BOTS_API_URL','not a URL'],
      [{HOUSE_BOTS_RPC_URL:'devnet'},'HOUSE_BOTS_RPC_URL','not a URL'],
      [{HOUSE_BOTS_AUTH_ORIGIN:'plot.example'},'HOUSE_BOTS_AUTH_ORIGIN','not a URL'],
      [{HOUSE_BOTS_AUTH_ORIGIN:'http://plot.example'},'HOUSE_BOTS_AUTH_ORIGIN','not https'],
      [{HOUSE_BOTS_AUTH_ORIGIN:'https://plot.example/login'},'HOUSE_BOTS_AUTH_ORIGIN','must not have a path'],
      [{HOUSE_BOTS_AMOUNT:'0.5'},'HOUSE_BOTS_AMOUNT','not an integer'],
      [{HOUSE_BOTS_AMOUNT:'0'},'HOUSE_BOTS_AMOUNT','must be positive'],
      [{HOUSE_BOTS_POLL_SECONDS:'fast'},'HOUSE_BOTS_POLL_SECONDS','not an integer'],
      [{HOUSE_BOTS_CLOSE_MARGIN_SECONDS:'1e3'},'HOUSE_BOTS_CLOSE_MARGIN_SECONDS','not an integer'],
      [{HOUSE_BOTS_MIN_SOL_LAMPORTS:'-1'},'HOUSE_BOTS_MIN_SOL_LAMPORTS','not an integer'],
    ];
    for(const [patch,variable,reason] of cases){
      const env={...k.env,...patch},lines:LogLine[]=[];
      for(const [name,value] of Object.entries(patch))if(value===undefined)delete (env as Record<string,unknown>)[name];
      let fetched=0;
      const fetch=(async()=>{fetched++;throw new Error('no network');}) as typeof globalThis.fetch;
      assert.equal(await main(env,undefined,new AbortController().signal,{fetch,log:line=>lines.push(line)}),78,variable);
      assert.deepEqual(lines,[{event:'house_bots_config_error',variable,reason}],`${variable}: ${JSON.stringify(lines)}`);
      assert.equal(fetched,0);
      const text=JSON.stringify(lines);
      for(const secret of [SENTINEL,...k.secrets])assert.ok(!text.includes(secret));
    }
  }finally{await k.cleanup();}
});

test('exits 78 when refused and 0 when stopped by a signal',async()=>{
  const k=await keypairs();
  try{
    const refused:LogLine[]=[];
    const mainnet=fakePlotApi({network:'mainnet-beta'});
    assert.equal(await main(k.env,undefined,new AbortController().signal,{fetch:mainnet.fetch,rpc:fakeBotRpc().rpc,log:line=>refused.push(line)}),78);
    assert.deepEqual(refused.map(line=>line.event),['house_bots_started','house_bots_refused','house_bots_stopped']);
    assert.deepEqual(refused.at(-1),{event:'house_bots_stopped',code:78});
    assert.equal(mainnet.count('challenge'),0);

    const genesis=fakeBotRpc({genesis:'5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d'}),wrong:LogLine[]=[];
    assert.equal(await main(k.env,undefined,new AbortController().signal,{fetch:fakePlotApi().fetch,rpc:genesis.rpc,log:line=>wrong.push(line)}),78);
    assert.deepEqual(wrong[1],{event:'house_bots_refused',reason:'genesis'});

    const stopped:LogLine[]=[],stop=stopAfterStart(stopped);
    assert.equal(await main(k.env,undefined,stop.signal,{fetch:fakePlotApi().fetch,rpc:fakeBotRpc().rpc,log:stop.log}),0);
    assert.deepEqual(stopped.at(-1),{event:'house_bots_stopped',code:0});

    // An unexpected exception ends with 1 and a short message.
    const crashed:LogLine[]=[];
    const log=(line:LogLine)=>{crashed.push(line);if(line.event==='house_bots_started')throw new Error('x'.repeat(500));};
    assert.equal(await main(k.env,undefined,new AbortController().signal,{fetch:fakePlotApi().fetch,rpc:fakeBotRpc().rpc,log}),1);
    assert.equal(crashed.at(-1)!.event,'house_bots_crashed');
    assert.equal((crashed.at(-1)!.message as string).length,200);
  }finally{await k.cleanup();}
});

test('the process never writes files',async()=>{
  const dir=new URL('../src/house-bots/',import.meta.url);
  const files=(await readdir(dir)).filter(name=>name.endsWith('.ts'));
  assert.ok(files.includes('main.ts')&&files.includes('client.ts'));
  for(const name of files){
    const source=await readFile(new URL(name,dir),'utf8');
    for(const banned of [/\bwriteFile/,/\bappendFile/,/\bcreateWriteStream/,/\bmkdir/,/\brm\(/])assert.doesNotMatch(source,banned,`${name} must not write files`);
  }
});
