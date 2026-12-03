import test from 'node:test';
import assert from 'node:assert/strict';
import {TwitchLiveFrames} from '../src/twitch-live-frame.js';

test('live Twitch capture picks a 720p segment and skips a frame it already analyzed',async()=>{
 const requests:string[]=[];
 let sequence=1,decoded=0;
 const capture=new TwitchLiveFrames(async input=>{
  const url=new URL(String(input));
  requests.push(url.pathname);
  if(url.host==='gql.twitch.tv')return Response.json({data:{streamPlaybackAccessToken:{value:'fixture',signature:'fixture'}}});
  if(url.host==='usher.ttvnw.net')return new Response([
   '#EXTM3U',
   '#EXT-X-STREAM-INF:RESOLUTION=1920x1080',
   'https://video.playlist.ttvnw.net/1080.m3u8',
   '#EXT-X-STREAM-INF:RESOLUTION=1280x720',
   'https://video.playlist.ttvnw.net/720.m3u8',
  ].join('\n'));
  if(url.pathname==='/720.m3u8')return new Response([
   '#EXTM3U','#EXT-X-PROGRAM-DATE-TIME:'+new Date(Date.now()-3000).toISOString(),
   '#EXTINF:2.0,',`https://video.hls.ttvnw.net/segment-${sequence}.ts?nonce=${requests.length}`,
  ].join('\n'));
  return new Response('fixture segment');
 },async buffer=>{
  assert.equal(buffer.toString(),'fixture segment');
  decoded++;
  return Buffer.from('fixture jpeg');
 });
 const signal=new AbortController().signal;
 const first=await capture.capture('a_stream',undefined,signal);
 assert.ok(first?.id);
 assert.ok(first.ageSeconds!==undefined&&first.ageSeconds>=3);
 assert.equal(decoded,1);
 assert.equal(await capture.capture('a_stream',first.id,signal),null);
 assert.equal(decoded,1);
 sequence++;
 const next=await capture.capture('a_stream',first.id,signal);
 assert.ok(next?.id&&next.id!==first.id);
 assert.equal(decoded,2);
 assert.equal(requests.filter(path=>path==='/1080.m3u8').length,0);
 assert.equal(requests.filter(path=>path==='/gql').length,1);
});
