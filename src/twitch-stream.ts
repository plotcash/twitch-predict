/**
 * Is a channel live, in which category, and what does its stream look like right now?
 * Uses the public Twitch web GraphQL client, like the channel search (design Q3). The
 * preview image is a frame Twitch refreshes about every 5 minutes; it is fetched only
 * when an operator verifies an account and is never stored.
 */
import {TWITCH_CLIENT_ID} from './prediction.js';

export const LOL_TWITCH_GAME_ID='21779';
export type TwitchStreamInfo={login:string;id?:string;displayName?:string;live:boolean;title?:string;gameId?:string;gameName?:string;previewImageUrl?:string};
const QUERY='query PlotStreamInfo($login:String!){user(login:$login){id login displayName stream{id title game{id name} previewImageURL(width:1280,height:720)}}}';

export class TwitchStream {
 private cache=new Map<string,{expires:number;info:TwitchStreamInfo}>();
 constructor(private readonly transport:typeof fetch=fetch,private readonly ttlMs=30_000){}
 async info(input:string):Promise<TwitchStreamInfo>{
  const login=input.trim().replace(/^@/,'').toLowerCase();
  if(!/^[a-z0-9_]{1,40}$/.test(login))throw new Error('Usuario de Twitch inválido.');
  const now=Date.now(),hit=this.cache.get(login);if(hit&&hit.expires>now)return {...hit.info};
  let response:Response;
  try{response=await this.transport('https://gql.twitch.tv/gql',{method:'POST',headers:{'Client-ID':TWITCH_CLIENT_ID,'Content-Type':'application/json'},body:JSON.stringify({query:QUERY,variables:{login}}),signal:AbortSignal.timeout(8000)});}
  catch(error){throw new Error('No pudimos consultar Twitch. Probá de nuevo.',{cause:error});}
  if(!response.ok)throw new Error('No pudimos consultar Twitch. Probá de nuevo.');
  const data=await response.json() as {errors?:unknown;data?:{user?:{id?:unknown;login?:unknown;displayName?:unknown;stream?:{title?:unknown;game?:{id?:unknown;name?:unknown}|null;previewImageURL?:unknown}|null}|null}};
  if(data.errors)throw new Error('Twitch no devolvió el estado del canal.');
  const user=data.data?.user;if(!user)throw new Error(`Twitch no tiene un canal @${login}.`);
  const stream=user.stream;
  const channel={login,...(typeof user.id==='string'?{id:user.id}:{}),...(typeof user.displayName==='string'?{displayName:user.displayName}:{})};
  const info:TwitchStreamInfo=stream?{...channel,live:true,
   ...(typeof stream.title==='string'?{title:stream.title.slice(0,200)}:{}),
   ...(typeof stream.game?.id==='string'?{gameId:stream.game.id}:{}),
   ...(typeof stream.game?.name==='string'?{gameName:stream.game.name}:{}),
   ...(typeof stream.previewImageURL==='string'&&/^https:\/\/static-cdn\.jtvnw\.net\//.test(stream.previewImageURL)?{previewImageUrl:stream.previewImageURL}:{})}:{...channel,live:false};
  if(this.cache.size>=200)this.cache.delete(this.cache.keys().next().value!);
  this.cache.set(login,{expires:now+this.ttlMs,info});return {...info};
 }
 /** Downloads the preview as a data URL (≤ 1.5 MB), with its CDN age in seconds when known. */
 async preview(url:string):Promise<{dataUrl:string;ageSeconds?:number}>{
  if(!/^https:\/\/static-cdn\.jtvnw\.net\//.test(url))throw new Error('Preview de Twitch inválida.');
  const response=await this.transport(url,{signal:AbortSignal.timeout(8000),redirect:'manual'});
  if(response.status>=300&&response.status<400)throw new Error('El canal no tiene una preview en vivo.');
  if(!response.ok)throw new Error('No pudimos descargar la preview del stream.');
  const bytes=new Uint8Array(await response.arrayBuffer());if(bytes.length>1_500_000)throw new Error('La preview del stream es demasiado grande.');
  const age=Number(response.headers.get('age'));
  return {dataUrl:`data:image/jpeg;base64,${Buffer.from(bytes).toString('base64')}`,...(Number.isFinite(age)&&response.headers.get('age')!==null?{ageSeconds:age}:{})};
 }
}
