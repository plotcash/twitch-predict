import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createHmac} from 'node:crypto';
import {CloudTwitchBot} from '../src/cloud/twitch-bot.js';
import {withDatabase,sqlOptions} from './fixtures/database.js';
import {grantStreamer} from './fixtures/streamer-role.js';
const config={clientId:'fixture',clientSecret:'fixture-secret',origin:'https://plot.example'};
const scopes=['user:bot','user:read:chat','user:write:chat'];

test('bot requires explicit role, recovers a verified grant, deduplicates delivery and stops on unlink',sqlOptions,()=>withDatabase(async(db,accounts)=>{
 const login=await accounts.walletLogin('wallet-a');await accounts.linkTwitch(login.token,{id:'123',login:'streamer',displayName:'Streamer',linkedAt:new Date().toISOString()});
 await assert.rejects(accounts.setBotEnabled(login.token,true));await grantStreamer(accounts,login.token);await accounts.setBotEnabled(login.token,true);
 const sent:string[]=[];let fail=false;
 const request:typeof fetch=async(input,init)=>{
  const url=String(input);
  if(url.endsWith('/token'))return Response.json({access_token:'fixture-token',expires_in:3600});
  if(url.includes('/users?login='))return Response.json({data:[{id:'42',login:'plotfun'}]});
  if(url.includes('/authorization/users?'))return Response.json({data:[{user_id:'42',has_authorized:true,scopes}]});
  if(url.includes('/eventsub/subscriptions'))return Response.json({data:[{id:'sub',status:'enabled',type:'channel.chat.message',condition:{broadcaster_user_id:'123',user_id:'42'},transport:{method:'webhook',callback:config.origin+'/api/twitch/bot/webhook'}}]});
  if(url.endsWith('/chat/messages')){sent.push(JSON.parse(String(init?.body)).message);if(fail)throw new Error('ambiguous network');return Response.json({data:[{is_sent:true}]});}
  throw new Error('Unexpected Twitch URL');
 };
 const bot=new CloudTwitchBot(db,config,request),second=new CloudTwitchBot(db,config,request),snapshot=async()=>[{id:'market-1',title:'Result?'}];
 await bot.sync(snapshot);assert.equal((await bot.status(login.token)).available,true);assert.equal(sent.length,1);
 const allow=()=>db.query('UPDATE plot_private.bot_authorizations SET next_send_at=now() WHERE namespace=$1',[db.namespace]);
 await allow();await Promise.all([bot.sync(snapshot),second.sync(snapshot)]);assert.equal(sent.length,2);
 await allow();await second.sync(snapshot);assert.equal(sent.length,2);
 const stamp=new Date().toISOString(),id='event-1',body=Buffer.from(JSON.stringify({subscription:{type:'channel.chat.message',condition:{broadcaster_user_id:'123',user_id:'42'}},event:{broadcaster_user_id:'123',chatter_user_id:'99',message:{text:'!yes'}}}));
 const secret=createHmac('sha256',config.clientSecret).update('plot-eventsub-webhook-v1').digest('hex');
 const headers={'twitch-eventsub-message-id':id,'twitch-eventsub-message-timestamp':stamp,'twitch-eventsub-message-type':'notification','twitch-eventsub-message-signature':'sha256='+createHmac('sha256',secret).update(id+stamp).update(body).digest('hex')};
 assert.equal((await bot.webhook({...headers,'twitch-eventsub-message-signature':'bad'},body)).status,403);
 await Promise.all([bot.webhook(headers,body),second.webhook(headers,body)]);assert.equal((await db.query("SELECT 1 FROM plot_private.bot_deliveries WHERE namespace=$1 AND id='chat:event-1'",[db.namespace])).rowCount,1);
 await allow();fail=true;await bot.sync(snapshot);assert.equal(sent.length,3);assert.match(sent[2],/https:\/\/plot.example\/app/);
 await allow();await second.sync(snapshot);assert.equal(sent.length,3); // Ambiguous sends never replay.
 await accounts.unlinkTwitch(login.token);assert.equal((await bot.status(login.token)).enabled,false);
 const before=sent.length;await bot.sync(snapshot,async()=>false);assert.equal(sent.length,before);
}));

for(const missing of scopes)test(`bot discovery rejects missing ${missing}`,sqlOptions,()=>withDatabase(async db=>{
 const request:typeof fetch=async url=>String(url).endsWith('/token')?Response.json({access_token:'fixture',expires_in:3600}):String(url).includes('/users?login=')?Response.json({data:[{id:'42',login:'plotfun'}]}):Response.json({data:[{user_id:'42',has_authorized:true,scopes:scopes.filter(s=>s!==missing)}]});
 assert.equal((await new CloudTwitchBot(db,config,request).status()).available,false);
}));

test('bot OAuth binds cookie, account, channel and required scopes without storing tokens',sqlOptions,()=>withDatabase(async(db,accounts)=>{
 const login=await accounts.loginWithTwitch({id:'123',login:'streamer',displayName:'Streamer',linkedAt:new Date().toISOString()});await grantStreamer(accounts,login.token);
 let exchanges=0;
 const request:typeof fetch=async url=>{if(String(url).endsWith('/token')){exchanges++;return Response.json({access_token:'ephemeral-token'});}return Response.json({client_id:'fixture',user_id:'123',login:'streamer',scopes:['channel:bot','moderation:read'],expires_in:3600});};
 const bot=new CloudTwitchBot(db,config,request),start=await bot.start('channel',login.token),state=new URL(start.url).searchParams.get('state')!;
 await assert.rejects(bot.callback(state,'wrong-cookie','code'));
 const result=await bot.callback(state,start.cookie,'code');assert.equal(exchanges,1);await assert.rejects(bot.callback(state,start.cookie,'code'));
 assert.equal(result.kind,'channel');if(result.kind!=='channel')throw new Error('Missing ticket');
 await bot.complete(login.token,result.ticket,start.cookie);await assert.rejects(bot.complete(login.token,result.ticket,start.cookie));
 assert.equal((await accounts.enabledBotChannels()).length,1);
 assert.equal((await db.query('SELECT 1 FROM plot_private.oauth_flows WHERE namespace=$1',[db.namespace])).rowCount,0);
}));

test('bot registers the webhook on its own origin and logs why Twitch refused it',sqlOptions,()=>withDatabase(async(db,accounts)=>{
 const login=await accounts.walletLogin('wallet-a');await accounts.linkTwitch(login.token,{id:'123',login:'streamer',displayName:'Streamer',linkedAt:new Date().toISOString()});
 await grantStreamer(accounts,login.token);await accounts.setBotEnabled(login.token,true);
 const callbacks:string[]=[];let refuse=true;
 const request:typeof fetch=async(input,init)=>{
  const url=String(input);
  if(url.endsWith('/token'))return Response.json({access_token:'fixture-token',expires_in:3600});
  if(url.includes('/users?login='))return Response.json({data:[{id:'42',login:'plotfun'}]});
  if(url.includes('/authorization/users?'))return Response.json({data:[{user_id:'42',has_authorized:true,scopes}]});
  if(url.includes('/eventsub/subscriptions')&&init?.method==='POST'){
   callbacks.push(JSON.parse(String(init.body)).transport.callback);
   return refuse?Response.json({error:'Bad Request',status:400,message:'callback must provide valid https callback with standard port in creation request'},{status:400}):Response.json({data:[]},{status:202});
  }
  if(url.includes('/eventsub/subscriptions'))return Response.json({data:[]});
  throw new Error('Unexpected Twitch URL');
 };
 const bot=new CloudTwitchBot(db,{...config,origin:'https://plot.example:8443',webhookOrigin:'https://relay.example'},request);
 const logged:string[]=[],original=console.error;console.error=(...args:unknown[])=>{logged.push(args.join(' '));};
 try{await bot.sync(async()=>[]);}finally{console.error=original;}
 assert.deepEqual(callbacks,['https://relay.example/api/twitch/bot/webhook']);
 assert.ok(logged.some(line=>line.includes('channel 123')&&line.includes('Twitch API 400: callback must provide valid https callback with standard port')),logged.join('\n'));
 assert.ok(!logged.some(line=>line.includes('fixture-token')||line.includes(config.clientSecret)));
 const phase=async()=>(await db.query('SELECT phase FROM plot_private.bot_channels WHERE namespace=$1 AND channel_id=$2',[db.namespace,'123'])).rows[0].phase;
 assert.equal(await phase(),'error');
 refuse=false;await bot.sync(async()=>[]);assert.equal(await phase(),'connecting');
}));
