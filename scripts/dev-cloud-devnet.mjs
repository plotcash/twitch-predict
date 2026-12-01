// Local cloud stack against Solana devnet, for manual testing of purchases and bets.
// - Starts (or reuses) a throwaway PostgreSQL in PLOT_DEV_PG_DIR with an app and a sponsor database.
// - Reads the devnet authorities from PLOT_DEVNET_KEY_DIR (default ~/.config/solana/plot-devnet)
//   into the child's environment only; key material is never printed or written elsewhere.
// - Serves the built web app and the Plot API on http://localhost:$PORT (default 3972).
// Usage: npm run build && node scripts/dev-cloud-devnet.mjs   (Ctrl-C stops the server; PostgreSQL keeps running)
import {execFileSync,spawn} from 'node:child_process';
import {existsSync,mkdirSync,readFileSync} from 'node:fs';
import {homedir,userInfo} from 'node:os';
import {join,resolve} from 'node:path';
import {Keypair} from '@solana/web3.js';

if(existsSync('.env'))process.loadEnvFile('.env');
const port=process.env.PORT??'3972',origin=`http://localhost:${port}`;
const keys=process.env.PLOT_DEVNET_KEY_DIR??join(homedir(),'.config/solana/plot-devnet');
const pgDir=resolve(process.env.PLOT_DEV_PG_DIR??'.plot-dev-pg'),socket=join(pgDir,'socket'),pgPort='55433';
const read=name=>readFileSync(join(keys,name),'utf8').trim();
const secret=role=>read(`${role}.json`);
const pubkey=role=>Keypair.fromSecretKey(Uint8Array.from(JSON.parse(secret(role)))).publicKey.toBase58();

// PostgreSQL: local socket only, trust auth, never listens on TCP.
const pg=(cmd,args,opts={})=>execFileSync(cmd,args,{stdio:'pipe',...opts});
if(!existsSync(join(pgDir,'data','PG_VERSION'))){mkdirSync(socket,{recursive:true});pg('initdb',['-D',join(pgDir,'data'),'--auth=trust','--no-locale','-E','UTF8']);}
mkdirSync(socket,{recursive:true});
let running=true;try{pg('pg_ctl',['-D',join(pgDir,'data'),'status']);}catch{running=false;}
if(!running)pg('pg_ctl',['-D',join(pgDir,'data'),'-l',join(pgDir,'log'),'-o',`-k ${socket} -p ${pgPort} -c listen_addresses=''`,'-w','start']);
const url=db=>`postgresql://${userInfo().username}@localhost/${db}?host=${encodeURIComponent(socket)}&port=${pgPort}`;
for(const db of ['plot_dev','plot_dev_sponsor'])try{pg('createdb',['-h',socket,'-p',pgPort,db]);}catch{/* already exists */}

const treasury=pubkey('treasury');
const env={
  ...process.env,PORT:port,MARKET_MODE:'offchain',
  AUTH_ORIGIN:origin,PLOT_E2E_LOCAL_ORIGIN:'true',PLOT_SERVE_WEB:'true',PLOT_NAMESPACE:'plot-dev-local',
  DATABASE_URL:url('plot_dev'),PLOT_SPONSOR_DATABASE_URL:url('plot_dev_sponsor'),
  PLOT_ONCHAIN_ENABLED:'true',PLOT_TEST_NETWORK:'devnet',PLOT_TEST_RPC_URL:read('rpc-url'),SOLANA_RPC_URL:read('rpc-url'),
  PLOT_PROGRAM_ID:'6sj6Mq8obPN8yBbsU2fd68aNoVpjjXF8UPhsT3QQxr3C',PLOT_MINT:'BTvdvF5UUeL7Et8VDH9WfaWfrAcAVSoKkD6rfZNPpVQE',
  PLOT_TEST_PROGRAM_BINARY_SHA256:'02b95ccf19756464cc727a81e57bf45a2531d850361fd0054c92d3eacb15fce5',
  PLOT_PAYMENT_KEYPAIR:secret('payment'),PLOT_RESOLVER_KEYPAIR:secret('resolver'),PLOT_SPONSOR_KEYPAIR:secret('sponsor'),
  PLOT_SPONSOR_MAX_FEE:'100000',PLOT_SPONSOR_MAX_RENT:'100000000',PLOT_SPONSOR_MAX_PER_USER:'200000000',PLOT_SPONSOR_MAX_GLOBAL:'500000000',
  PLOT_SPONSOR_MAX_NEW_ACCOUNTS:'1',PLOT_SPONSOR_MAX_ACCOUNTS_PER_USER:'4',PLOT_SPONSOR_MAX_ACCOUNTS_GLOBAL:'50',PLOT_SPONSOR_MAX_REQUESTS_PER_HOUR:'60',
  PLOT_SOL_RECIPIENT:treasury,PLOT_SOL_PRICE_600_LAMPORTS:'6000000',PLOT_SOL_PRICE_400_LAMPORTS:'4000000',
  PLOT_USDC_RECIPIENT:treasury,
};
console.log(`Plot cloud (devnet) on ${origin}/app · treasury ${treasury} · PostgreSQL ${pgDir}`);
const child=spawn(process.execPath,['--import','tsx','src/cloud/server.ts'],{stdio:'inherit',env});
for(const signal of ['SIGINT','SIGTERM'])process.on(signal,()=>child.kill('SIGTERM'));
child.on('exit',code=>process.exit(code??0));
