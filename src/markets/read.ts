import type {Database} from '../cloud/database.js';
import {publicMatch} from '../cloud/lol-resolution.js';
import {publicTrading} from '../cloud/trading-resolution.js';
import {twitchMarketHash} from '../cloud/plot/identity.js';
import type {MarketProvider,MarketView} from './provider.js';
import type {MarketProviders} from './registry.js';
/** feed: every live market with a stored view (hiding past-timeout non-terminal ones) and the ones settled within 2 h. broadcaster: a channel's PLOT markets. ids: these markets, whatever their age. */
export type MarketScope={kind:'feed'}|{kind:'broadcaster';id:string}|{kind:'ids';ids:{broadcaster:string;prediction:string}[]};
const terminal="(market.phase IN ('resolved','canceled') OR views.view->>'chainStatus' IN ('resolved','canceled'))";
/** One query: chain data comes from the view the market-view worker stored, never from the network. */
export async function readMarkets(database:Database,providers:MarketProviders,scope:MarketScope={kind:'feed'}){
 // A market past its timeout is not shown as open while it waits for the worker to cancel and settle it. The console keeps
 // showing unlinked expired markets as not created; ids keeps returning them so a wallet's positions and results still load.
 const [filter,values]=scope.kind==='feed'?[`AND views.view IS NOT NULL AND ((market.chain_settled_at IS NULL AND market.timeout_at>now()) OR (market.chain_settled_at IS NOT NULL AND market.closes_at>now()-interval '2 hours' AND ${terminal}))`,[]]:
  scope.kind==='broadcaster'?[`AND market.broadcaster=$2 AND market.prediction LIKE 'plot-%' AND (market.timeout_at>now() OR views.view IS NULL OR ${terminal})`,[scope.id]]:
  ['AND (market.broadcaster,market.prediction) IN (SELECT * FROM unnest($2::text[],$3::text[]))',[scope.ids.map(id=>id.broadcaster),scope.ids.map(id=>id.prediction)]];
 // The 100 kept put markets still open for bets first, then the other live ones (an unexpired live market never drops out of the feed); the list keeps the usual order.
 const {rows}=await database.query(`SELECT * FROM (SELECT market.*,game.name AS game_name,COALESCE(market.broadcaster_login,label.login) AS channel_login,CASE WHEN market.source='lol' THEN lol.evidence END AS lol_evidence,views.view AS chain_view,
 CASE WHEN trading.prediction IS NOT NULL THEN jsonb_build_object('asset',trading.asset,'template',trading.template,'rule',trading.rule,'windowStart',trading.window_start,'windowEnd',trading.window_end,'thresholdPct',trading.threshold,'source',trading.data_source,'evidence',CASE WHEN market.source='trading' THEN trading.evidence END) END AS trading_market
 FROM plot_private.plot_twitch_markets market
 LEFT JOIN plot_private.games game ON game.id=market.game_id
 LEFT JOIN plot_private.lol_market_resolution lol USING(namespace,broadcaster,prediction)
 LEFT JOIN plot_private.trading_market_resolution trading ON trading.namespace=market.namespace AND trading.broadcaster=market.broadcaster AND trading.prediction=market.prediction
 LEFT JOIN plot_private.plot_market_views views ON views.namespace=market.namespace AND views.broadcaster=market.broadcaster AND views.prediction=market.prediction
 LEFT JOIN LATERAL(SELECT identity.login FROM plot_private.account_identities identity JOIN plot_private.identity_roles role ON role.namespace=identity.namespace AND role.account_id=identity.account_id AND role.is_streamer WHERE identity.namespace=market.namespace AND identity.provider='twitch' AND identity.subject=market.broadcaster LIMIT 1) label ON true
 WHERE market.namespace=$1 ${filter} ORDER BY (market.chain_settled_at IS NULL AND market.closes_at>now()) DESC,market.chain_settled_at IS NULL DESC,market.created_at DESC NULLS LAST,market.closes_at DESC,market.broadcaster,market.prediction LIMIT 100) market
 ORDER BY market.created_at DESC NULLS LAST,market.closes_at DESC,market.broadcaster,market.prediction`,[database.namespace,...values]);
 return rows.map(row=>{
  let provider:MarketProvider|null,chain:MarketView|null=null;
  // A retired provider must not break the feed: its markets are listed without chain data.
  try{provider=providers.get(row.provider_id);}catch{provider=null;}
  // A view whose options do not match the market's is never shown (nor is one without a provider).
  const candidate=row.chain_view as MarketView|null,ids=candidate?.options?.map(option=>option.id)??[];
  if(provider&&candidate&&ids.length===row.outcomes.length&&new Set(ids).size===ids.length&&row.outcomes.every((id:string)=>ids.includes(id)))chain=candidate;
  return {id:`${row.broadcaster}:${row.prediction}`,broadcasterId:row.broadcaster,broadcasterLogin:row.channel_login??null,broadcasterName:row.broadcaster_name??null,predictionId:row.prediction,operatorManaged:row.operator_managed,providerId:row.provider_id,asset:provider?.config.asset??null,marketIdentity:provider?provider.marketIdentity(row.broadcaster,row.prediction):twitchMarketHash(row.broadcaster,row.prediction),title:row.title,gameId:row.game_id,gameName:row.game_name,options:(row.outcomes as string[]).map(id=>{const option=chain?.options.find(option=>option.id===id);return {id,label:row.outcome_labels?.[id]??null,stake:option?.stake??null,optionIndex:option?.optionIndex??null};}),twitchStatus:row.phase,winnerId:row.winner,match:row.lol_evidence?.match?publicMatch(row.lol_evidence):null,trading:row.trading_market?publicTrading(row.trading_market):null,chainStatus:chain?.chainStatus??null,streamerBps:chain?.streamerBps??null,treasuryBps:chain?.treasuryBps??null,streamerFee:chain?.streamerFee??null,treasuryFee:chain?.treasuryFee??null,venue:chain?.venue??null,incentives:chain?.incentives?{canAdd:!!provider?.incentives&&row.backed_outcome!==null&&(provider.incentives.accepts?.({wallet:row.wallet,operatorManaged:row.operator_managed})??true),backedOutcomeId:row.backed_outcome??null,options:chain.incentives}:null,closesAt:row.closes_at.toISOString(),timeoutAt:row.timeout_at.toISOString()};
 });
}
/** The worker's chat list: open on chain and not yet closed. Same rule as before #129. */
export async function chatMarkets(database:Database,providers:MarketProviders,channel:string,now=Date.now()){
 const markets=await readMarkets(database,providers,{kind:'broadcaster',id:channel});
 return markets.filter(market=>market.chainStatus==='open'&&Date.parse(market.closesAt)>now).map(market=>({id:market.id,title:market.title??'Prediction'}));
}
