import {existsSync,realpathSync} from 'node:fs';
import {resolve,sep} from 'node:path';
import {BYTE_MIN_BET} from '../../src/markets/byte/program.js';
import {USDC,units} from './markets.js';

// The Byte flow's options (tests/live/README.md), checked when the spec loads, even with --list.
export type ByteLiveConfig={amount:string;counterAmount:string;bounty:string|null;window:string;
  counter:{keypairFile:string;rpcUrl:string}|null};

// Both the written path and, when it exists, the real one: a symlink must not hide a file inside the repository.
const paths=(path:string)=>existsSync(path)?[resolve(path),realpathSync(path)]:[resolve(path)];
const insideRepo=(file:string,repoRoot:string)=>paths(file).some(f=>paths(repoRoot).some(root=>f.startsWith(root+sep)));

const usdcAmount=(env:Record<string,string|undefined>,name:string,fallback:string)=>{
  const value=env[name]||fallback;
  if(!/^\d+(\.\d{1,6})?$/.test(value)||units(value,USDC.decimals)<BYTE_MIN_BET)throw new Error(`${name} must be a USDC amount of at least 0.1 with up to 6 decimals`);
  return value;
};

/** Validates the variables (CA-1, CA-2) or throws naming the variable and its rule. Never reads the keypair. */
export function byteLiveConfig(env:Record<string,string|undefined>,repoRoot:string):ByteLiveConfig{
  const amount=usdcAmount(env,'PLOT_LIVE_BYTE_AMOUNT','1'),counterAmount=usdcAmount(env,'PLOT_LIVE_BYTE_COUNTER_AMOUNT','1');
  const bounty=env.PLOT_LIVE_BYTE_BOUNTY?usdcAmount(env,'PLOT_LIVE_BYTE_BOUNTY',''):null;
  const window=env.PLOT_LIVE_BYTE_WINDOW||'300';
  if(!/^\d+$/.test(window)||Number(window)<60||Number(window)>1800)throw new Error('PLOT_LIVE_BYTE_WINDOW must be a whole number of seconds between 60 and 1800');
  const keypairFile=env.PLOT_LIVE_BYTE_COUNTER_KEYPAIR;
  // A secret key inside the repository could end up committed.
  if(keypairFile&&insideRepo(keypairFile,repoRoot))throw new Error('PLOT_LIVE_BYTE_COUNTER_KEYPAIR must point outside the repository');
  return {amount,counterAmount,bounty,window,counter:keypairFile?{keypairFile,rpcUrl:env.PLOT_LIVE_RPC_URL||'https://api.devnet.solana.com'}:null};
}

/** null with a counter keypair; otherwise why the resolution test is skipped (CA-3). */
export function counterSkip(c:ByteLiveConfig):string|null{
  return c.counter?null:'Byte resolution skipped: set PLOT_LIVE_BYTE_COUNTER_KEYPAIR to a funded devnet keypair (outside the repo) to bet on No';
}
