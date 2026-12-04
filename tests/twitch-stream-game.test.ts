import {test} from 'node:test';
import assert from 'node:assert/strict';
import {TwitchStream} from '../src/twitch-stream.js';

const channel={id:'123',login:'streamer'};
const stream=(user:unknown)=>new TwitchStream(async()=>Response.json({data:{user}}));
test('a market takes the category the channel is live in',async()=>{
 assert.deepEqual(await stream({id:'123',stream:{game:{id:'21779',name:'League of Legends'}}}).game(channel),{id:'21779',name:'League of Legends'});
});
test('an unknown category never blocks creating a market',async()=>{
 assert.equal(await stream({id:'123',stream:null}).game(channel),null);
 assert.equal(await stream({id:'123',stream:{game:null}}).game(channel),null);
 assert.equal(await stream({id:'999',stream:{game:{id:'21779',name:'League of Legends'}}}).game(channel),null);
 assert.equal(await new TwitchStream(async()=>{throw new Error('down');}).game(channel),null);
 assert.equal(await new TwitchStream(()=>new Promise(()=>{})).game(channel,10),null);
});
