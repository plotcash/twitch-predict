import type {Database} from '../cloud/database.js';
import {ProviderError,type MarketProvider} from './provider.js';

export class MarketProviders {
  private readonly byId:Map<string,MarketProvider>;

  constructor(readonly current:MarketProvider, others:readonly MarketProvider[]=[]){
    this.byId=new Map();
    for(const provider of [current,...others]){
      if(this.byId.has(provider.config.id))throw new Error('Duplicate market provider');
      this.byId.set(provider.config.id,provider);
    }
  }

  get plot(){return this.byId.get('solana-devnet');}

  get(id:string){
    const provider=this.byId.get(id);
    if(!provider)throw new ProviderError('Market provider unavailable',503);
    return provider;
  }

  async close(){
    await Promise.all([...this.byId.values()].map(provider=>provider.close()));
  }

  async forMarket(database:Database,broadcaster:string,prediction:string){
    const {rows}=await database.query<{provider_id:string;phase:string;closes_at:Date}>(
      'SELECT provider_id,phase,closes_at FROM plot_private.plot_twitch_markets WHERE namespace=$1 AND broadcaster=$2 AND prediction=$3',
      [database.namespace,broadcaster,prediction],
    );
    const row=rows[0];
    if(!row)throw new ProviderError('Market not found',404);
    return {provider:this.get(row.provider_id),phase:row.phase,closesAt:row.closes_at};
  }
}
