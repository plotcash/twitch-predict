import {createServer,type IncomingMessage} from 'node:http';
import {readFileSync} from 'node:fs';
import {execFileSync} from 'node:child_process';
import {homedir} from 'node:os';
import {join} from 'node:path';
import WebSocket,{WebSocketServer} from 'ws';
type RawData=WebSocket.Data;

// Holds one approved DevTools connection per browser and lends it to one client at a time.
// Chrome and Dia ask "Allow debugging connection?" for every new connection; through the relay you approve once
// per browser (until it restarts) and the live suite can run as many times as it needs.
//
//   npm run cdp:relay                      # Dia on :9401 (streamer), Chrome on :9402 (viewer)
//   PLOT_STREAMER_CDP=http://127.0.0.1:9401 PLOT_VIEWER_CDP=http://127.0.0.1:9402 npm run test:live
//
// Override with RELAY_BROWSERS="name=port=DevToolsActivePort-file-or-ws-url,..."; the relay listens on 127.0.0.1 only.

type Browser={name:string,port:number,source:string};
const support=join(homedir(),'Library','Application Support');
const defaults:Browser[]=[
 {name:'Dia',port:9401,source:join(support,'Dia','User Data','DevToolsActivePort')},
 {name:'Google Chrome',port:9402,source:join(support,'Google','Chrome','DevToolsActivePort')},
];
const browsers=process.env.RELAY_BROWSERS?process.env.RELAY_BROWSERS.split(',').map(entry=>{const [name,port,source]=entry.split('=');return {name,port:Number(port),source};}):defaults;

function upstreamUrl(source:string){
 if(source.startsWith('ws://'))return source;
 const [port,path]=readFileSync(source,'utf8').trim().split('\n');
 return `ws://127.0.0.1:${port}${path}`;
}

type Message={id?:number,method?:string,sessionId?:string,params?:{sessionId?:string,targetInfo?:{type?:string}}};

function relay({name,port,source}:Browser){
 let upstream:WebSocket|null=null,ready:Promise<WebSocket>|null=null,client:WebSocket|null=null;
 let nextId=1_000_000;
 const pending=new Map<number,number>();
 const sessions=new Set<string>();
 const log=(text:string)=>console.log(`[${name} :${port}] ${text}`);

 const connect=()=>ready??=new Promise<WebSocket>((resolve,reject)=>{
  const url=upstreamUrl(source);
  log(`connecting to ${url}: approve "Allow debugging connection?" in ${name}`);
  // Bring the browser forward so its approval prompt is not hidden behind other windows.
  if(process.platform==='darwin')try{execFileSync('osascript',['-e',`tell application "${name.replace(/"/g,'')}" to activate`],{stdio:'ignore'});}catch{/* Not an app name; the prompt still shows in the browser. */}
  const ws=new WebSocket(url,{perMessageDeflate:false,maxPayload:256*1024*1024});
  ws.once('open',()=>{upstream=ws;log('connected; it stays open for every run');resolve(ws);});
  ws.once('error',error=>{ready=null;reject(error);});
  ws.on('close',()=>{log('browser connection closed; the next client reconnects');upstream=null;ready=null;sessions.clear();pending.clear();client?.close(1011,'browser disconnected');});
  ws.on('message',(data:RawData)=>{
   const message=JSON.parse(data.toString()) as Message;
   if(message.method==='Target.attachedToTarget'&&message.params?.sessionId)sessions.add(message.params.sessionId);
   if(message.method==='Target.detachedFromTarget'&&message.params?.sessionId)sessions.delete(message.params.sessionId);
   if(message.id!==undefined){
    const original=pending.get(message.id);
    if(original===undefined)return; // A reply to the relay's own cleanup or to a client that already left.
    pending.delete(message.id);
    client?.send(JSON.stringify({...message,id:original}));
    return;
   }
   client?.send(data.toString());
  });
 });

 const send=(ws:WebSocket,message:Message)=>ws.send(JSON.stringify({...message,id:nextId++}));

 // Undo what a CDP client leaves behind, so the next one starts from a clean browser connection.
 const release=()=>{
  pending.clear();
  if(!upstream)return;
  for(const sessionId of sessions)send(upstream,{method:'Target.detachFromTarget',params:{sessionId}});
  sessions.clear();
  send(upstream,{method:'Target.setAutoAttach',params:{autoAttach:false,waitForDebuggerOnStart:false,flatten:true} as Message['params']});
  send(upstream,{method:'Target.setDiscoverTargets',params:{discover:false} as Message['params']});
 };

 const server=createServer((request,response)=>{
  if(request.url?.startsWith('/json/version')){
   response.setHeader('content-type','application/json');
   response.end(JSON.stringify({Browser:name,webSocketDebuggerUrl:`ws://127.0.0.1:${port}/devtools/browser/relay`}));
   return;
  }
  response.statusCode=404;response.end();
 });
 const wss=new WebSocketServer({noServer:true,perMessageDeflate:false,maxPayload:256*1024*1024});
 server.on('upgrade',(request:IncomingMessage,socket,head)=>{
  if(client){socket.end('HTTP/1.1 409 Conflict\r\n\r\n');return;}
  connect().then(()=>wss.handleUpgrade(request,socket as import('node:net').Socket,head,(ws:WebSocket)=>{
   client=ws;log('client attached');
   ws.on('message',(data:RawData)=>{
    if(!upstream)return;
    const message=JSON.parse(data.toString()) as Message;
    if(message.id===undefined)return;
    const id=nextId++;pending.set(id,message.id);
    upstream.send(JSON.stringify({...message,id}));
   });
   ws.on('close',()=>{if(client===ws){client=null;release();log('client detached');}});
  }),(error:Error)=>{log(`cannot reach the browser: ${error.message}`);socket.end('HTTP/1.1 502 Bad Gateway\r\n\r\n');});
 });
 server.listen(port,'127.0.0.1',()=>{log('listening');void connect().catch(()=>{});});
}

for(const browser of browsers)relay(browser);
