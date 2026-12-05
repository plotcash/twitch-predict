import type {Database} from '../cloud/database.js';
import {publicMatch} from '../cloud/lol-resolution.js';
import {twitchMarketHash} from '../cloud/plot/identity.js';
import type {MarketProvider} from './provider.js';
import type {MarketProviders} from './registry.js';
export async function readMarkets(database:Database,providers:MarketProviders,filter?:string){
 const {rows}=await database.query(`SELECT market.*,game.name AS game_name,COALESCE(market.broadcaster_login,label.login) AS channel_login,CASE WHEN market.source='lol' THEN lol.evidence END AS lol_evidence FROM plot_private.plot_twitch_markets market
 LEFT JOIN plot_private.games game ON game.id=market.game_id
 LEFT JOIN plot_private.lol_market_resolution lol USING(namespace,broadcaster,prediction)
 LEFT JOIN LATERAL(SELECT identity.login FROM plot_private.account_identities identity JOIN plot_private.identity_roles role ON role.namespace=identity.namespace AND role.account_id=identity.account_id AND role.is_streamer WHERE identity.namespace=market.namespace AND identity.provider='twitch' AND identity.subject=market.broadcaster LIMIT 1) label ON true
 WHERE market.namespace=$1 AND ($2::text IS NULL OR(market.broadcaster=$2 AND market.prediction LIKE 'plot-%')) ORDER BY market.created_at DESC NULLS LAST,market.closes_at DESC,market.broadcaster,market.prediction LIMIT 100`,[database.namespace,filter??null]);
 return Promise.all(rows.map(async row=>{
  let provider:MarketProvider|null=null,chain:Awaited<ReturnType<MarketProvider['marketView']>>|null=null;
  // A retired or unavailable provider must not break the feed: its markets are listed without chain data.
  try{provider=providers.get(row.provider_id);const candidate=await provider.marketView(row.broadcaster,row.prediction);const ids=candidate.options.map(option=>option.id);if(ids.length===row.outcomes.length&&new Set(ids).size===ids.length&&row.outcomes.every((id:string)=>ids.includes(id)))chain=candidate;}catch{chain=null;}
  return {id:`${row.broadcaster}:${row.prediction}`,broadcasterId:row.broadcaster,broadcasterLogin:row.channel_login??null,broadcasterName:row.broadcaster_name??null,predictionId:row.prediction,operatorManaged:row.operator_managed,providerId:row.provider_id,asset:provider?.config.asset??null,marketIdentity:provider?provider.marketIdentity(row.broadcaster,row.prediction):twitchMarketHash(row.broadcaster,row.prediction),title:row.title,gameId:row.game_id,gameName:row.game_name,options:(row.outcomes as string[]).map(id=>{const option=chain?.options.find(option=>option.id===id);return {id,label:row.outcome_labels?.[id]??null,stake:option?.stake??null,optionIndex:option?.optionIndex??null};}),twitchStatus:row.phase,winnerId:row.winner,match:row.lol_evidence?.match?publicMatch(row.lol_evidence):null,chainStatus:chain?.chainStatus??null,streamerBps:chain?.streamerBps??null,treasuryBps:chain?.treasuryBps??null,streamerFee:chain?.streamerFee??null,treasuryFee:chain?.treasuryFee??null,venue:chain?.venue??null,incentives:chain?.incentives?{canAdd:!!provider?.incentives&&row.backed_outcome!==null,backedOutcomeId:row.backed_outcome??null,options:chain.incentives}:null,closesAt:row.closes_at.toISOString(),timeoutAt:row.timeout_at.toISOString()};
 }));
}
