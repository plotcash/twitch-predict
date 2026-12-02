import {test} from 'node:test';
import assert from 'node:assert/strict';
import {ServiceIntentClient} from '../src/markets/client.js';
test('external execution persists one request and reconciles without a chain signer',async()=>{
 const values=new Map<string,string>(),calls:string[]=[];
 const store={getItem:async(k:string)=>values.get(k)??null,setItem:async(k:string,v:string)=>{values.set(k,v);}};
 const transport={request:async(path:string)=>{calls.push(path);return {id:'external-1',mode:'server',status:path.endsWith('/submit')?'pending':path.endsWith('/external-1')?'confirmed':'prepared'};}};
 const config={id:'external',network:'test',asset:{id:'test',symbol:'TEST',decimals:0},execution:'server' as const};
 const client=new ServiceIntentClient(transport,store,'wallet',config);
 await client.start('request-1',{wallet:'wallet',operation:'claim',parameters:{marketIdentity:'external-market'}});
 await client.signAndSubmit();await new ServiceIntentClient(transport,store,'wallet',config).reconcile();
 assert.equal((await client.state())?.stage,'confirmed');assert.deepEqual(calls,['/api/plot/v1/actions','/api/plot/v1/actions/external-1/submit','/api/plot/v1/actions/external-1']);
});
