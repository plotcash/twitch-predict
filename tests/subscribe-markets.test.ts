import {test,type TestContext} from 'node:test';
import assert from 'node:assert/strict';
import {subscribeMarkets,type EventSourceLike} from '../src/ui/lib/subscribe-markets.js';
import type {PlotReadMarket} from '../src/plot/plot-read-client.js';

const market=(id:string,yes='60'):PlotReadMarket=>({id,broadcasterId:'chan',broadcasterLogin:'chan',broadcasterName:null,predictionId:id,marketIdentity:'5'.repeat(64),title:'Who wins?',gameId:null,gameName:null,options:[{id:'yes',label:'Yes',optionIndex:0,stake:yes},{id:'no',label:'No',optionIndex:1,stake:'40'}],twitchStatus:'open',chainStatus:'open',winnerId:null,treasuryBps:200,streamerBps:200,streamerFee:null,treasuryFee:null,closesAt:'2100-01-01T00:00:00Z',timeoutAt:'2100-01-02T00:00:00Z',match:null});

/** A fake page, EventSource and feed: the test sends events and errors and counts what was opened and fetched. */
function setup(t:TestContext,o:{hidden?:boolean;fetchMarkets?:()=>Promise<PlotReadMarket[]>}={}){
 const page=Object.assign(new EventTarget(),{hidden:!!o.hidden});
 (globalThis as {document?:unknown}).document=page;
 t.mock.timers.enable({apis:['setTimeout']});
 const sources:(EventSourceLike&{url:string;closed:boolean;emit(type:'markets'|'error',data?:string):void})[]=[];
 const seen:string[][]=[];let fetches=0,errors=0;
 const stop=subscribeMarkets(markets=>seen.push(markets.map(m=>`${m.id}:${m.options[0].stake}`)),{
  base:'https://plot.example',
  fetchMarkets:async()=>{fetches++;return o.fetchMarkets?o.fetchMarkets():[market('polled')];},
  onError:()=>{errors++;},
  eventSource:url=>{
   const listeners:Record<string,((event:MessageEvent)=>void)[]>={};
   const source={url,closed:false,readyState:0,
    addEventListener:(type:string,listener:(event:MessageEvent)=>void)=>{(listeners[type]??=[]).push(listener);},
    close(){source.closed=true;source.readyState=2;},
    emit(type:'markets'|'error',data?:string){if(type==='markets')source.readyState=1;for(const listener of listeners[type]??[])listener({data} as MessageEvent);}};
   sources.push(source);return source;
  },
 });
 // Stopped before the fake page goes away.
 t.after(()=>{stop();delete (globalThis as {document?:unknown}).document;});
 const settle=async()=>{for(let i=0;i<5;i++)await Promise.resolve();};
 const show=(visible:boolean)=>{page.hidden=!visible;page.dispatchEvent(new Event('visibilitychange'));};
 return {sources,seen,fetches:()=>fetches,errors:()=>errors,stop,settle,show,tick:(ms:number)=>t.mock.timers.tick(ms)};
}
const body=(...markets:PlotReadMarket[])=>JSON.stringify({markets});

test('a visible tab opens the stream and gets every valid event, ignoring invalid ones',async t=>{
 const s=setup(t);
 assert.equal(s.sources.length,1);assert.equal(s.sources[0].url,'https://plot.example/api/plot/v1/markets/stream');
 s.sources[0].emit('markets',body(market('a')));
 s.sources[0].emit('markets','not json');
 s.sources[0].emit('markets',JSON.stringify({markets:[{id:'broken'}]}));
 s.sources[0].emit('markets',body(market('a','70')));
 assert.deepEqual(s.seen,[['a:60'],['a:70']]);
 // Events keep the stream: no polling, however long.
 s.tick(60_000);await s.settle();assert.equal(s.fetches(),0);assert.equal(s.sources.length,1);
});

test('without a first event in 5 s it polls every 10 s',async t=>{
 const s=setup(t);
 s.tick(4999);await s.settle();assert.equal(s.fetches(),0);
 s.tick(1);await s.settle();
 assert.equal(s.sources[0].closed,true);assert.equal(s.fetches(),1);assert.deepEqual(s.seen,[['polled:60']]);
 s.tick(10_000);await s.settle();assert.equal(s.fetches(),2);
 // An event from the closed stream changes nothing.
 s.sources[0].emit('markets',body(market('late')));assert.equal(s.seen.length,2);
});

test('a refused stream (429 or not an event stream) falls back to polling at once',async t=>{
 const s=setup(t);
 s.sources[0].readyState=2;s.sources[0].emit('error');await s.settle();
 assert.equal(s.fetches(),1);assert.equal(s.sources[0].closed,true);
});

test('three errors in a row fall back; a valid event in between resets the count',async t=>{
 const s=setup(t);
 const source=s.sources[0];
 source.emit('error');source.emit('error');
 source.emit('markets',body(market('a')));
 source.emit('error');source.emit('error');await s.settle();
 assert.equal(s.fetches(),0);assert.equal(source.closed,false);
 source.readyState=0;source.emit('error');await s.settle();
 assert.equal(s.fetches(),1);assert.equal(source.closed,true);
});

test('a hidden tab neither streams nor polls, and a visible one starts again with the stream',async t=>{
 const s=setup(t);
 s.tick(5000);await s.settle();assert.equal(s.fetches(),1);
 s.show(false);
 s.tick(120_000);await s.settle();assert.equal(s.fetches(),1);assert.equal(s.sources.length,1);
 s.show(true);
 assert.equal(s.sources.length,2);assert.equal(s.fetches(),1);
 s.sources[1].emit('markets',body(market('a')));
 s.show(false);assert.equal(s.sources[1].closed,true);
});

test('a tab that starts hidden opens nothing until it is shown',async t=>{
 const s=setup(t,{hidden:true});
 s.tick(60_000);await s.settle();
 assert.equal(s.sources.length,0);assert.equal(s.fetches(),0);
 s.show(true);assert.equal(s.sources.length,1);
});

test('stop closes the stream, the polling and the visibility listener',async t=>{
 const s=setup(t);
 s.stop();
 assert.equal(s.sources[0].closed,true);
 s.tick(60_000);s.show(false);s.show(true);await s.settle();
 assert.equal(s.sources.length,1);assert.equal(s.fetches(),0);
});

test('stop also ends the polling',async t=>{
 const s=setup(t);
 s.tick(5000);await s.settle();assert.equal(s.fetches(),1);
 s.stop();s.tick(60_000);await s.settle();assert.equal(s.fetches(),1);
});

test('from polling it retries the stream every 30 s, and a failed retry keeps one poll every 10 s',async t=>{
 const s=setup(t);
 s.sources[0].readyState=2;s.sources[0].emit('error');await s.settle();
 assert.equal(s.fetches(),1);
 for(let i=0;i<2;i++){s.tick(10_000);await s.settle();}
 assert.equal(s.sources.length,1);assert.equal(s.fetches(),3);
 s.tick(10_000);await s.settle();
 assert.equal(s.sources.length,2);assert.equal(s.sources[1].url,s.sources[0].url);assert.equal(s.fetches(),4);
 // Refused again (a 502 during a deploy): it keeps polling at the same pace, without an extra read.
 s.sources[1].readyState=2;s.sources[1].emit('error');await s.settle();
 assert.equal(s.sources[1].closed,true);assert.equal(s.fetches(),4);
 for(let i=0;i<3;i++){s.tick(10_000);await s.settle();}
 assert.equal(s.fetches(),7);assert.equal(s.sources.length,3);
 // A retry that sends nothing within 5 s is dropped the same way.
 s.tick(5000);await s.settle();
 assert.equal(s.sources[2].closed,true);assert.equal(s.fetches(),7);
 s.tick(5000);await s.settle();assert.equal(s.fetches(),8);
});

test('a retried stream that sends an event takes over from the polling',async t=>{
 const s=setup(t);
 s.tick(5000);await s.settle();assert.equal(s.fetches(),1);
 for(let i=0;i<3;i++){s.tick(10_000);await s.settle();}
 assert.equal(s.sources.length,2);assert.equal(s.fetches(),4);
 s.sources[1].emit('markets',body(market('a')));
 assert.deepEqual(s.seen.at(-1),['a:60']);
 s.tick(120_000);await s.settle();
 assert.equal(s.fetches(),4);assert.equal(s.sources.length,2);assert.equal(s.sources[1].closed,false);
});

test('a poll still in flight when the stream takes over neither reports its markets nor its error',async t=>{
 const pending:{resolve(markets:PlotReadMarket[]):void;reject(error:Error):void}[]=[];
 const s=setup(t,{fetchMarkets:()=>new Promise((resolve,reject)=>{pending.push({resolve,reject});})});
 s.sources[0].readyState=2;s.sources[0].emit('error');await s.settle();
 assert.equal(s.fetches(),1);
 // The read hangs past the 30 s retry, and the retried stream sends fresher markets meanwhile.
 s.tick(30_000);await s.settle();
 assert.equal(s.sources.length,2);
 s.sources[1].emit('markets',body(market('a','70')));
 pending[0].resolve([market('a','60')]);await s.settle();
 assert.deepEqual(s.seen,[['a:70']]);
 // Same for a failed read: the stream is current, so there is nothing to report.
 s.sources[1].readyState=2;s.sources[1].emit('error');await s.settle();
 assert.equal(s.fetches(),2);
 s.tick(30_000);await s.settle();
 s.sources[2].emit('markets',body(market('a','80')));
 pending[1].reject(new Error('offline'));await s.settle();
 assert.deepEqual(s.seen,[['a:70'],['a:80']]);assert.equal(s.errors(),0);
});
