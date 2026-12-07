// Entry of the house bots process (#155): `npm run house-bots`. Reads the configuration and the two keypairs once,
// logs JSON lines to stdout and exits 0 on SIGTERM/SIGINT, 78 on bad configuration or outside devnet, 1 on a crash.
// It opens no port and writes no files.
import {readFile,stat} from 'node:fs/promises';
import {setTimeout as delay} from 'node:timers/promises';
import {pathToFileURL} from 'node:url';
import {z} from 'zod';
import {Connection,Keypair} from '@solana/web3.js';
import type {BotRpc} from './bet.js';
import {PlotSession} from './client.js';
import type {BotId} from './plan.js';
import {MIN_POLL_MS,runHouseBots,type HouseBotsSettings,type LogLine} from './run.js';

export const HOUSE_BOTS_ENV:readonly string[]=['HOUSE_BOTS_API_URL','HOUSE_BOTS_RPC_URL','HOUSE_BOTS_KEYPAIR_A_FILE','HOUSE_BOTS_KEYPAIR_B_FILE',
  'HOUSE_BOTS_AMOUNT','HOUSE_BOTS_POLL_SECONDS','HOUSE_BOTS_CLOSE_MARGIN_SECONDS','HOUSE_BOTS_MIN_SOL_LAMPORTS','HOUSE_BOTS_AUTH_ORIGIN'];
export type HouseBotsConfig={api:string;authOrigin:string;rpc:string;keypairs:Record<BotId,Keypair>;settings:HouseBotsSettings};
type Io={stat:typeof stat;readFile:typeof readFile};
type Loaded={ok:true;config:HouseBotsConfig}|{ok:false;variable:string;reason:string};

const MIN_CLOSE_MARGIN_SECONDS=16;
const SecretKey=z.array(z.number().int().min(0).max(255)).length(64);
const LOCAL_HOSTS=new Set(['localhost','127.0.0.1']);

class ConfigError extends Error{constructor(readonly variable:string,readonly reason:string){super(`${variable}: ${reason}`);}}

const value=(env:NodeJS.ProcessEnv,name:string)=>{const raw=env[name]?.trim();return raw?raw:undefined;};
const required=(env:NodeJS.ProcessEnv,name:string)=>value(env,name)??fail(name,'missing');
const fail=(variable:string,reason:string):never=>{throw new ConfigError(variable,reason);};
const url=(name:string,raw:string)=>{try{return new URL(raw);}catch{return fail(name,'not a URL');}};
/** An origin: https, or http on localhost or 127.0.0.1, without path. */
function origin(name:string,raw:string):string{
  const parsed=url(name,raw);
  if(parsed.protocol!=='https:'&&!(parsed.protocol==='http:'&&LOCAL_HOSTS.has(parsed.hostname)))fail(name,'not https');
  if(parsed.pathname!=='/'||parsed.search||parsed.hash||parsed.username||parsed.password)fail(name,'must not have a path');
  return parsed.origin;
}
function integer(env:NodeJS.ProcessEnv,name:string,fallback:number):number{
  const raw=value(env,name);
  if(raw===undefined)return fallback;
  if(!/^[0-9]+$/.test(raw)||!Number.isSafeInteger(Number(raw)))fail(name,'not an integer');
  return Number(raw);
}

/** A solana-keygen JSON file, readable by its owner only. Never reports its content nor the parse error. */
async function keypair(io:Io,name:string,path:string):Promise<Keypair>{
  let mode:number,isFile:boolean;
  try{const info=await io.stat(path);mode=Number(info.mode);isFile=info.isFile();}catch{return fail(name,'not found');}
  if(!isFile)return fail(name,'not a solana-keygen keypair');
  if(mode&0o077)return fail(name,'must be chmod 600');
  try{
    const bytes=SecretKey.parse(JSON.parse(String(await io.readFile(path,'utf8'))));
    return Keypair.fromSecretKey(Uint8Array.from(bytes));
  }catch{return fail(name,'not a solana-keygen keypair');}
}

export async function loadConfig(env:NodeJS.ProcessEnv,io:Io={stat,readFile}):Promise<Loaded>{
  try{
    const api=origin('HOUSE_BOTS_API_URL',required(env,'HOUSE_BOTS_API_URL'));
    // The URI of the login message: the server's AUTH_ORIGIN, which in production is the API origin.
    const authOriginRaw=value(env,'HOUSE_BOTS_AUTH_ORIGIN');
    const authOrigin=authOriginRaw===undefined?api:origin('HOUSE_BOTS_AUTH_ORIGIN',authOriginRaw);
    const rpc=required(env,'HOUSE_BOTS_RPC_URL'),rpcUrl=url('HOUSE_BOTS_RPC_URL',rpc);
    if(rpcUrl.protocol!=='https:'&&rpcUrl.protocol!=='http:')fail('HOUSE_BOTS_RPC_URL','not a URL');
    const amountRaw=value(env,'HOUSE_BOTS_AMOUNT');
    if(amountRaw!==undefined&&!/^[0-9]+$/.test(amountRaw))fail('HOUSE_BOTS_AMOUNT','not an integer');
    const amount=amountRaw===undefined?null:BigInt(amountRaw);
    if(amount===0n)fail('HOUSE_BOTS_AMOUNT','must be positive');
    const pollSeconds=Math.max(MIN_POLL_MS/1000,integer(env,'HOUSE_BOTS_POLL_SECONDS',15));
    const closeMarginSeconds=Math.max(MIN_CLOSE_MARGIN_SECONDS,integer(env,'HOUSE_BOTS_CLOSE_MARGIN_SECONDS',20));
    const minSolLamports=integer(env,'HOUSE_BOTS_MIN_SOL_LAMPORTS',10_000_000);
    const a=await keypair(io,'HOUSE_BOTS_KEYPAIR_A_FILE',required(env,'HOUSE_BOTS_KEYPAIR_A_FILE'));
    const b=await keypair(io,'HOUSE_BOTS_KEYPAIR_B_FILE',required(env,'HOUSE_BOTS_KEYPAIR_B_FILE'));
    if(a.publicKey.equals(b.publicKey))fail('HOUSE_BOTS_KEYPAIR_B_FILE','same wallet as HOUSE_BOTS_KEYPAIR_A_FILE');
    return {ok:true,config:{api,authOrigin,rpc,keypairs:{a,b},settings:{amount,pollMs:pollSeconds*1000,closeMarginMs:closeMarginSeconds*1000,minSolLamports}}};
  }catch(error){
    if(error instanceof ConfigError)return {ok:false,variable:error.variable,reason:error.reason};
    throw error;
  }
}

const stdoutLog=(line:LogLine)=>{process.stdout.write(JSON.stringify({ts:new Date().toISOString(),...line})+'\n');};

export async function main(env:NodeJS.ProcessEnv=process.env,io?:Io,signal:AbortSignal=new AbortController().signal,
  overrides:{fetch?:typeof fetch;rpc?:BotRpc;log?:(line:LogLine)=>void}={}):Promise<number>{
  const log=overrides.log??stdoutLog;
  try{
    const loaded=await loadConfig(env,io);
    if(!loaded.ok){log({event:'house_bots_config_error',variable:loaded.variable,reason:loaded.reason});return 78;}
    const {api,authOrigin,rpc,keypairs,settings}=loaded.config;
    const sessions={a:new PlotSession({api,authOrigin,keypair:keypairs.a,fetch:overrides.fetch}),b:new PlotSession({api,authOrigin,keypair:keypairs.b,fetch:overrides.fetch})};
    log({event:'house_bots_started',wallets:{a:sessions.a.wallet,b:sessions.b.wallet},api,amount:settings.amount?.toString()??'minBet',
      pollSeconds:settings.pollMs/1000,closeMarginSeconds:settings.closeMarginMs/1000,minSolLamports:settings.minSolLamports});
    const code=await runHouseBots({sessions,rpc:overrides.rpc??new Connection(rpc,'confirmed'),settings,now:Date.now,log,
      sleep:(ms,abort)=>delay(ms,undefined,{signal:abort})},signal);
    log({event:'house_bots_stopped',code});
    return code;
  }catch(error){
    log({event:'house_bots_crashed',message:(error instanceof Error?error.message:String(error)).slice(0,200)});
    return 1;
  }
}

if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
  const controller=new AbortController();
  for(const name of ['SIGTERM','SIGINT'] as const)process.once(name,()=>controller.abort());
  process.exitCode=await main(process.env,undefined,controller.signal);
}
