import type {PlotAccount} from '../../mobile/src/lib/plot-account-client.js';
import type {PlotReadMarket} from '../../mobile/src/lib/plot-read-client.js';
import type {IntentState} from '../../mobile/src/lib/plot-intent-client.js';
import type {SolPurchase} from './sol-purchase.js';
import type {PollarActionClient} from './pollar-actions.js';

export type PlotPackageId='small'|'medium';
export type PlotPackageOffer={id:PlotPackageId;plot:string;lamports:string|null;usdc:string|null};
export type PlotUiWalletOption={id:string;name:string};

/** JSON-serializable state snapshot shared across browser React and Expo DOM. */
export interface PlotUiState {
 configured:boolean;
 signingConfigured:boolean;
 wallets:PlotUiWalletOption[];
 selectedWalletId:string;
 wallet:string|null;
 readOnly:boolean;
 account:PlotAccount|null;
 markets:PlotReadMarket[];
 packages:PlotPackageOffer[];
 usdcEnabled:boolean;
 purchase:SolPurchase|null;
 intent:IntentState|null;
 loadingMarkets:boolean;
 busy:boolean;
 error:string;
 message:string;
}

export interface PlotPredictionInput {
 marketId:string;
 optionId:string;
 amount:string;
}

export interface PlotClaimInput {
 marketId:string;
}

export interface PlotUiActions {
 selectWallet(walletId:string):Promise<void>;
 login(walletId?:string):Promise<void>;
 loginWithSession(session:{wallet:string;token:string;client:PollarActionClient}):Promise<void>;
 disconnect():Promise<void>;
 refresh():Promise<void>;
 startPurchase(pack:PlotPackageId,currency?:'SOL'|'USDC'):Promise<void>;
 abandonPurchase():Promise<void>;
 resumePurchase():Promise<void>;
 quotePurchase():Promise<void>;
 payPurchase():Promise<void>;
 retryPurchaseBroadcast():Promise<void>;
 expirePurchaseAbsent():Promise<void>;
 reconcilePurchase():Promise<void>;
 preparePrediction(input:PlotPredictionInput):Promise<void>;
 prepareClaim(input:PlotClaimInput):Promise<void>;
 resumeIntent():Promise<void>;
 signAndSubmitIntent():Promise<void>;
 reconcileIntent():Promise<void>;
}

const MAX_U64=18446744073709551615n;

export function isDecimalU64(value:unknown,allowZero=true):value is string {
 if(typeof value!=='string'||value.length>20)return false;
 if(!(allowZero?/^(0|[1-9]\d*)$/.test(value):/^[1-9]\d*$/.test(value)))return false;
 return BigInt(value)<=MAX_U64;
}

export function formatPlot(amount:string):string {
 if(!isDecimalU64(amount,true))return amount;
 return new Intl.NumberFormat('es-AR').format(BigInt(amount));
}

export function formatSol(lamports:string):string {
 const value=BigInt(lamports);
 return `${value/1000000000n}.${(value%1000000000n).toString().padStart(9,'0')} SOL`;
}

export function shortWallet(wallet:string):string {
 return wallet.length>14?`${wallet.slice(0,6)}…${wallet.slice(-6)}`:wallet;
}

export function validateWalletId(value:unknown):string {
 if(typeof value!=='string'||!value||value.length>64||!/^[a-zA-Z0-9:_-]+$/.test(value))throw new Error('Identificador de wallet inválido.');
 return value;
}

export function validatePackageId(value:unknown):PlotPackageId {
 if(value!=='small'&&value!=='medium')throw new Error('Paquete PLOT inválido.');
 return value;
}

export function validatePredictionArgs(value:unknown):PlotPredictionInput {
 if(!value||typeof value!=='object'||Array.isArray(value))throw new Error('Solicitud de predicción inválida.');
 const record=value as Record<string,unknown>;
 if(typeof record.marketId!=='string'||!record.marketId||record.marketId.length>260||typeof record.optionId!=='string'||!record.optionId||record.optionId.length>128||!isDecimalU64(record.amount,false))throw new Error('Datos de predicción inválidos.');
 return {marketId:record.marketId,optionId:record.optionId,amount:record.amount};
}

export function validateClaimArgs(value:unknown):PlotClaimInput {
 if(!value||typeof value!=='object'||Array.isArray(value))throw new Error('Solicitud de cobro inválida.');
 const record=value as Record<string,unknown>;
 if(typeof record.marketId!=='string'||!record.marketId||record.marketId.length>260)throw new Error('Mercado de cobro inválido.');
 return {marketId:record.marketId};
}
