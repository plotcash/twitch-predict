import {test} from 'node:test';
import assert from 'node:assert/strict';
import {Accounts} from '../src/cloud/accounts.js';
import {withDatabase,sqlOptions} from './fixtures/database.js';
import {grantStreamer} from './fixtures/streamer-role.js';
const twitch=(id:string)=>({id,login:`channel_${id}`,displayName:'Viewer',linkedAt:new Date().toISOString()});

test('concurrent Twitch logins share one account, persist hashed sessions and isolate namespaces',sqlOptions,()=>withDatabase(async(db,accounts)=>{
 const second=new Accounts(db);
 const logins=await Promise.all(Array.from({length:6},(_,i)=>(i%2?accounts:second).loginWithTwitch(twitch('123'))));
 assert.equal(new Set(logins.map(x=>x.account.id)).size,1);assert.equal(new Set(logins.map(x=>x.token)).size,6);
 const stored=await db.query('SELECT token_hash FROM plot_private.account_sessions WHERE namespace=$1',[db.namespace]);
 for(const login of logins){assert.equal((await second.me(login.token)).twitch?.id,'123');assert.ok(!JSON.stringify(stored.rows).includes(login.token));}
 await assert.rejects(accounts.me('old-document-token'));
 assert.equal((await db.query('SELECT * FROM plot_private.identity_roles WHERE namespace=$1',[db.namespace])).rowCount,0);
}));

test('linking never merges accounts; unlink cannot remove the last login or leave chat active',sqlOptions,()=>withDatabase(async(_db,accounts)=>{
 const first=await accounts.loginWithTwitch(twitch('777'));
 await assert.rejects(accounts.unlinkTwitch(first.token),/only sign-in/);
 const linked=await accounts.walletLogin('wallet-a',first.token);assert.equal(linked.account.id,first.account.id);
 const other=await accounts.walletLogin('wallet-b');await assert.rejects(accounts.linkTwitch(other.token,twitch('777')),/another account/);
 await assert.rejects(accounts.linkTwitch(first.token,twitch('888')),/Disconnect/);
 await grantStreamer(accounts,first.token);await accounts.setBotEnabled(first.token,true);assert.equal((await accounts.enabledBotChannels()).length,1);
 await accounts.unlinkTwitch(first.token);assert.equal((await accounts.enabledBotChannels()).length,0);
 await accounts.linkTwitch(other.token,twitch('777'));assert.equal((await accounts.me(other.token)).isStreamer,false);
 assert.equal((await accounts.me(first.token)).wallet,'wallet-a');
}));

test('streamer permissions and shared follows are explicit SQL state and survive repository restart',sqlOptions,()=>withDatabase(async(db,accounts)=>{
 const login=await accounts.loginWithTwitch(twitch('123'));
 assert.deepEqual(await accounts.channels(),[]);await grantStreamer(accounts,login.token);
 await Promise.all([accounts.watch('NEW_CHANNEL'),accounts.watch('new_channel')]);
 const restored=new Accounts(db);assert.deepEqual(await restored.channels(),['channel_123','new_channel']);
 assert.deepEqual(await restored.streamerChannel('123'),{id:'123',login:'channel_123'});
 await db.query('DELETE FROM plot_private.identity_roles WHERE namespace=$1',[db.namespace]);assert.equal(await restored.streamerChannel('123'),undefined);
}));

test('concurrent unlink operations preserve a login identity',sqlOptions,()=>withDatabase(async(_db,accounts)=>{
 const login=await accounts.loginWithTwitch(twitch('123'));
 await accounts.linkGoogle(login.token,{id:'google1',displayName:'Viewer',linkedAt:new Date().toISOString()});
 const result=await Promise.allSettled([accounts.unlinkGoogle(login.token),accounts.unlinkTwitch(login.token)]);
 assert.equal(result.filter(x=>x.status==='fulfilled').length,1);
 const profile=await accounts.me(login.token);assert.ok(profile.twitch||profile.google);
}));
