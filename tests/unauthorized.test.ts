import {test} from 'node:test';
import assert from 'node:assert/strict';
import {plotTransport} from '../src/plot/plot-account-client.js';
import {onUnauthorized} from '../src/plot/unauthorized.js';

const answering=(status:number)=>plotTransport('https://plot.test',async()=>'token',async()=>Response.json({error:'no'},{status}));

test('a 401 from an authenticated PLOT request tells every listener, a 500 does not',async t=>{
 const heard:string[]=[];
 const stops=[onUnauthorized(()=>heard.push('first')),onUnauthorized(()=>{throw new Error('a broken listener');}),onUnauthorized(()=>heard.push('third'))];
 t.after(()=>stops.forEach(stop=>stop()));

 await assert.rejects(answering(500).request('/api/plot/v1/account',{method:'GET'}),/\(500\)/);
 assert.deepEqual(heard,[]);

 await assert.rejects(answering(401).request('/api/plot/v1/account',{method:'GET'}),/\(401\)/);
 assert.deepEqual(heard,['first','third'],'a listener that throws does not stop the others');

 stops[0]!();
 await assert.rejects(answering(401).request('/api/plot/v1/account',{method:'GET'}));
 assert.deepEqual(heard,['first','third','third'],'a stopped listener hears nothing more');
});
