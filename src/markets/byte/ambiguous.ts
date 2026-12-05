import type {Connection} from '@solana/web3.js';
import type {Database} from '../../cloud/database.js';
import {ProviderError} from '../provider.js';
import {assertUsdcMarket} from './lifecycle.js';
import type {BytePartnerClient} from './partner-client.js';
import {BYTE_PROVIDER_ID} from './program.js';

export type ByteAmbiguousDeps={database:Database;partner:Pick<BytePartnerClient,'market'>;connection:Pick<Connection,'getAccountInfo'>};
type Target={broadcaster:string;prediction:string};

const PM=/^pm_[A-Za-z0-9_-]{1,64}$/;
const notAmbiguous=()=>new ProviderError('This market has no ambiguous Byte creation',409,'not_ambiguous');

/**
 * The operator links a `pm_…` they verified on Byte to a market whose create response was lost. It is accepted only for
 * a USDC market with the same options, held by the Byte program, and not linked to another market.
 */
export async function associateByteMarket(d:ByteAmbiguousDeps,m:Target&{pm:string}):Promise<void>{
  const {database}=d,key=[database.namespace,m.broadcaster,m.prediction,BYTE_PROVIDER_ID];
  if(!PM.test(m.pm))throw new ProviderError('Invalid pm: expected pm_ followed by 1 to 64 letters, digits, _ or -',422,'invalid_pm');
  const {rows}=await database.query<{outcomes:string[];outcome_labels:Record<string,string>|null}>(`SELECT t.outcomes,t.outcome_labels FROM plot_private.plot_twitch_markets t
    JOIN plot_private.plot_chain_commands c ON c.namespace=t.namespace AND c.broadcaster=t.broadcaster AND c.prediction=t.prediction AND c.operation='create'
    WHERE t.namespace=$1 AND t.broadcaster=$2 AND t.prediction=$3 AND t.provider_id=$4 AND c.signature LIKE 'ambiguous:%'`,key);
  const market=rows[0];
  if(!market)throw notAmbiguous();
  const options=market.outcomes.map(id=>market.outcome_labels?.[id]??'');
  await assertUsdcMarket(d.connection,await d.partner.market(m.pm),options);
  try{
    await database.transaction(async()=>{
      const linked=await database.query('UPDATE plot_private.plot_twitch_markets SET provider_market_id=$5 WHERE namespace=$1 AND broadcaster=$2 AND prediction=$3 AND provider_id=$4 AND provider_market_id IS NULL',[...key,m.pm]);
      const marked=await database.query(`UPDATE plot_private.plot_chain_commands SET signature=$4 WHERE namespace=$1 AND broadcaster=$2 AND prediction=$3 AND operation='create' AND signature LIKE 'ambiguous:%'`,[...key.slice(0,3),m.pm]);
      if(!linked.rowCount||!marked.rowCount)throw notAmbiguous();
    });
  }catch(error){
    // The unique index on (namespace, provider_id, provider_market_id) keeps one pm per market.
    if(error&&typeof error==='object'&&'code' in error&&error.code==='23505')throw new ProviderError('pm already linked',409,'pm_already_linked');
    throw error;
  }
}

/** The operator confirms Byte has no market for this creation: the next cycle reserves and sends the create once more. */
export async function declareByteMarketAbsent(database:Database,m:Target):Promise<void>{
  const {rowCount}=await database.query(`DELETE FROM plot_private.plot_chain_commands c USING plot_private.plot_twitch_markets t
    WHERE c.namespace=$1 AND c.broadcaster=$2 AND c.prediction=$3 AND c.operation='create' AND c.signature LIKE 'ambiguous:%'
      AND t.namespace=c.namespace AND t.broadcaster=c.broadcaster AND t.prediction=c.prediction AND t.provider_id=$4 AND t.provider_market_id IS NULL`,
  [database.namespace,m.broadcaster,m.prediction,BYTE_PROVIDER_ID]);
  if(!rowCount)throw notAmbiguous();
}
