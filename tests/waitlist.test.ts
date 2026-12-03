import {test} from 'node:test';
import assert from 'node:assert/strict';
import {Waitlist} from '../src/waitlist.js';
import {withDatabase,sqlOptions} from './fixtures/database.js';
test('SQL waitlist normalizes and deduplicates concurrent requests across repository instances',sqlOptions,()=>withDatabase(async db=>{
 const list=new Waitlist(db),other=new Waitlist(db);
 await Promise.all([list.join(' Viewer@Example.com '),other.join('viewer@example.com'),list.join('other@example.com')]);
 assert.deepEqual((await db.query('SELECT email FROM plot_private.waitlist WHERE namespace=$1 ORDER BY email',[db.namespace])).rows,[{email:'other@example.com'},{email:'viewer@example.com'}]);
 for(const email of [undefined,null,'not an email','a'.repeat(255)+'@example.com'])await assert.rejects(list.join(email));
 await assert.rejects(db.transaction(async()=>{await list.join('rollback@example.com');throw new Error('rollback');}));
 assert.equal((await db.query('SELECT 1 FROM plot_private.waitlist WHERE namespace=$1',[db.namespace])).rowCount,2);
}));
