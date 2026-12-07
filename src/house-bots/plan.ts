// Pure plan of the house bots (#155): which feed markets they bet on, which option each bot takes and how much.
import {createHash} from 'node:crypto';
import {z} from 'zod';
import {BYTE_PROVIDER_ID,BYTE_USDC_MINT} from '../markets/byte/program.js';
import {LOL_TWITCH_GAME_ID} from '../twitch-stream.js';

export type BotId='a'|'b';
export type PlannedBet={bot:BotId;marketId:string;marketIdentity:string;marketAccount:string;title:string;closesAt:number;option:number;amount:bigint;idempotencyKey:string};
export type PlanSkip={marketId:string;title:string;reason:'limit';detail:string};
export type PlanSettings={amount:bigint|null;closeMarginMs:number};

const units=z.string().regex(/^[0-9]+$/);
// Tolerant: unknown fields pass, anything that does not look like a market is ignored.
const FeedMarket=z.object({
  id:z.string().min(1),providerId:z.string(),asset:z.object({id:z.string()}).passthrough().nullable(),
  marketIdentity:z.string().regex(/^[0-9a-f]{64}$/),title:z.string(),gameId:z.string().nullable(),
  options:z.array(z.object({stake:units.nullable(),optionIndex:z.number().int().nonnegative().nullable()}).passthrough()),
  twitchStatus:z.string(),chainStatus:z.string().nullable(),
  venue:z.object({by:z.string(),account:z.string(),minBet:units,maxBet:units,maxPool:units}).passthrough().nullable(),
  closesAt:z.string(),
}).passthrough();

export function idempotencyKey(marketIdentity:string,wallet:string):string{return `house-bot:v1:${marketIdentity}:${wallet}`;}

/** 0: bot a takes the option with the lower optionIndex; 1: the higher one. Stable per market, also across restarts. */
export function betFlip(marketIdentity:string):0|1{return (createHash('sha256').update(Buffer.from(marketIdentity,'hex')).digest()[0]&1) as 0|1;}

/** `settled` tells which bots already finished with a market (placed or a terminal failure): they get no bet and need no room. */
export function planBets(feed:unknown[],wallets:Record<BotId,string>,settings:PlanSettings,now:number,
  settled:(bot:BotId,marketId:string)=>boolean=()=>false):{bets:PlannedBet[];skips:PlanSkip[]}{
  const bets:PlannedBet[]=[],skips:PlanSkip[]=[];
  for(const entry of feed){
    const parsed=FeedMarket.safeParse(entry);
    if(!parsed.success)continue;
    const m=parsed.data,closesAt=Date.parse(m.closesAt),venue=m.venue;
    if(m.providerId!==BYTE_PROVIDER_ID||m.asset?.id!==BYTE_USDC_MINT||m.gameId!==LOL_TWITCH_GAME_ID)continue;
    if(m.twitchStatus!=='open'||m.chainStatus!=='open'||!venue||venue.by!=='Byte')continue;
    const options=m.options.flatMap(option=>option.optionIndex===null?[]:[{index:option.optionIndex,stake:BigInt(option.stake??'0')}]);
    if(m.options.length!==2||options.length!==2||options[0].index===options[1].index)continue;
    if(!Number.isFinite(closesAt)||closesAt-now<=settings.closeMarginMs)continue;
    const pending=(['a','b'] as const).filter(bot=>!settled(bot,m.id));
    if(!pending.length)continue;
    const amount=settings.amount??BigInt(venue.minBet),minBet=BigInt(venue.minBet),maxBet=BigInt(venue.maxBet);
    const room=BigInt(venue.maxPool)-options.reduce((sum,option)=>sum+option.stake,0n);
    // Every bot still to bet needs room: with room for only one of two, the market would end up on one side.
    if(amount<minBet||amount>maxBet||BigInt(pending.length)*amount>room){
      skips.push({marketId:m.id,title:m.title,reason:'limit',detail:`amount=${amount} minBet=${minBet} maxBet=${maxBet} room=${room}`});
      continue;
    }
    const sorted=options.sort((x,y)=>x.index-y.index),flip=betFlip(m.marketIdentity);
    const bet=(bot:BotId,option:number):PlannedBet=>({bot,marketId:m.id,marketIdentity:m.marketIdentity,marketAccount:venue.account,title:m.title,closesAt,option,amount,idempotencyKey:idempotencyKey(m.marketIdentity,wallets[bot])});
    const picks:Record<BotId,number>={a:sorted[flip].index,b:sorted[1-flip].index};
    bets.push(...pending.map(bot=>bet(bot,picks[bot])));
  }
  // Stable sort: a stays before b inside each market.
  return {bets:bets.sort((x,y)=>x.closesAt-y.closesAt),skips};
}
