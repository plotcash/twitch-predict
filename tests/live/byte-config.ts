import {BYTE_MIN_BET} from '../../src/markets/byte/program.js';
import {USDC,units} from './markets.js';

// The Byte flow's options (tests/live/README.md), checked when the spec loads, even with --list.
// The counterparty is a second Plot account: its browser comes from PLOT_COUNTER_CDP or the `counter` profile,
// which the suite creates and signs in itself when the live accounts file names its email.
export type ByteLiveConfig={amount:string;counterAmount:string;bounty:string|null;window:string;
  counter:{cdp:string}|{profile:true}|null};

const usdcAmount=(env:Record<string,string|undefined>,name:string,fallback:string)=>{
  const value=env[name]||fallback;
  if(!/^\d+(\.\d{1,6})?$/.test(value)||units(value,USDC.decimals)<BYTE_MIN_BET)throw new Error(`${name} must be a USDC amount of at least 0.1 with up to 6 decimals`);
  return value;
};

/** Validates the variables or throws naming the variable and its rule. `counterProfile`: the `counter` profile exists or can sign in on its own. */
export function byteLiveConfig(env:Record<string,string|undefined>,o:{counterProfile:boolean}):ByteLiveConfig{
  const amount=usdcAmount(env,'PLOT_LIVE_BYTE_AMOUNT','1'),counterAmount=usdcAmount(env,'PLOT_LIVE_BYTE_COUNTER_AMOUNT','1');
  const bounty=env.PLOT_LIVE_BYTE_BOUNTY?usdcAmount(env,'PLOT_LIVE_BYTE_BOUNTY',''):null;
  const window=env.PLOT_LIVE_BYTE_WINDOW||'300';
  if(!/^\d+$/.test(window)||Number(window)<60||Number(window)>1800)throw new Error('PLOT_LIVE_BYTE_WINDOW must be a whole number of seconds between 60 and 1800');
  const counter=env.PLOT_COUNTER_CDP?{cdp:env.PLOT_COUNTER_CDP}:o.counterProfile?{profile:true as const}:null;
  return {amount,counterAmount,bounty,window,counter};
}

/** null with a counterparty browser; otherwise why the resolution test is skipped. */
export function counterSkip(c:ByteLiveConfig):string|null{
  return c.counter?null:'Byte resolution skipped: no counterparty to bet on No (set emails.counter in the live accounts file, or PLOT_COUNTER_CDP)';
}

/** USDC units each bettor needs before a test: the viewer's bet plus its bounty (at most the bet: Byte caps a side's bounties at volume ÷ options), the counterparty's bet. */
export function usdcNeeds(c:ByteLiveConfig):{viewer:bigint;counter:bigint}{
  const amount=units(c.amount,USDC.decimals);
  return {viewer:amount+(c.bounty?units(c.bounty,USDC.decimals):amount),counter:units(c.counterAmount,USDC.decimals)};
}
