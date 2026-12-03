import {test} from 'node:test';
import assert from 'node:assert/strict';
import {poll} from '../src/ui/lib/poll.js';

test('polling waits between runs, pauses in a hidden tab and resumes at once',async t=>{
 const page=Object.assign(new EventTarget(),{hidden:false});
 (globalThis as {document?:unknown}).document=page;t.after(()=>{delete (globalThis as {document?:unknown}).document;});
 t.mock.timers.enable({apis:['setTimeout']});
 const settle=async()=>{for(let i=0;i<5;i++)await Promise.resolve();};
 const show=(visible:boolean)=>{page.hidden=!visible;page.dispatchEvent(new Event('visibilitychange'));};
 let runs=0;const stop=poll(async()=>{if(++runs===1)throw new Error('one failed run does not stop it');},()=>1000);
 await settle();assert.equal(runs,1);
 t.mock.timers.tick(999);await settle();assert.equal(runs,1);
 t.mock.timers.tick(1);await settle();assert.equal(runs,2);
 show(false);t.mock.timers.tick(60_000);await settle();assert.equal(runs,2);
 show(true);await settle();assert.equal(runs,3);
 show(false);show(true);await settle();assert.equal(runs,3,'a quick switch does not add runs');
 t.mock.timers.tick(1000);await settle();assert.equal(runs,4);
 stop();t.mock.timers.tick(60_000);show(true);await settle();assert.equal(runs,4);
});
