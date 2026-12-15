import type {OnrampOrder} from '../cloud/plot/onramp.js';
import type {AccountProfile} from '../identity.js';
import type {PlotAccount} from '../plot/plot-account-client.js';
import type {ReconciledPlotMarketChain} from '../cloud/plot/twitch.js';
import type {SolWalletReading} from '../cloud/plot/sol-balance-alert.js';
export type MarketActor=Pick<AccountProfile,'id'|'wallet'|'twitch'|'isStreamer'>;
export type Asset={id:string;symbol:string;decimals:number};
/** `current`: the provider new markets use, which sets the app's balance, purchase and labels. Absent: this one. */
export type ProviderConfig={id:string;network:string;asset:Asset;execution:'solana'|'server'|'handoff';program?:string;mint?:string;handoffOrigins?:string[];current?:{id:string;asset:Asset}};
export type PurchaseOffer={id:string;amount:string;methods:{id:string;label:string;price:string}[]};
export type PurchaseCatalog={offers:PurchaseOffer[]};
export type ProviderAction='purchase.start'|'purchase.get'|'order.create'|'order.prepare'|'order.confirm'|'order.reconcile'|'order.recover'|'order.pending'|'order.mock-confirm'|'payment.broadcast'|'payment.expired-absent'|'intent.prepare'|'intent.warm'|'intent.submit'|'intent.get'|'intent.reconcile'|'intent.recover'|'intent.broadcast'|'action.prepare'|'action.submit'|'action.get';
export type MarketReference={broadcaster:string;prediction:string};
export type ProviderInput={market?:MarketReference;id?:string;key?:string;managed?:boolean;currency?:'SOL'|'USDC';body:Record<string,unknown>};
export type Execution={id:string;status:'prepared'|'pending'|'confirmed'|'failed';mode:'server'|'handoff';url?:string};
/** Amounts in base units of the market asset (USDC: 6 decimals) as decimal strings. backers null = unknown, never shown. */
export type MarketIncentive={outcomeId:string;amount:string;backers:number|null;goal?:string};
export type IncentiveQuote={outcomeId:string;open:boolean;minUnits:string;maxUnits:string;deadline:string /* ISO */};
export type IncentiveAction='incentive.prepare'|'incentive.get'|'incentive.submit'|'incentive.reconcile'|'incentive.broadcast';
export type IncentiveRegistration='prepared'|'pending'|'registered'|'rejected';
/** Bounties a venue takes from viewers: the window it allows, the intents to add one, and their registration with the venue. */
export interface IncentiveCapability {
 quote(actor:MarketActor,market:MarketReference,outcomeId:string):Promise<IncentiveQuote>;
 invoke(action:IncentiveAction,actor:MarketActor,input:ProviderInput):Promise<unknown>;
 registerPending(canRun:()=>Promise<boolean>):Promise<void>;
 /** Whether the venue takes bounties for a market of this wallet. Absent: every backed market does. */
 accepts?(market:{wallet:string;operatorManaged:boolean}):boolean;
}
export type MarketView={chainStatus:string;options:{id:string;optionIndex:number;stake:string}[];streamerBps:number;treasuryBps:number;streamerFee:string|null;treasuryFee:string|null;
 /** An external venue (Byte) and its bet limits, in base units of the market asset. */
 venue?:{by:string;account:string;minBet:string;maxBet:string;maxPool:string};
 /** Bounty per option as the venue reports it. Absent: unknown, so nothing is shown. */
 incentives?:MarketIncentive[]};
/** The result of reading one market from its source. Only 'unavailable' keeps the previous view. */
export type MarketViewRead=
 |{status:'view';view:MarketView} // answered and valid
 |{status:'absent'} // answered: the market does not exist (not created)
 |{status:'invalid'} // answered something that does not validate
 |{status:'unavailable'}; // did not answer: timeout, transport, 5xx, ambiguous
export interface MarketProvider {
 config:ProviderConfig;
 packages():PurchaseCatalog & Record<string,unknown>;
 /** The wallet's balance and positions. Without `only`, the provider finds the wallet's own markets; with it, it reads exactly those. */
 account(wallet:string,only?:MarketReference[]):Promise<PlotAccount>;
 /** Confirms submitted bets nobody reconciled and has the venue index confirmed bets it still misses. The worker calls it every 5 s under a lease. Absent: nothing to reconcile. */
 reconcileSubmitted?(canRun:()=>Promise<boolean>):Promise<void>;
 marketView(broadcaster:string,prediction:string):Promise<MarketView>;
 /** One batched read, same order as `markets`. Never rejects because of one market. A provider that reads market by
  * market answers within `timeoutMs`: what it could not read by then is 'unavailable'. `commitment` (finalized by default)
  * is the chain commitment the caller wants; a provider that does not read the chain directly may ignore it. */
 marketViews(markets:MarketReference[],o?:{timeoutMs?:number;commitment?:'confirmed'|'finalized'}):Promise<MarketViewRead[]>;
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
 /** A card purchase of exactly `units` of devnet USDC to the wallet, whatever it already holds. */
 buyUsdc?(wallet:string,receiptEmail:string,units:bigint):Promise<OnrampOrder>;
 /** Absent: the provider takes no bounties (PLOT, or Byte without PLOT_BYTE_INCENTIVES). */
 incentives?:IncentiveCapability;
 /** Native SOL balances of the provider's authorities, for the worker's low-balance alert. Absent: nothing to watch. */
 solWalletBalances?():Promise<SolWalletReading[]>;
 close():Promise<void>;
}
export class ProviderError extends Error {constructor(message:string,readonly status=400,readonly code='provider_error'){super(message);}}
