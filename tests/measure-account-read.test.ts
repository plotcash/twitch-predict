import {test} from 'node:test';
import assert from 'node:assert/strict';
import {COLUMNS,measure} from '../scripts/measure-account-read.js';
import {sqlOptions,testDatabaseUrl} from './fixtures/database.js';

test('the account read measurement reports latency, SQL and RPC per request',sqlOptions,async()=>{
 const table=await measure({markets:[20],positions:2,rpcMs:[0],runs:2},testDatabaseUrl);
 const [header,separator,...rows]=table.split('\n'),cells=(line:string)=>line.split('|').slice(1,-1).map(cell=>cell.trim());
 assert.deepEqual(cells(header),COLUMNS);
 assert.equal(cells(separator).length,COLUMNS.length);
 assert.equal(rows.length,1,'one row per (markets, rpc ms)');
 const row=cells(rows[0]);
 assert.equal(row.length,COLUMNS.length);
 assert.deepEqual(row.slice(0,2),['20','0']);
 for(const value of row.slice(2))assert.match(value,/^\d+\.\d$/);
 assert.ok(Number(row[5])>=1,'the session is read with SQL');
});
