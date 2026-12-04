import {execFile} from 'node:child_process';
import {createHash} from 'node:crypto';
import {TWITCH_CLIENT_ID} from './prediction.js';

const PLAYBACK_QUERY='query PlotPublicPlayback($login:String!){streamPlaybackAccessToken(channelName:$login,params:{platform:"web",playerBackend:"mediaplayer",playerType:"site"}){value signature}}';
const MAX_PLAYLIST_BYTES=128*1024;
const MAX_SEGMENT_BYTES=6*1024*1024;
const MAX_FRAME_BYTES=1024*1024;

export type LiveFrame={id:string;dataUrl:string;ageSeconds?:number};

function mediaUrl(value:string,base:URL){
 const url=new URL(value,base);
 if(url.protocol!=='https:'||url.port||url.username||url.password||!url.hostname.endsWith('.ttvnw.net')){
  throw new Error('Dirección de video de Twitch inválida.');
 }
 return url;
}

async function boundedBody(response:Response,limit:number){
 if(!response.ok||!response.body||Number(response.headers.get('content-length'))>limit)throw new Error('No se pudo descargar el video de Twitch.');
 const reader=response.body.getReader(),chunks:Uint8Array[]=[];
 let bytes=0;
 try{
  for(;;){
   const {done,value}=await reader.read();
   if(done)return Buffer.concat(chunks,bytes);
   bytes+=value.byteLength;
   if(bytes>limit)throw new Error('La respuesta de video de Twitch es demasiado grande.');
   chunks.push(value);
  }
 }finally{await reader.cancel().catch(()=>{});}
}

function jpeg(segment:Buffer,signal:AbortSignal){
 return new Promise<Buffer>((resolve,reject)=>{
  const child=execFile('ffmpeg',[
   '-hide_banner','-loglevel','error','-protocol_whitelist','pipe','-threads','1','-f','mpegts','-i','pipe:0',
   '-map','0:v:0','-frames:v','1','-threads','1','-c:v','mjpeg','-q:v','4','-f','image2pipe','pipe:1',
  ],{signal,timeout:4000,killSignal:'SIGKILL',maxBuffer:MAX_FRAME_BYTES,encoding:'buffer'},(error,stdout)=>{
   if(error||stdout[0]!==0xff||stdout[1]!==0xd8)reject(new Error('No pudimos extraer un fotograma del video de Twitch.'));
   else resolve(stdout);
  });
  // FFmpeg closes stdin as soon as the first frame is decoded.
  child.stdin?.on('error',()=>{});
  child.stdin?.end(segment);
 });
}

export class TwitchLiveFrames {
 private variants=new Map<string,{url:URL;expires:number}>();
 constructor(private readonly transport:typeof fetch=fetch,private readonly decode=jpeg){}

 private fetch(url:string|URL,signal:AbortSignal,init:RequestInit={}){
  return this.transport(url,{...init,redirect:'error',signal:AbortSignal.any([signal,AbortSignal.timeout(6000)])});
 }

 private async variant(login:string,signal:AbortSignal){
  const hit=this.variants.get(login);
  if(hit&&hit.expires>Date.now())return hit.url;
  const playback=await this.fetch('https://gql.twitch.tv/gql',signal,{
   method:'POST',headers:{'Client-ID':TWITCH_CLIENT_ID,'Content-Type':'application/json'},
   body:JSON.stringify({query:PLAYBACK_QUERY,variables:{login}}),
  });
  const json=JSON.parse((await boundedBody(playback,MAX_PLAYLIST_BYTES)).toString('utf8')) as {data?:{streamPlaybackAccessToken?:{value?:string;signature?:string}|null}};
  const token=json.data?.streamPlaybackAccessToken;
  if(!token?.value||!token.signature)throw new Error('No hay acceso al video en vivo de Twitch.');
  const master=new URL(`https://usher.ttvnw.net/api/channel/hls/${login}.m3u8`);
  master.search=new URLSearchParams({token:token.value,sig:token.signature,allow_source:'true'}).toString();
  const lines=(await boundedBody(await this.fetch(master,signal),MAX_PLAYLIST_BYTES)).toString('utf8').split(/\r?\n/);
  const variants=lines.flatMap((line,index)=>{
   const height=Number(line.match(/^#EXT-X-STREAM-INF:.*\bRESOLUTION=\d+x(\d+)/)?.[1]);
   const path=lines[index+1]?.trim();
   return height>0&&height<=1080&&path&&!path.startsWith('#')?[{height,path}]:[];
  }).sort((a,b)=>Math.abs(a.height-720)-Math.abs(b.height-720));
  if(!variants.length)throw new Error('Twitch no devolvió una variante de video.');
  const url=mediaUrl(variants[0].path,master);
  if(this.variants.size>=50)this.variants.delete(this.variants.keys().next().value!);
  this.variants.set(login,{url,expires:Date.now()+60_000});
  return url;
 }

 async capture(login:string,previousFrame:string|undefined,signal:AbortSignal):Promise<LiveFrame|null>{
  if(!/^[a-z0-9_]{1,40}$/.test(login))throw new Error('Usuario de Twitch inválido.');
  const variant=await this.variant(login,signal);
  let playlist:Buffer;
  try{playlist=await boundedBody(await this.fetch(variant,signal),MAX_PLAYLIST_BYTES);}
  catch(error){this.variants.delete(login);throw error;}
  let timestamp:number|undefined;
  let segment:{url:URL;timestamp?:number}|undefined;
  for(const value of playlist.toString('utf8').split(/\r?\n/)){
   const line=value.trim();
   if(line.startsWith('#EXT-X-PROGRAM-DATE-TIME:'))timestamp=Date.parse(line.slice('#EXT-X-PROGRAM-DATE-TIME:'.length));
   if(!line||line.startsWith('#'))continue;
   segment={url:mediaUrl(line,variant),timestamp};
   timestamp=undefined;
  }
  if(!segment)return null;
  const id=createHash('sha256').update(segment.url.pathname).digest('hex');
  if(id===previousFrame)return null;
  const video=await boundedBody(await this.fetch(segment.url,signal),MAX_SEGMENT_BYTES);
  const image=await this.decode(video,signal);
  const ageSeconds=segment.timestamp!==undefined&&Number.isFinite(segment.timestamp)
   ?Math.max(0,(Date.now()-segment.timestamp)/1000):undefined;
  return {id,dataUrl:`data:image/jpeg;base64,${image.toString('base64')}`,ageSeconds};
 }
}
