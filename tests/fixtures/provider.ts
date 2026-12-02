import type {MarketProvider} from '../../src/markets/provider.js';
// An external service: deliberately no Solana imports, addresses or transactions.
export function fixtureProvider(overrides:Partial<MarketProvider>={}):MarketProvider{
 return {
  config:{id:'fixture-service',network:'test',asset:{id:'credits',symbol:'TEST',decimals:0},execution:'server'},
  packages:()=>({offers:[],packages:[],solEnabled:false,usdcEnabled:false}),
  account:async wallet=>({wallet,balance:'600',positions:[],readStatus:'finalized'}),
  marketView:async()=>{throw new Error('No settled market');},marketIdentity:(b,p)=>`${b}/${p}`,
  lifecycle:{read:async()=>({phase:'open' as const}),lock:async()=>{},resolve:async()=>{},cancel:async()=>{}},
  invoke:async()=>({id:'fixture-operation',mode:'server',status:'confirmed'}),
  managedWalletConfig:()=>({provider:'fixture',network:'test'}),paymentBalance:async()=> '0',
  blockhash:async()=>({blockhash:'unused',lastValidBlockHeight:0}),onramp:async()=>({}),close:async()=>{},...overrides,
 };
}
