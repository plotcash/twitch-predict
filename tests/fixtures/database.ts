import {randomUUID} from 'node:crypto';
import {Database} from '../../src/cloud/database.js';
import {Accounts} from '../../src/cloud/accounts.js';

// Explicitly opt in to a disposable database. Never fall back to application or staging credentials.
export const testDatabaseUrl=process.env.PLOT_TEST_DATABASE_URL;
if(testDatabaseUrl&&!['127.0.0.1','localhost','[::1]'].includes(new URL(testDatabaseUrl).hostname))throw new Error('Tests require a local disposable PostgreSQL database');
export const sqlOptions={skip:!testDatabaseUrl};
export async function withDatabase<T>(work:(database:Database,accounts:Accounts)=>Promise<T>){
 const database=new Database(testDatabaseUrl!,`test-${randomUUID()}`,{env:{}});
 await database.migrate();
 try{return await work(database,new Accounts(database));}finally{
  try{const tables=await database.query<{table_name:string}>("SELECT table_name FROM information_schema.columns WHERE table_schema='plot_private' AND column_name='namespace'");
  await database.transaction(async()=>{
   await database.query('DELETE FROM plot_private.accounts WHERE namespace=$1',[database.namespace]);
   for(const {table_name} of tables.rows)if(/^[a-z_]+$/.test(table_name))await database.query(`DELETE FROM plot_private.${table_name} WHERE namespace=$1`,[database.namespace]);
  });
  }finally{await database.close();}
 }
}
