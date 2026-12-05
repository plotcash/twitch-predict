import type {Database} from '../cloud/database.js';
import type {Analytics} from '../cloud/analytics.js';
import type {createPlotRuntimeFromEnv} from '../cloud/plot/runtime.js';
import {DEVNET_GENESIS} from './byte/program.js';
import type {MarketProvider} from './provider.js';
import {MarketProviders} from './registry.js';

type PlotRuntime=Awaited<ReturnType<typeof createPlotRuntimeFromEnv>>;
const KNOWN=['solana-devnet','byte-usdc-devnet'];

/**
 * PLOT is always registered, so its markets keep resolving and paying whatever the default is. Byte joins when its key is set
 * and the RPC is devnet; `PLOT_MARKET_PROVIDER` only picks which one new markets use. `deps.runtime` skips the RPC in tests.
 */
export async function createMarketProviders(database:Database,env:NodeJS.ProcessEnv,analytics?:Analytics,deps:{runtime?:PlotRuntime}={}):Promise<MarketProviders>{
 const wanted=env.PLOT_MARKET_PROVIDER??'solana-devnet';
 if(!KNOWN.includes(wanted))throw new Error(`Unknown PLOT_MARKET_PROVIDER: ${wanted}`);
 const key=env.PLOT_BYTE_API_KEY||env.BYTE_API_KEY;
 if(wanted==='byte-usdc-devnet'&&!key)throw new Error('byte-usdc-devnet requires PLOT_BYTE_API_KEY');
 const runtime=deps.runtime??await (await import('../cloud/plot/runtime.js')).createPlotRuntimeFromEnv(database,env);
 const {solanaProviderFromRuntime}=await import('./solana-provider.js');
 const plot=solanaProviderFromRuntime(database,env,runtime,analytics);
 let byte:MarketProvider|null=null;
 if(key){
  if(runtime.genesis!==DEVNET_GENESIS){
   if(wanted==='byte-usdc-devnet')throw new Error('byte-usdc-devnet requires Solana devnet');
   console.error('Byte provider disabled: not devnet');
  }else{
   const {createByteUsdcProvider}=await import('./byte-provider.js');
   byte=createByteUsdcProvider({database,key,runtime,env,analytics});
  }
 }
 return wanted==='byte-usdc-devnet'?new MarketProviders(byte!,[plot]):new MarketProviders(plot,byte?[byte]:[]);
}
