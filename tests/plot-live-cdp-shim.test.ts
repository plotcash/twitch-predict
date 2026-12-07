import {test} from 'node:test';
import assert from 'node:assert/strict';
import {isDefaultDownloadBehavior} from './live/cdp-shim.js';

test('answers only setDownloadBehavior on the default context',()=>{
 assert.equal(isDefaultDownloadBehavior({id:1,method:'Browser.setDownloadBehavior',params:{behavior:'allowAndName',downloadPath:'/tmp'}}),true);
 assert.equal(isDefaultDownloadBehavior({id:2,method:'Browser.setDownloadBehavior',params:{behavior:'deny',browserContextId:'ABC'}}),false);
 assert.equal(isDefaultDownloadBehavior({id:3,method:'Browser.getVersion'}),false);
 assert.equal(isDefaultDownloadBehavior({method:'Browser.setDownloadBehavior'}),false);
 assert.equal(isDefaultDownloadBehavior(null),false);
});
