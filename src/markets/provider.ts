import type {OnrampOrder} from '../cloud/plot/onramp.js';
import type {AccountProfile} from '../identity.js';
import type {PlotAccount} from '../plot/plot-account-client.js';
import type {ReconciledPlotMarketChain} from '../cloud/plot/twitch.js';
export type MarketActor=Pick<AccountProfile,'id'|'wallet'|'twitch'|'isStreamer'>;
export type Asset={id:string;symbol:string;decimals:number};
export type ProviderConfig={id:string;network:string;asset:Asset;execution:'solana'|'server'|'handoff';program?:string;mint?:string;handoffOrigins?:string[]};
export type PurchaseOffer={id:string;amount:string;methods:{id:string;label:string;price:string}[]};
export type PurchaseCatalog={offers:PurchaseOffer[]};
export type ProviderAction='purchase.start'|'purchase.get'|'order.create'|'order.prepare'|'order.confirm'|'order.reconcile'|'order.recover'|'order.pending'|'order.mock-confirm'|'payment.broadcast'|'payment.expired-absent'|'intent.prepare'|'intent.warm'|'intent.submit'|'intent.get'|'intent.reconcile'|'intent.recover'|'intent.broadcast'|'action.prepare'|'action.submit'|'action.get';
export type MarketReference={broadcaster:string;prediction:string};
export type ProviderInput={market?:MarketReference;id?:string;key?:string;managed?:boolean;currency?:'SOL'|'USDC';body:Record<string,unknown>};
export type Execution={id:string;status:'prepared'|'pending'|'confirmed'|'failed';mode:'server'|'handoff';url?:string};
export type MarketView={chainStatus:string;options:{id:string;optionIndex:number;stake:string}[];streamerBps:number;treasuryBps:number;streamerFee:string|null;treasuryFee:string|null;
 /** An external venue (Byte) and its bet limits, in base units of the market asset. */
 venue?:{by:string;account:string;minBet:string;maxBet:string;maxPool:string}};
export interface MarketProvider {
 config:ProviderConfig;
 packages():PurchaseCatalog & Record<string,unknown>;
 account(wallet:string,markets:{broadcaster:string;prediction:string}[]):Promise<PlotAccount>;
 marketView(broadcaster:string,prediction:string):Promise<MarketView>;
 marketIdentity(broadcaster:string,prediction:string):string;
 lifecycle:ReconciledPlotMarketChain;
 invoke(action:ProviderAction,actor:MarketActor,input:ProviderInput):Promise<unknown>;
 managedWalletConfig():unknown;
 paymentBalance(wallet:string):Promise<string>;
 blockhash():Promise<unknown>;
 /** Validate ownership, market, expiry and the full USDC debit from the stored intent. */
 fundingTarget?(actor:MarketActor,market:MarketReference,intentId:string):Promise<{mint:string;requiredUnits:bigint}>;
 topUpUsdc?(wallet:string,receiptEmail:string,requiredUnits:bigint):Promise<OnrampOrder>;
 onramp(wallet:string,input:{package:string;receiptEmail:string}):Promise<unknown>;
 close():Promise<void>;
}
export class ProviderError extends Error {constructor(message:string,readonly status=400,readonly code='provider_error'){super(message);}}
