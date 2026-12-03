export interface PlotPredictionInput {
 marketId:string;
 optionId:string;
 amount:string;
}

export interface PlotClaimInput {
 marketId:string;
}

const MAX_U64=18446744073709551615n;

export function isDecimalU64(value:unknown,allowZero=true):value is string {
 if(typeof value!=='string'||value.length>20)return false;
 if(!(allowZero?/^(0|[1-9]\d*)$/.test(value):/^[1-9]\d*$/.test(value)))return false;
 return BigInt(value)<=MAX_U64;
}

export function formatPlot(amount:string):string {
 if(!isDecimalU64(amount,true))return amount;
 return new Intl.NumberFormat('en-US').format(BigInt(amount));
}

export function formatSol(lamports:string):string {
 const value=BigInt(lamports);
 return `${value/1000000000n}.${(value%1000000000n).toString().padStart(9,'0')} SOL`;
}

export function validatePredictionArgs(value:unknown):PlotPredictionInput {
 if(!value||typeof value!=='object'||Array.isArray(value))throw new Error('Invalid prediction request.');
 const record=value as Record<string,unknown>;
 if(typeof record.marketId!=='string'||!record.marketId||record.marketId.length>260||typeof record.optionId!=='string'||!record.optionId||record.optionId.length>128||!isDecimalU64(record.amount,false))throw new Error('Invalid prediction data.');
 return {marketId:record.marketId,optionId:record.optionId,amount:record.amount};
}

export function validateClaimArgs(value:unknown):PlotClaimInput {
 if(!value||typeof value!=='object'||Array.isArray(value))throw new Error('Invalid claim request.');
 const record=value as Record<string,unknown>;
 if(typeof record.marketId!=='string'||!record.marketId||record.marketId.length>260)throw new Error('Invalid claim market.');
 return {marketId:record.marketId};
}
