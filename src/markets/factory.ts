import type {Database} from '../cloud/database.js';
import type {Analytics} from '../cloud/analytics.js';
import {MarketProviders} from './registry.js';
export async function createMarketProviders(database:Database,env:NodeJS.ProcessEnv,analytics?:Analytics):Promise<MarketProviders>{
 const provider=env.PLOT_MARKET_PROVIDER??'solana-devnet';
 if(provider!=='solana-devnet')throw new Error(`Unknown PLOT_MARKET_PROVIDER: ${provider}`);
 const {createSolanaProvider}=await import('./solana-provider.js');
 return new MarketProviders(await createSolanaProvider(database,env,analytics));
}
