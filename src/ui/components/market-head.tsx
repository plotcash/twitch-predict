import {useState} from 'react';
import {useStreamerAvatar} from '../lib/streamer-avatars.js';
/** Channel on the left, stage of the market on the right. The dot only repeats what the text says. */
export function MarketHead({channel,channelName,status,live=false,avatar=true,login}:{channel:string;channelName?:string|null;status:string;live?:boolean;avatar?:boolean;/** Twitch login whose profile picture replaces the initial. */login?:string|null}){
 return <div className="phone-market-top">
  <span className="phone-channel" title={channelName??undefined}>{avatar&&<StreamerAvatar channel={channel} login={login} live={live}/>}@{channel}</span>
  <span className="phone-status">{live&&<span/>}{status}</span>
 </div>;
}

/** Twitch picture with a glass rim; the channel initial while it loads or when there is none. */
export function StreamerAvatar({channel,login,live=false}:{channel:string;login?:string|null;live?:boolean}){
 const url=useStreamerAvatar(login),[failed,setFailed]=useState<string|null>(null);
 const photo=url&&failed!==url?url:null;
 return <span className="streamer-avatar" data-photo={photo?'true':undefined} data-live={live?'true':undefined} aria-hidden="true">
  {photo?<img src={photo} alt="" width={36} height={36} loading="lazy" decoding="async" referrerPolicy="no-referrer" onError={()=>setFailed(photo)}/>:channel.slice(0,1).toUpperCase()}
 </span>;
}
