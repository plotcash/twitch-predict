import type {ProviderConfig,Execution} from './provider.js';
import type {PlotAuthenticatedTransport} from '../plot/plot-account-client.js';
import type {PlotStorage} from '../plot/storage.js';
import type {IntentState,PlotRequest,ShownBet} from '../plot/plot-intent-client.js';
/** External execution uses persisted request keys and provider reconciliation; it never signs chain bytes. */
export class ServiceIntentClient {
 constructor(private transport:PlotAuthenticatedTransport,private store:PlotStorage,private scope:string,private config:ProviderConfig){}
 private get key(){return `market.action.v1.${this.config.id}.${this.scope}`;}
 async state():Promise<IntentState|null>{const raw=await this.store.getItem(this.key);return raw?JSON.parse(raw):null;}
 private save(state:IntentState){return this.store.setItem(this.key,JSON.stringify(state));}
 /** `shown` is ignored: the provider executes the bet and reports it once it is final. */
 async start(key:string,request:PlotRequest,_shown?:ShownBet){const previous=await this.state();if(previous&&!['confirmed','failed','expired_absent'].includes(previous.stage))throw new Error('An operation is pending');await this.save({key,request,stage:'preparing'});return this.resumePreparation();}
 private async apply(raw:unknown,state:IntentState){
  const result=raw as Execution;if(!result||typeof result.id!=='string'||!['prepared','pending','confirmed','failed'].includes(result.status)||!['server','handoff'].includes(result.mode))throw new Error('Invalid provider execution');
  state.id=result.id;state.stage=result.status==='pending'?'submitted':result.status;await this.save(state);
  if(result.mode==='handoff'&&result.url){const url=new URL(result.url);if(url.protocol!=='https:'||!this.config.handoffOrigins?.includes(url.origin))throw new Error('Untrusted authorization destination');window.location.assign(url.href);}
  return state;
 }
 async resumePreparation(){const state=await this.state();if(!state)throw new Error('Missing operation');return this.apply(await this.transport.request('/api/plot/v1/actions',{method:'POST',headers:{'Idempotency-Key':state.key},body:JSON.stringify(state.request)}),state);}
 async signAndSubmit(){const state=await this.state();if(!state?.id)throw new Error('Missing operation');if(['confirmed','failed'].includes(state.stage))return state;return this.apply(await this.transport.request(`/api/plot/v1/actions/${encodeURIComponent(state.id)}/submit`,{method:'POST'}),state);}
 async reconcile(){const state=await this.state();if(!state?.id)return this.resumePreparation();return this.apply(await this.transport.request(`/api/plot/v1/actions/${encodeURIComponent(state.id)}`,{method:'GET'}),state);}
}
export async function providerConfig(base:string,fetcher:typeof fetch):Promise<ProviderConfig>{
 const response=await fetcher(`${base}/api/plot/v1/config`);if(!response.ok)throw new Error('Provider configuration unavailable');
 const value=await response.json() as ProviderConfig;
 if(!value||!['solana','server','handoff'].includes(value.execution)||!value.asset?.symbol||!Number.isInteger(value.asset.decimals)||value.asset.decimals<0||value.asset.decimals>18)throw new Error('Invalid provider configuration');return value;
}
