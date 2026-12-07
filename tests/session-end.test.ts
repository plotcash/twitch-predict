import {test} from 'node:test';
import assert from 'node:assert/strict';
import {SESSION_ENDED_NOTICE,endProviderSession,sessionEnded} from '../src/ui/lib/session-end.js';

const unauthorized=Object.assign(new Error('Invalid session. Sign in again.'),{status:401});

test('a 401 on the token that was sent means the session ended',()=>{
 assert.equal(SESSION_ENDED_NOTICE,'Your session ended. Sign in again.');
 assert.equal(sessionEnded('t',unauthorized,null),true);
 assert.equal(sessionEnded('t',unauthorized,'t'),true);
 assert.equal(sessionEnded(null,unauthorized,null),false);
 assert.equal(sessionEnded('t',unauthorized,'otro'),false);
 assert.equal(sessionEnded('t',Object.assign(new Error('Server error'),{status:500}),null),false);
 assert.equal(sessionEnded('t',new TypeError('Failed to fetch'),null),false);
});

test('ending the provider session calls logout once and never throws',async()=>{
 let calls=0;
 await endProviderSession(async()=>{calls++;});
 assert.equal(calls,1);
 await assert.doesNotReject(endProviderSession(()=>Promise.reject(new Error('offline'))));
 await assert.doesNotReject(endProviderSession(()=>{throw new Error('not loaded');}));
});
