import type {Asset} from './provider.js';

export const plotAsset: Asset = {id:'plot',symbol:'PLOT',decimals:0};

export function decimalAmount(units: bigint|string, decimals: number) {
 const value = BigInt(units);
 const magnitude = (value < 0n ? -value : value).toString().padStart(decimals + 1, '0');
 const integer = decimals ? magnitude.slice(0, -decimals) : magnitude;
 const fraction = decimals ? magnitude.slice(-decimals).replace(/0+$/, '') : '';
 return `${value < 0n ? '-' : ''}${integer}${fraction ? '.' + fraction : ''}`;
}

export function formatAssetAmount(units: bigint|string, asset: Asset) {
 const [integer, fraction] = decimalAmount(units, asset.decimals).split('.');
 const formatted = integer === '-0' ? '-0' : BigInt(integer).toLocaleString('en-US');
 return `${formatted}${fraction ? '.' + fraction : ''}`;
}

export function parseAssetAmount(input: string, decimals: number) {
 const match = /^(\d+)(?:[.,](\d*))?$/.exec(input);
 if (!match || input.length > 50 || (match[2]?.length ?? 0) > decimals || (!decimals && match[2] !== undefined)) return null;
 return BigInt(match[1] + (match[2] ?? '').padEnd(decimals, '0'));
}
