import {grantStreamer} from './fixtures/streamer-role.js';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm,readFile,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createHmac,randomUUID} from 'node:crypto';
import {Points} from '../src/points.js';
import {parsePlotCommand} from '../src/plot-chat.js';
import {CloudTwitchBot} from '../src/cloud/twitch-bot.js';
import {ProposalService} from '../src/proposals-service.js';
import {ProposalError} from '../src/proposals.js';
import {LocalDocuments} from '../src/local-documents.js';
const identity=(id:string,login:string)=>({id,login,displayName:login,linkedAt:new Date().toISOString()});
async function fixture(work:(v:{p:Points;directory:string;owner:string;viewer:string;other:string;bot:CloudTwitchBot;store:LocalDocuments;requests:string[]})=>Promise<void>){
 const directory=await mkdtemp(join(tmpdir(),'plot-chat-'));
 try{
  const p=new Points(directory);await p.load();const owner=await p.walletLogin('owner-wallet');await p.linkTwitch(owner.token,identity('123','owner'));await grantStreamer(p,owner.token);await p.setBotEnabled(owner.token,true);
  const other=await p.walletLogin('other-wallet');await p.linkTwitch(other.token,identity('789','other'));await grantStreamer(p,other.token);await p.setBotEnabled(other.token,true);
  const viewer=await p.createAccount();await p.linkTwitch(viewer.token,identity('456','viewer'));
  const store=new LocalDocuments(directory);await store.update('twitch-bot-auth',()=>({bot:{id:'42',login:'plotfun',clientId:'fixture',authorizedAt:Date.now()}}),()=>{});
  const requests:string[]=[];
  const bot=new CloudTwitchBot(store,{clientId:'fixture',clientSecret:'fixture-secret',origin:'https://plot.example'},async input=>{requests.push(String(input));throw new Error('Native commands must not call Twitch prediction APIs');},Date.now,p);
  await work({p,directory,owner:owner.token,viewer:viewer.token,other:other.token,bot,store,requests});
 }finally{await rm(directory,{recursive:true,force:true});}
}
const create=()=>parsePlotCommand('!plot crear ¿Gano la partida?')!;
test('Plot command syntax supports defaults, custom options and rejects invalid questions and actions',()=>{
 assert.deepEqual(create(),{kind:'create',title:'¿Gano la partida?',options:['Sí','No']});
 assert.deepEqual(parsePlotCommand('!PLOT crear Ganador, Rojo, Azul, Verde'),{kind:'create',title:'Ganador',options:['Rojo','Azul','Verde']});
 for(const text of ['!plot crear','!plot crear A, Sí','!plot crear A, Sí, sí','!plot crear A, | No','!plot resolver 0','!plot cerrar %','!plot cancelar "abierto','!plot crear A, 1, 2, 3, 4, 5, 6, 7','!plot apostar'])assert.throws(()=>parsePlotCommand(text));
 assert.deepEqual(parsePlotCommand('!plot mercados'),{kind:'list'});
 assert.deepEqual(parsePlotCommand('!plot crear "¿Gano, de verdad?", "Sí, claro", No'),{kind:'create',title:'¿Gano, de verdad?',options:['Sí, claro','No']});
 // Legacy pipe separator still splits options; quoted commas and pipes are preserved.
 assert.deepEqual(parsePlotCommand('!plot crear ¿Gano? | Rojo | Azul'),{kind:'create',title:'¿Gano?',options:['Rojo','Azul']});
 assert.deepEqual(parsePlotCommand('!plot crear "¿Gano | pierdo?", "Sí | claro", No'),{kind:'create',title:'¿Gano | pierdo?',options:['Sí | claro','No']});
 assert.deepEqual(parsePlotCommand('!plot crear ¿Gano?, "Rojo, fuerte" | Azul'),{kind:'create',title:'¿Gano?',options:['Rojo, fuerte','Azul']});
 assert.deepEqual(parsePlotCommand('!plot cerrar M7K2'),{kind:'lock',id:'M7K2'});
 assert.deepEqual(parsePlotCommand('!plot resolver m7k2, 2'),{kind:'resolve',id:'M7K2',option:2});
 assert.deepEqual(parsePlotCommand('!plot apostar M7K2, 1'),{kind:'bet',id:'M7K2',option:1});
 assert.deepEqual(parsePlotCommand('!plot apostar 2'),{kind:'bet',option:2});
 assert.deepEqual(parsePlotCommand('!plot resolver 1'),{kind:'resolve',option:1});
 assert.equal(parsePlotCommand('!plot ayuda'),undefined);assert.equal(parsePlotCommand('!plot'),undefined);
});
test('native markets persist, stay independent of Twitch freshness, and creation replays are idempotent',()=>fixture(async({p,directory})=>{
 const results=await Promise.all(Array.from({length:4},()=>p.plotCommand('123','123',create(),'same-event')));
 assert.equal(new Set(results.map(r=>r.key)).size,1);assert.equal(p.markets().length,1);
 const market=p.market(results[0].key);assert.equal(market.source,'plot');assert.equal(market.demo,false);assert.equal(market.canBet,true);assert.deepEqual(p.pendingSources(),[]);
 const second=await p.plotCommand('123','123',create(),'other-event');assert.equal(p.markets().length,2);assert.notEqual(second.key,results[0].key);
 await assert.rejects(p.plotCommand('123','123',{kind:'cancel'},'same-event'),/reutilizado/);
 const state=JSON.parse(await readFile(join(directory,'points.json'),'utf8'));state.markets[market.key].sourceCheckedAt='2000-01-01T00:00:00.000Z';await writeFile(join(directory,'points.json'),JSON.stringify(state));
 const restored=new Points(directory);await restored.load();assert.equal(restored.market(market.key).canBet,true);assert.deepEqual(restored.pendingSources(),[]);
}));
test('only linked broadcaster with enabled bot can manage their own native markets',()=>fixture(async({p,owner})=>{
 await assert.rejects(p.plotCommand('123','456',create(),'viewer-event'),/dueño/);
 await assert.rejects(p.plotCommand('123','789',create(),'other-owner-event'),/dueño/);
 await p.plotCommand('123','123',create(),'owner-event');
 await assert.rejects(p.plotCommand('789','789',{kind:'lock'},'other-lock'),/No hay/);
 const account=p.enabledBotChannels().find(c=>c.id==='123');assert.ok(account);
 await p.setBotEnabled(owner,false);await assert.rejects(p.plotCommand('123','123',{kind:'cancel'},'disabled-bot'),/dueño/);assert.equal(p.markets()[0].canBet,true);
}));
test('native chat bets settle and claim with existing point conservation and receipt protections',()=>fixture(async({p,viewer,owner})=>{
 const {key}=await p.plotCommand('123','123',create(),'create');
 const losingViewer=await p.createAccount();await p.linkTwitch(losingViewer.token,identity('457','losing_viewer'));
 await p.chatBet('456',key,'1','bet-viewer');await assert.rejects(p.chatBet('123',key,'2','bet-owner'),/streamer/);await p.chatBet('457',key,'2','bet-losing-viewer');
 await assert.rejects(p.plotCommand('123','123',{kind:'resolve',option:1},'too-early'),/cerrá/);
 await p.plotCommand('123','123',{kind:'lock'},'lock');
 await assert.rejects(p.plotCommand('123','123',{kind:'resolve',option:6},'invalid'),/no existe/);
 await assert.rejects(p.chatBet('456',key,'1','after-close'),/cerrada/);
 await p.plotCommand('123','123',{kind:'resolve',option:1},'resolve');
 assert.equal(p.market(key).winnerId,'1');assert.equal(p.market(key).phase,'resolved');
 const paid=await p.claim(viewer,key,randomUUID()) as {paid:number};assert.equal(paid.paid,192);assert.equal(p.me(viewer).balance,10092);assert.equal(p.me(owner).balance,10004);assert.equal(p.me(losingViewer.token).balance,9900);
 await p.plotCommand('123','123',{kind:'resolve',option:1},'resolve');
 await assert.rejects(p.plotCommand('123','123',{kind:'resolve',option:2},'change-winner'),/No hay/);
}));
test('canceling a native market auto-refunds the stake without a claim',()=>fixture(async({p,viewer})=>{
 const {key}=await p.plotCommand('123','123',create(),'create');await p.chatBet('456',key,'2','bet');
 await p.plotCommand('123','123',{kind:'cancel'},'cancel');assert.equal(p.market(key).phase,'void');assert.equal(p.me(viewer).balance,10000);assert.equal(p.me(viewer).claimable,0);
 await assert.rejects(p.claim(viewer,key,'claim'),/pendientes/);assert.equal(p.me(viewer).ledger.filter(l=>l.kind==='refund').length,1);
}));
function message(text:string,actor='123',id:string=randomUUID()){
 const raw=Buffer.from(JSON.stringify({subscription:{type:'channel.chat.message',condition:{user_id:'42'}},event:{broadcaster_user_id:'123',chatter_user_id:actor,message:{text}}}));
 const stamp=new Date().toISOString(),secret=createHmac('sha256','fixture-secret').update('plot-eventsub-webhook-v1').digest('hex');
 return {raw,headers:{'twitch-eventsub-message-id':id,'twitch-eventsub-message-timestamp':stamp,'twitch-eventsub-message-type':'notification','twitch-eventsub-message-signature':'sha256='+createHmac('sha256',secret).update(id+stamp).update(raw).digest('hex')}};
}
test('signed chat events create, bet, close and resolve without Twitch predictions; duplicate events do not repeat effects',()=>fixture(async({p,bot,store,viewer})=>{
 const send=async(text:string,actor='123',id:string=randomUUID())=>{const e=message(text,actor,id);return bot.webhook(e.headers,e.raw);};
 await Promise.all([send('!plot crear ¿Gano?','123','create'),send('!plot crear ¿Gano?','123','create')]);assert.equal(p.markets().length,1);
 await send('!yes','456','bet');await send('!yes','456','bet');assert.equal(p.me(viewer).balance,9900);
 await send('!plot cerrar','456','unauthorized');assert.equal(p.markets()[0].canBet,true);
 await send('!plot cerrar');await send('!plot resolver 1');assert.equal(p.markets()[0].winnerId,'1');
 const runtime=await store.read('twitch-bot-runtime',()=>({outbox:{} as Record<string,{text:string}>}));
 assert.equal(Object.keys(runtime.outbox).filter(k=>k==='command:create').length,1);
 assert.match(runtime.outbox['command:create'].text,/100 puntos/);assert.match(runtime.outbox['command:unauthorized'].text,/dueño/);
 const bad=message('!plot cancelar');bad.headers['twitch-eventsub-message-signature']='invalid';assert.equal((await bot.webhook(bad.headers,bad.raw)).status,403);
}));

test('native betting expires on time even with no Twitch updates',()=>fixture(async({p,directory})=>{
 const {key}=await p.plotCommand('123','123',create(),'create');
 const state=JSON.parse(await readFile(join(directory,'points.json'),'utf8'));state.markets[key].prediction.createdAt=new Date(Date.now()-180000).toISOString();await writeFile(join(directory,'points.json'),JSON.stringify(state));
 const restored=new Points(directory);await restored.load();assert.equal(restored.market(key).canBet,false);assert.equal(restored.market(key).phase,'locked');
 await assert.rejects(restored.chatBet('456',key,'1','expired-bet'),/cerrada/);
 await restored.plotCommand('123','123',{kind:'resolve',option:1},'resolve');assert.equal(restored.market(key).prediction.status,'RESOLVED');
}));

const botRuntime=()=>({events:{} as Record<string,number>,cooldowns:{} as Record<string,number>,outbox:{} as Record<string,{text:string}>});
function mountProposals(bot:CloudTwitchBot,p:Points){
 const proposals=new ProposalService(p);
 bot.mountProposals({accountForTwitch:async id=>p.accountForTwitch(id),submit:async args=>{
  const proposal=await proposals.submit(args);
  return {...proposal,text:`Propuesta ${proposal.shortId} enviada al streamer; pendiente de aprobación.`};
 }});
 return proposals;
}
test('viewer help and bare !plot always reply, even during the legacy channel cooldown and without role lookups',()=>fixture(async({bot,store,requests})=>{
 await store.update('twitch-bot-runtime',botRuntime,s=>{s.cooldowns['123']=Date.now();});
 // A role lookup would fail this test instead of just returning false.
 bot.mountProposals({accountForTwitch:async()=>{throw new Error('Help must not resolve accounts');},submit:async()=>{throw new Error('Help must not submit');}});
 for(const [id,text] of [['help','!plot ayuda'],['bare','!plot'],['other-viewer','!plot ayuda']]){
  const event=message(text,'999',id);assert.equal((await bot.webhook(event.headers,event.raw)).status,204);
 }
 assert.equal(requests.length,0,'help needs neither Twitch roles nor account lookup');
 const {outbox}=await store.read('twitch-bot-runtime',botRuntime);
 for(const id of ['help','bare','other-viewer']){
  assert.match(outbox[`command:${id}`].text,/Crear o proponer: !plot crear/);
  assert.match(outbox[`command:${id}`].text,/!plot mercados/);
  assert.ok(!outbox[`command:${id}`].text.startsWith('#'));
 }
}));
test('signed viewer create registers one pending proposal while help and other commands keep answering',()=>fixture(async({p,bot,store})=>{
 const proposals=mountProposals(bot,p);
 await store.update('twitch-bot-runtime',botRuntime,s=>{s.cooldowns['123']=Date.now();});
 const event=message('!plot crear ¿Viewer propone?, Sí, No','456','viewer-create');
 await Promise.all([bot.webhook(event.headers,event.raw),bot.webhook(event.headers,event.raw)]);
 const pending=await proposals.listForChannel('123','pending');
 assert.equal(pending.length,1);assert.equal(pending[0].origin,'chat');assert.equal(pending[0].authorAccountId,p.accountForTwitch('456')?.accountId);assert.equal(p.markets().length,0);
 for(const [id,text,actor] of [['help-after','!plot ayuda','456'],['unlinked','!plot crear ¿Otra?','998'],['forbidden','!plot resolver 1','456'],['invalid','!plot crear','456']]){
  const e=message(text,actor,id);await bot.webhook(e.headers,e.raw);
 }
 const {outbox}=await store.read('twitch-bot-runtime',botRuntime);
 assert.match(outbox['command:viewer-create'].text,/Propuesta .* enviada al streamer; pendiente de aprobación/);
 assert.match(outbox['command:help-after'].text,/!plot mercados/);
 assert.match(outbox['command:unlinked'].text,/vinculá tu Twitch/);
 assert.match(outbox['command:forbidden'].text,/No tenés permisos.*dueño/);
 assert.match(outbox['command:invalid'].text,/Usá !plot crear/);
 assert.equal((await proposals.listForChannel('123')).length,1);
}));
test('identity and submission failures reply safely; expected proposal limits stay actionable',()=>fixture(async({p,bot,store})=>{
 const fail=async()=>{throw new Error('private database connection password=do-not-publish');};
 bot.mountProposals({accountForTwitch:fail,submit:fail});
 let e=message('!plot crear ¿Falla?','456','identity-error');await bot.webhook(e.headers,e.raw);
 bot.mountProposals({accountForTwitch:async()=>p.accountForTwitch('456'),submit:fail});
 e=message('!plot crear ¿Falla?','456','submission-error');await bot.webhook(e.headers,e.raw);
 bot.mountProposals({accountForTwitch:async()=>p.accountForTwitch('456'),submit:async()=>{throw new ProposalError('PROPOSAL_LIMIT','Ya tenés 3 propuestas pendientes en este canal.');}});
 e=message('!plot crear ¿Límite?','456','limit');await bot.webhook(e.headers,e.raw);
 const {outbox}=await store.read('twitch-bot-runtime',botRuntime);
 for(const id of ['identity-error','submission-error']){
  assert.match(outbox[`command:${id}`].text,/Ocurrió un error al procesar el comando/);
  assert.doesNotMatch(outbox[`command:${id}`].text,/private|password|database/);
 }
 assert.match(outbox['command:limit'].text,/Ya tenés 3 propuestas pendientes/);
}));
test('missing proposal adapter reports server failure instead of denying viewer permission',()=>fixture(async({bot,store})=>{
 const e=message('!plot crear ¿Propuesta?','456','missing-adapter');await bot.webhook(e.headers,e.raw);
 assert.match((await store.read('twitch-bot-runtime',botRuntime)).outbox['command:missing-adapter'].text,/Ocurrió un error/);
}));

test('unexpected command and bet failures use a server error reply instead of exposing exception messages',()=>fixture(async({p,bot,store})=>{
 await p.plotCommand('123','123',create(),'create-for-error');
 p.plotCommand=async()=>{throw new Error('private command database failure');};
 p.chatBet=async()=>{throw new Error('private bet database failure');};
 for(const [id,text] of [['command-error','!plot mercados'],['bet-error','!yes']]){
  const e=message(text,'456',id);assert.equal((await bot.webhook(e.headers,e.raw)).status,204);
 }
 const {outbox}=await store.read('twitch-bot-runtime',botRuntime);
 for(const key of ['command:command-error','chat:bet-error']){
  assert.match(outbox[key].text,/Ocurrió un error al procesar el comando/);
  assert.doesNotMatch(outbox[key].text,/private|database/);
 }
}));
