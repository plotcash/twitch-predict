/** Channel on the left, stage of the market on the right. The dot only repeats what the text says. */
export function MarketHead({channel,channelName,status,live=false,avatar=true}:{channel:string;channelName?:string|null;status:string;live?:boolean;avatar?:boolean}){
 return <div className="phone-market-top">
  <span className="phone-channel" title={channelName??undefined}>{avatar&&<span className="streamer-avatar" aria-hidden="true">{channel.slice(0,1).toUpperCase()}</span>}@{channel}</span>
  <span className="phone-status">{live&&<span/>}{status}</span>
 </div>;
}
