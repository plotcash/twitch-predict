import {test} from 'node:test';
import assert from 'node:assert/strict';
import {closedMessage} from '../src/ui/lib/other-devices.js';

test('the profile tells how many other devices were signed out',()=>{
 assert.equal(closedMessage(0),'No other devices were signed in.');
 assert.equal(closedMessage(1),'Signed out 1 other device.');
 assert.equal(closedMessage(2),'Signed out 2 other devices.');
 assert.equal(closedMessage(5),'Signed out 5 other devices.');
});
