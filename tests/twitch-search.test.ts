import {test} from 'node:test';
import assert from 'node:assert/strict';
import {TwitchAvatars,TwitchChannelSearch} from '../src/twitch-search.js';

test('Twitch search returns real channel-shaped results and caches repeated queries',async()=>{
 let calls=0;
 const transport:typeof fetch=async(_url,options)=>{calls++;const body=JSON.parse(String(options?.body));assert.equal(body.variables.q,'eggs');return Response.json({data:{searchUsers:{edges:[{node:{login:'eggsterr',displayName:'Eggsterr',stream:{id:'123'}}},{node:{login:'bad space',displayName:'Bad'}},{node:{login:'eggsoup',displayName:'Eggsoup',stream:null}}]}}});};
 const search=new TwitchChannelSearch(transport);const results=await search.search(' @EGGS ');
 assert.deepEqual(results,[{login:'eggsterr',displayName:'Eggsterr',live:true},{login:'eggsoup',displayName:'Eggsoup',live:false}]);
 assert.deepEqual(await search.search('eggs'),results);assert.equal(calls,1);
 await assert.rejects(search.search('https://evil.example'),/dos caracteres/);assert.equal(calls,1);
});

test('Twitch errors are surfaced and are not cached as an empty search',async()=>{
 let calls=0;const transport:typeof fetch=async()=>{calls++;return calls===1?new Response(null,{status:503}):Response.json({data:{searchUsers:{edges:[]}}});};
 const search=new TwitchChannelSearch(transport);await assert.rejects(search.search('egg'),/consultar Twitch/);assert.deepEqual(await search.search('egg'),[]);assert.equal(calls,2);
});

test('Twitch avatars are looked up in one batch, cached (unknown logins too) and only from the Twitch CDN',async()=>{
 const asked:string[][]=[];
 const transport:typeof fetch=async(_url,options)=>{const logins=JSON.parse(String(options?.body)).variables.logins as string[];asked.push(logins);return Response.json({data:{users:logins.map(login=>login==='ghost'?null:login==='evil'?{login,profileImageURL:'https://evil.example/a.png'}:{login,profileImageURL:`https://static-cdn.jtvnw.net/${login}.png`})}});};
 const avatars=new TwitchAvatars(transport);
 assert.deepEqual(await avatars.lookup(['Ibai','ghost','evil','bad login']),{ibai:'https://static-cdn.jtvnw.net/ibai.png',ghost:null,evil:null});
 assert.deepEqual(await avatars.lookup(['ibai','ghost','auron']),{ibai:'https://static-cdn.jtvnw.net/ibai.png',ghost:null,auron:'https://static-cdn.jtvnw.net/auron.png'});
 assert.deepEqual(asked,[['ibai','ghost','evil'],['auron']]);
});

test('Twitch avatar errors are not cached',async()=>{
 let calls=0;const transport:typeof fetch=async()=>{calls++;return calls===1?new Response(null,{status:503}):Response.json({data:{users:[{login:'ibai',profileImageURL:'https://static-cdn.jtvnw.net/i.png'}]}});};
 const avatars=new TwitchAvatars(transport);await assert.rejects(avatars.lookup(['ibai']),/unavailable/);
 assert.deepEqual(await avatars.lookup(['ibai']),{ibai:'https://static-cdn.jtvnw.net/i.png'});assert.equal(calls,2);
});

test('a partial Twitch avatar answer with errors is not cached as channels without a picture',async()=>{
 let calls=0;const transport:typeof fetch=async()=>{calls++;return Response.json(calls===1?{errors:[{message:'rate limited'}],data:{users:[null]}}:{data:{users:[{login:'ibai',profileImageURL:'https://static-cdn.jtvnw.net/i.png'}]}});};
 const avatars=new TwitchAvatars(transport);await assert.rejects(avatars.lookup(['ibai']),/unavailable/);
 assert.deepEqual(await avatars.lookup(['ibai']),{ibai:'https://static-cdn.jtvnw.net/i.png'});assert.equal(calls,2);
});
