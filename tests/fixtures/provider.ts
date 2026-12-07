import type {MarketProvider} from '../../src/markets/provider.js';
// An external service: deliberately no Solana imports, addresses or transactions.
export function fixtureProvider(overrides:Partial<MarketProvider>={}):MarketProvider{
 const p:MarketProvider={
  config:{id:'fixture-service',network:'test',asset:{id:'credits',symbol:'TEST',decimals:0},execution:'server'},
  packages:()=>({offers:[],packages:[],solEnabled:false,usdcEnabled:false}),
  account:async wallet=>({wallet,balance:'600',positions:[],readStatus:'finalized'}),
  marketView:async()=>{throw new Error('No settled market');},marketIdentity:(b,p)=>`${b}/${p}`,
  lifecycle:{read:async()=>({phase:'open' as const}),lock:async()=>{},resolve:async()=>{},cancel:async()=>{}},
  invoke:async()=>({id:'fixture-operation',mode:'server',status:'confirmed'}),
  managedWalletConfig:()=>({provider:'fixture',network:'test'}),paymentBalance:async()=> '0',
  blockhash:async()=>({blockhash:'unused',lastValidBlockHeight:0}),onramp:async()=>({}),close:async()=>{},...overrides,
  // Without an override, the batch follows the final marketView: the default one throws, so the market stays without chain data.
  marketViews:overrides.marketViews??(refs=>Promise.all(refs.map(r=>p.marketView(r.broadcaster,r.prediction).then(view=>({status:'view' as const,view}),()=>({status:'unavailable' as const}))))),
 };
 return p;
}
