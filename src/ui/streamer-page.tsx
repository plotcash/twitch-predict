import QRCode from 'qrcode';
import {twitchChannel} from '../twitch-channel.js';
import {publicChannelPath} from '../public-paths.js';
export {phantomBrowseUrl} from './lib/phantom-browser.js';
export type StreamerChannel={view:'s'|'join'|'overlay';platform:'twitch';login:string;path:string};
export function channelFromPath(pathname:string):StreamerChannel|undefined{
  const match=/^\/(s|join|overlay)\/([a-z0-9_]{1,40})\/([a-z0-9_]{1,40})\/?$/i.exec(pathname);
  if(!match)return undefined;
  const channel=publicChannelPath(match[2],match[3]);
  return channel&&{view:match[1] as StreamerChannel['view'],...channel};
}

/** Normalizes viewer search input through the shared Twitch parser; empty when invalid. */
export function streamerChannel(input:string):string{
  try{return twitchChannel(input);}catch{return '';}
}

export async function drawQr(canvas:HTMLCanvasElement,value:string){
  await QRCode.toCanvas(canvas,value,{errorCorrectionLevel:'M',margin:2,width:512,color:{dark:'#080808',light:'#ffffff'}});
}
