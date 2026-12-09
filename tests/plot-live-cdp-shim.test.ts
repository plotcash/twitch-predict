import {test} from 'node:test';
import assert from 'node:assert/strict';
import type {AddressInfo} from 'node:net';
import {WebSocket,WebSocketServer} from 'ws';
import {closeShims,isDefaultDownloadBehavior,shimCdp} from './live/cdp-shim.js';

test('answers only setDownloadBehavior on the default context',()=>{
 assert.equal(isDefaultDownloadBehavior({id:1,method:'Browser.setDownloadBehavior',params:{behavior:'allowAndName',downloadPath:'/tmp'}}),true);
 assert.equal(isDefaultDownloadBehavior({id:2,method:'Browser.setDownloadBehavior',params:{behavior:'deny',browserContextId:'ABC'}}),false);
 assert.equal(isDefaultDownloadBehavior({id:3,method:'Browser.getVersion'}),false);
 assert.equal(isDefaultDownloadBehavior({method:'Browser.setDownloadBehavior'}),false);
 assert.equal(isDefaultDownloadBehavior(null),false);
});

test('proxies a ws:// browser endpoint that serves no /json/version',async()=>{
 const upstream=new WebSocketServer({port:0,host:'127.0.0.1'});
 await new Promise(resolve=>upstream.once('listening',resolve));
 upstream.on('connection',socket=>socket.on('message',data=>socket.send(data.toString())));
 const endpoint=`ws://127.0.0.1:${(upstream.address() as AddressInfo).port}/devtools/browser/abc`;
 try{
  const shim=await shimCdp(endpoint);
  const version=await (await fetch(`${shim}/json/version`)).json() as {webSocketDebuggerUrl:string};
  const client=new WebSocket(version.webSocketDebuggerUrl);
  const echoed=new Promise<string>(resolve=>client.once('message',data=>resolve(data.toString())));
  client.once('open',()=>client.send(JSON.stringify({id:7,method:'Browser.getVersion'})));
  assert.deepEqual(JSON.parse(await echoed),{id:7,method:'Browser.getVersion'});
  client.close();
 }finally{await closeShims();await new Promise(resolve=>upstream.close(resolve));}
});
