import {PublicKey,type Connection} from '@solana/web3.js';
import {crossmintBaseUrl,type CrossmintConfig} from '../../crossmint-session.js';
import {PLOT_PACKAGES,type NewPlotPackageId} from '../../plot/packages.js';
import {USDC_DEVNET} from './usdc-payment.js';

export type OnrampOrder={orderId:string;clientSecret:string;amountUsd:string;/** USDC the top-up delivers. */amountUsdc:string};

/** Package price in USD, from the USDC base units the purchase itself charges. */
export function packageUsd(pack:NewPlotPackageId){return (Number(PLOT_PACKAGES[pack].usdc)/1_000_000).toFixed(2);}
/** Crossmint's minimum card deposit, in USDC base units ($1.00). */
export const MIN_TOPUP_UNITS=1_000_000n;
const decimal=(units:bigint)=>{const whole=units/1_000_000n,fraction=(units%1_000_000n).toString().padStart(6,'0').replace(/0+$/,'');return fraction?`${whole}.${fraction}`:`${whole}`;};
/** What the wallet is missing for the package, raised to Crossmint's minimum; null when it can already pay. */
export function topUpUnits(pack:NewPlotPackageId,balanceUnits:bigint){
  return missingUsdcUnits(BigInt(PLOT_PACKAGES[pack].usdc),balanceUnits);
}

function missingUsdcUnits(requiredUnits:bigint,balanceUnits:bigint){
  if(requiredUnits<=0n||balanceUnits<0n)throw new Error('Invalid USDC amount.');
  const missing=requiredUnits-balanceUnits;
  return missing<=0n?null:missing<MIN_TOPUP_UNITS?MIN_TOPUP_UNITS:missing;
}
/** Finalized-enough (confirmed) devnet USDC held by the wallet's token accounts, in base units. */
export async function usdcBalanceUnits(connection:Pick<Connection,'getParsedTokenAccountsByOwner'>,wallet:string){
  const {value}=await connection.getParsedTokenAccountsByOwner(new PublicKey(wallet),{mint:new PublicKey(USDC_DEVNET)},'confirmed');
  return value.reduce((sum,account)=>{const raw=(account.account.data as {parsed?:{info?:{tokenAmount?:{amount?:string}}}}).parsed?.info?.tokenAmount?.amount;return sum+(raw&&/^[0-9]+$/.test(raw)?BigInt(raw):0n);},0n);
}

export class EnoughUsdcError extends Error{constructor(){super('You already have enough USDC.');this.name='EnoughUsdcError';}}

type WalletFunding = {wallet:string;receiptEmail:string;balanceUnits:bigint};

export async function createOnrampOrder(
  config:CrossmintConfig,
  input:WalletFunding & {package:NewPlotPackageId},
  request:typeof fetch=fetch,
):Promise<OnrampOrder>{
  if(!Object.hasOwn(PLOT_PACKAGES,input.package))throw new Error('Paquete desconocido.');
  return createUsdcTopUpOrder(config,{...input,requiredUnits:BigInt(PLOT_PACKAGES[input.package].usdc)},request);
}

/**
 * Creates a Crossmint card order for the USDC missing from a server-validated operation.
 * The wallet comes from the authenticated Plot account, never from the request body. Funding is
 * completed independently from the operation that requested it.
 * `exact-out` charges card fees on top of the USDC amount.
 * Crossmint requires a receipt email for card orders.
 */
export async function createUsdcTopUpOrder(
  config:CrossmintConfig,
  input:WalletFunding & {requiredUnits:bigint},
  request:typeof fetch=fetch,
):Promise<OnrampOrder>{
  new PublicKey(input.wallet);
  const units=missingUsdcUnits(input.requiredUnits,input.balanceUnits);
  if(units===null)throw new EnoughUsdcError();
  if(typeof input.receiptEmail!=='string'||!/^[^\s@]{1,64}@[^\s@]{1,190}\.[^\s@]{2,}$/.test(input.receiptEmail))throw new Error('Invalid email for the receipt.');
  const response=await request(`${crossmintBaseUrl(config.environment)}/api/2022-06-09/orders`,{
    method:'POST',
    headers:{'Content-Type':'application/json','X-API-KEY':config.serverApiKey},
    body:JSON.stringify({
      recipient:{walletAddress:input.wallet},
      lineItems:[{tokenLocator:`solana:${USDC_DEVNET}`,executionParameters:{mode:'exact-out',amount:decimal(units)}}],
      payment:{method:'card',currency:'usd',receiptEmail:input.receiptEmail},
    }),
    signal:AbortSignal.timeout(15_000),
  });
  const body=await response.json().catch(()=>null) as {order?:{orderId?:unknown;quote?:{totalPrice?:{amount?:unknown;currency?:unknown}}};clientSecret?:unknown;message?:unknown}|null;
  if(!response.ok)throw new Error(typeof body?.message==='string'?`Crossmint rejected the order: ${body.message}`:'Could not create the top-up order.');
  const orderId=body?.order?.orderId,clientSecret=body?.clientSecret;
  if(typeof orderId!=='string'||!orderId||typeof clientSecret!=='string'||!clientSecret)throw new Error('Crossmint returned an invalid order.');
  const total=body?.order?.quote?.totalPrice;
  const amountUsd=total?.currency==='usd'&&typeof total.amount==='string'&&/^[0-9]+(\.[0-9]+)?$/.test(total.amount)?Number(total.amount).toFixed(2):(Number(units)/1_000_000).toFixed(2);
  return {orderId,clientSecret,amountUsd,amountUsdc:decimal(units)};
}
