import type {Database} from '../../cloud/database.js';
import type {ByteCreateFailure} from './lifecycle.js';
import {BYTE_PROVIDER_ID} from './program.js';

/**
 * `retrying`: Byte refused the last create and the worker sends it again every 2 min until the close. `ambiguous`: the response
 * was lost and the operator links or declares it with byte-ambiguous.ts. `mismatch`: Byte created a market that does not match.
 * `canceled`: it closed without a link and ended canceled.
 */
export type UnlinkedByteMarket={channel:string;title:string|null;closesAt:string;state:'retrying'|'ambiguous'|'mismatch'|'canceled';
  failure:{reason:ByteCreateFailure;status?:number}|null};

/** A market gets this long for its first create before it counts as unlinked without a recorded failure. */
const FIRST_CREATE_GRACE="interval '2 minutes'";

/** Byte markets of the last 24 h with no `pm_`, newest first. Never Byte's text nor the key: only the closed failure reason. */
export async function unlinkedByteMarkets(database:Database,limit=50):Promise<UnlinkedByteMarket[]>{
  const {rows}=await database.query<{channel:string;title:string|null;closes_at:Date;settled:boolean;signature:string|null;failure:UnlinkedByteMarket['failure']}>(
    `SELECT COALESCE(market.broadcaster_login,market.broadcaster) AS channel,market.title,market.closes_at,market.chain_settled_at IS NOT NULL AS settled,command.signature,command.failure
    FROM plot_private.plot_twitch_markets market
    LEFT JOIN plot_private.plot_chain_commands command ON command.namespace=market.namespace AND command.broadcaster=market.broadcaster
      AND command.prediction=market.prediction AND command.operation='create'
    WHERE market.namespace=$1 AND market.provider_id=$2 AND market.provider_market_id IS NULL AND market.created_at>=now()-interval '24 hours'
      AND (command.failure IS NOT NULL OR command.signature IS NOT NULL OR market.created_at<now()-${FIRST_CREATE_GRACE})
    ORDER BY market.created_at DESC LIMIT $3`,[database.namespace,BYTE_PROVIDER_ID,limit]);
  return rows.map(row=>({channel:row.channel,title:row.title,closesAt:row.closes_at.toISOString(),failure:row.failure,
    state:row.settled?'canceled':row.signature?.startsWith('ambiguous:')?'ambiguous':row.signature?.startsWith('rejected:')?'mismatch':'retrying'}));
}
