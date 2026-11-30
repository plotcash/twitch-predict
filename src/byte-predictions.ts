import type {DisplayByteMarket} from './byte-model.js';

type TwitchPredictionMatch={prediction:{id:string;channel:string;status?:string};market?:{byteMarketId?:string}};
// Titles are deliberately not identities: streamers reuse the same question.
// Legacy snapshots can lose the Byte ID while retaining the original Twitch ID.
export function reconcileBytePredictions<T extends TwitchPredictionMatch>(markets:DisplayByteMarket[],predictions:T[],channel:string){
 const normalize=(name:string)=>name.toLowerCase();
 const visible=[...new Map(markets.filter(m=>!channel||normalize(m.notes?.channel??'')===normalize(channel)).map(m=>[m.id,m])).values()];
 const unmatched=new Map<string,T>();
 const rank=(status?:string)=>status==='RESOLVED'||status==='CANCELED'?3:status==='LOCKED'?2:1;
 for(const item of predictions){
  const p=item.prediction;if(channel&&normalize(p.channel)!==normalize(channel))continue;
  const covered=visible.some(m=>normalize(m.notes?.channel??'')===normalize(p.channel)&&(m.id===item.market?.byteMarketId||m.notes?.twitch?.predictionId===p.id));
  if(covered)continue;
  const key=`${normalize(p.channel)}:${p.id}`,old=unmatched.get(key);
  if(!old||rank(p.status)>=rank(old.prediction.status))unmatched.set(key,item);
 }
 return {markets:visible,predictions:[...unmatched.values()]};
}
