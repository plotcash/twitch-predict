import {test} from 'node:test';
import assert from 'node:assert/strict';
import {unlinkedByteMarkets} from '../src/markets/byte/unlinked.js';
import {sqlOptions,withDatabase} from './fixtures/database.js';

const MINUTE=60_000,HOUR=60*MINUTE;

test('unlinked Byte markets: last 24 h, no pm_, with their state and last failure',sqlOptions,()=>withDatabase(async database=>{
  const insert=async(prediction:string,o:{ageMs:number;pm?:string;provider?:string;settled?:boolean;signature?:string|null;failure?:object}={ageMs:HOUR})=>{
    const closes=new Date(Date.now()+HOUR);
    await database.query(`INSERT INTO plot_private.plot_twitch_markets(namespace,broadcaster,prediction,wallet,outcomes,closes_at,timeout_at,title,provider_id,provider_market_id,broadcaster_login,created_at,chain_settled_at)
      VALUES($1,'b1',$2,'wallet','["o1","o2"]',$3,$4,$2,$5,$6,'raidergo',$7,$8)`,
    [database.namespace,prediction,closes,new Date(closes.getTime()+HOUR),o.provider??'byte-usdc-devnet',o.pm??null,new Date(Date.now()-o.ageMs),o.settled?new Date():null]);
    if(o.signature!==undefined||o.failure)await database.query(`INSERT INTO plot_private.plot_chain_commands(namespace,broadcaster,prediction,operation,decision,signature,sent_at,failure)
      VALUES($1,'b1',$2,'create','create',$3,now(),$4::jsonb)`,[database.namespace,prediction,o.signature??null,o.failure?JSON.stringify(o.failure):null]);
  };
  await insert('retrying',{ageMs:30*MINUTE,signature:null,failure:{reason:'rejected',status:429}});
  await insert('fresh-failure',{ageMs:10_000,signature:null,failure:{reason:'config',status:503}});
  await insert('ambiguous',{ageMs:40*MINUTE,signature:'ambiguous:abc'});
  await insert('mismatch',{ageMs:50*MINUTE,signature:'rejected:pm_x'});
  await insert('canceled',{ageMs:2*HOUR,settled:true,signature:null,failure:{reason:'window',status:422}});
  await insert('waiting',{ageMs:5*MINUTE});
  await insert('just-created',{ageMs:30_000});
  await insert('linked',{ageMs:HOUR,pm:'pm_linked',signature:'pm_linked'});
  await insert('old',{ageMs:25*HOUR,signature:null,failure:{reason:'rejected',status:429}});
  await insert('solana',{ageMs:HOUR,provider:'solana-devnet'});
  const markets=await unlinkedByteMarkets(database);
  assert.deepEqual(markets.map(m=>[m.title,m.state,m.failure]),[
    ['fresh-failure','retrying',{reason:'config',status:503}],
    ['waiting','retrying',null],
    ['retrying','retrying',{reason:'rejected',status:429}],
    ['ambiguous','ambiguous',null],
    ['mismatch','mismatch',null],
    ['canceled','canceled',{reason:'window',status:422}],
  ]);
  assert.ok(markets.every(m=>m.channel==='raidergo'&&!Number.isNaN(Date.parse(m.closesAt))));
}));
