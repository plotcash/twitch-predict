import {createServer,type Server} from 'node:http';
import type {AddressInfo} from 'node:net';
import {WebSocket,WebSocketServer} from 'ws';

// Chrome 158 answers Browser.setDownloadBehavior on the default context with "Browser context management is not supported",
// and Playwright's connectOverCDP sends exactly that while connecting, so it fails against a real Chrome profile.
// This proxy forwards every CDP message and answers only that call with an empty result.

/** True for the call Chrome 158 rejects: Browser.setDownloadBehavior without a browserContextId. */
export function isDefaultDownloadBehavior(message:unknown):message is {id:number}{
 if(!message||typeof message!=='object')return false;
 const m=message as {id?:unknown;method?:unknown;params?:{browserContextId?:unknown}};
 return typeof m.id==='number'&&m.method==='Browser.setDownloadBehavior'&&!m.params?.browserContextId;
}

const shims:Server[]=[];

/** Starts a local proxy for `cdp` and returns its http:// endpoint for connectOverCDP. `cdp` is http://host:port, or the browser's
 * ws:// endpoint for a browser that serves no /json/version (Aside: port and path in its DevToolsActivePort file). */
export async function shimCdp(cdp:string):Promise<string>{
 const version:{webSocketDebuggerUrl?:string}=/^wss?:\/\//.test(cdp)?{webSocketDebuggerUrl:cdp}:await (await fetch(`${cdp.replace(/\/$/,'')}/json/version`)).json() as {webSocketDebuggerUrl?:string};
 const upstreamUrl=version.webSocketDebuggerUrl;
 if(!upstreamUrl)throw new Error(`${cdp} does not expose a browser websocket`);
 const server=createServer((req,res)=>{
  if(req.url?.startsWith('/json/version')){
   const {port}=server.address() as AddressInfo;
   res.setHeader('content-type','application/json');
   res.end(JSON.stringify({...version,webSocketDebuggerUrl:`ws://127.0.0.1:${port}/devtools/browser`}));
  }else{res.statusCode=404;res.end();}
 });
 const wss=new WebSocketServer({server});
 wss.on('connection',client=>{
  const upstream=new WebSocket(upstreamUrl,{perMessageDeflate:false,maxPayload:256*1024*1024});
  const queued:string[]=[];
  upstream.on('open',()=>{for(const m of queued.splice(0))upstream.send(m);});
  upstream.on('message',data=>client.send(data.toString()));
  client.on('message',data=>{
   const text=data.toString();
   let parsed:unknown;try{parsed=JSON.parse(text);}catch{parsed=null;}
   if(isDefaultDownloadBehavior(parsed)){client.send(JSON.stringify({id:parsed.id,result:{}}));return;}
   if(upstream.readyState===WebSocket.OPEN)upstream.send(text);else queued.push(text);
  });
  const close=()=>{client.close();upstream.close();};
  upstream.on('close',close);upstream.on('error',close);client.on('close',close);client.on('error',close);
 });
 await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));
 shims.push(server);
 return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

/** Stops every proxy, for closeBrowsers. */
export async function closeShims(){
 await Promise.all(shims.splice(0).map(server=>new Promise<void>(resolve=>{server.closeAllConnections();server.close(()=>resolve());})));
}
