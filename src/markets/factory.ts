import type {Database} from '../cloud/database.js';
import type {MarketProvider} from './provider.js';
export async function createMarketProvider(database:Database,env:NodeJS.ProcessEnv):Promise<MarketProvider>{
 const provider=env.PLOT_MARKET_PROVIDER??'solana-devnet';
 if(provider!=='solana-devnet')throw new Error(`Unknown PLOT_MARKET_PROVIDER: ${provider}`);
 const {createSolanaProvider}=await import('./solana-provider.js');
 return createSolanaProvider(database,env);
}
