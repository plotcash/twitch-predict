import type {Database} from '../cloud/database.js';
import {EnoughUsdcError,type OnrampOrder} from '../cloud/plot/onramp.js';
import {USDC_DEVNET} from '../cloud/plot/usdc-payment.js';
import {ProviderError,type MarketActor,type MarketReference} from './provider.js';
import type {MarketProviders} from './registry.js';

export async function fundMarketIntent(
  database:Database,
  providers:MarketProviders,
  actor:MarketActor,
  market:MarketReference,
  intentId:string,
  receiptEmail:string,
){
  const {wallet}=actor;
  if(!wallet||actor.isStreamer)throw new ProviderError('Account cannot fund this bet',403);
  const {provider,phase,closesAt}=await providers.forMarket(database,market.broadcaster,market.prediction);
  if(phase!=='open'||closesAt.getTime()<=Date.now())throw new ProviderError('Market is closed',409);
  const funding=providers.plot;
  if(!provider.fundingTarget||!funding?.topUpUsdc||provider.config.network!=='devnet'){
    throw new ProviderError('USDC funding unavailable',422);
  }
  const target=await provider.fundingTarget(actor,market,intentId);
  if(target.mint!==USDC_DEVNET||provider.config.asset.id!==target.mint||provider.config.asset.decimals!==6||target.requiredUnits<=0n){
    throw new ProviderError('Unsupported funding asset',422);
  }

  const key=[database.namespace,provider.config.id,market.broadcaster,market.prediction,wallet,intentId];
  const scope='namespace=$1 AND provider_id=$2 AND broadcaster=$3 AND prediction=$4 AND wallet=$5 AND intent_id=$6';
  const reservation=await database.query(
    'INSERT INTO plot_private.market_funding_orders(namespace,provider_id,broadcaster,prediction,wallet,intent_id) VALUES($1,$2,$3,$4,$5,$6) ON CONFLICT DO NOTHING',
    key,
  );
  if(!reservation.rowCount){
    const {rows}=await database.query<{checkout:OnrampOrder|null}>(`SELECT checkout FROM plot_private.market_funding_orders WHERE ${scope}`,key);
    if(rows[0]?.checkout)return rows[0].checkout;
    throw new ProviderError('Checkout pending verification',409,'checkout_pending');
  }

  try{
    const checkout=await funding.topUpUsdc(wallet,receiptEmail,target.requiredUnits);
    await database.query(`UPDATE plot_private.market_funding_orders SET checkout=$7::jsonb WHERE ${scope}`,[...key,JSON.stringify(checkout)]);
    return checkout;
  }catch(error){
    if(!(error instanceof EnoughUsdcError))throw error;
    await database.query(`DELETE FROM plot_private.market_funding_orders WHERE ${scope}`,key);
    throw new ProviderError(error.message,409,'enough_usdc');
  }
}
