import {readFileSync,readdirSync} from 'node:fs';
import {AsyncLocalStorage} from 'node:async_hooks';
import {Pool,type PoolClient,type PoolConfig,type QueryResultRow} from 'pg';

function poolConfig(url:string,namespace:string,max:number,env:NodeJS.ProcessEnv):PoolConfig{
 const parsed=new URL(url);if(!['postgres:','postgresql:'].includes(parsed.protocol))throw new Error('Invalid DATABASE_URL');
 const mode=(env.DATABASE_SSL??parsed.searchParams.get('sslmode')??'').trim().toLowerCase();
 const ca=env.DATABASE_CA_CERT?.trim().replace(/\\n/g,'\n');
 const local=['127.0.0.1','localhost','::1','[::1]'].includes(parsed.hostname);
 const supabase=parsed.hostname.endsWith('.supabase.com')||parsed.hostname.endsWith('.supabase.co');
 parsed.searchParams.delete('sslmode');
 let ssl:PoolConfig['ssl'];
 if(mode==='disable'||(local&&!mode&&!ca))ssl=undefined;
 else if(ca)ssl={rejectUnauthorized:true,ca};
 else if(mode==='verify-full'||mode==='verify-ca')ssl={rejectUnauthorized:true};
 else if(mode==='require'||mode==='no-verify'||supabase)ssl={rejectUnauthorized:false};
 return {connectionString:parsed.toString(),ssl,max,connectionTimeoutMillis:15000,idleTimeoutMillis:30000,application_name:`plot-${namespace}`};
}
export type WorkerHeartbeat={heartbeat:Date;active:boolean;age_seconds:number};
export class Database {
 readonly pool:Pool;readonly directPool:Pool;
 private context=new AsyncLocalStorage<PoolClient>();
 constructor(url:string,readonly namespace='plot',options:{directUrl?:string;env?:NodeJS.ProcessEnv;maxConnections?:number}={}){
  const env=options.env??process.env;
  this.pool=new Pool(poolConfig(url,namespace,options.maxConnections??5,env));
  const direct=options.directUrl??env.DIRECT_DATABASE_URL;
  this.directPool=direct&&direct!==url?new Pool(poolConfig(direct,namespace,2,env)):this.pool;
  this.pool.on('error',()=>console.error('Database connection interrupted'));
  if(this.directPool!==this.pool)this.directPool.on('error',()=>console.error('Direct database connection interrupted'));
 }
 /** True while running inside `transaction`, whose client stays checked out until the outermost commit. */
 get inTransaction(){return !!this.context.getStore();}
 query<Row extends QueryResultRow=QueryResultRow>(sql:string,values?:unknown[]){return (this.context.getStore()??this.pool).query<Row>(sql,values);}
 async transaction<T>(work:(client:PoolClient)=>Promise<T>):Promise<T>{
  const inherited=this.context.getStore();if(inherited)return work(inherited);
  const client=await this.pool.connect();
  try{await client.query('BEGIN');await client.query("SET LOCAL lock_timeout='10s'");await client.query("SET LOCAL statement_timeout='20s'");const result=await this.context.run(client,()=>work(client));await client.query('COMMIT');return result;}
  catch(error){await client.query('ROLLBACK').catch(()=>{});throw error;}finally{client.release();}
 }
 async migrate(){
  const client=await this.directPool.connect();
  try{
   await client.query('BEGIN');await client.query("SET LOCAL lock_timeout='20s'");await client.query("SET LOCAL statement_timeout='60s'");
   await client.query('SELECT pg_advisory_xact_lock(173918,1)');
   await client.query('CREATE SCHEMA IF NOT EXISTS plot_private');
   await client.query('CREATE TABLE IF NOT EXISTS plot_private.schema_migrations(name text PRIMARY KEY,applied_at timestamptz NOT NULL DEFAULT now())');
   const {rows}=await client.query<{name:string}>('SELECT name FROM plot_private.schema_migrations');const applied=new Set(rows.map(row=>row.name));
   for(const name of readdirSync('migrations').filter(name=>/^\d+.*\.sql$/.test(name)).sort()){
    if(applied.has(name))continue;
    await client.query(readFileSync(`migrations/${name}`,'utf8'));
    await client.query('INSERT INTO plot_private.schema_migrations(name) VALUES($1)',[name]);
   }
   await client.query('COMMIT');
  }catch(error){await client.query('ROLLBACK').catch(()=>{});throw error;}finally{client.release();}
 }
 async allowRequest(name:string,limit:number){const {rows}=await this.query(`INSERT INTO plot_private.request_limits(namespace,name,window_start,requests) VALUES($1,$2,date_trunc('minute',now()),1)
 ON CONFLICT(namespace,name) DO UPDATE SET window_start=excluded.window_start,requests=CASE WHEN plot_private.request_limits.window_start=excluded.window_start THEN plot_private.request_limits.requests+1 ELSE 1 END RETURNING requests`,[this.namespace,name]);return rows[0].requests<=limit;}
 async lease(name:string,owner:string,seconds=30){const result=await this.query(`INSERT INTO plot_private.leases(namespace,name,owner,expires_at) VALUES($1,$2,$3,clock_timestamp()+$4*interval '1 second')
 ON CONFLICT(namespace,name) DO UPDATE SET owner=excluded.owner,expires_at=excluded.expires_at,heartbeat=clock_timestamp()
 WHERE plot_private.leases.expires_at<clock_timestamp() OR plot_private.leases.owner=excluded.owner RETURNING owner`,[this.namespace,name,owner,seconds]);return !!result.rowCount;}
 async ownsLease(name:string,owner:string){const result=await this.query('SELECT 1 FROM plot_private.leases WHERE namespace=$1 AND name=$2 AND owner=$3 AND expires_at>clock_timestamp()',[this.namespace,name,owner]);return !!result.rowCount;}
 async release(name:string,owner:string){await this.query('DELETE FROM plot_private.leases WHERE namespace=$1 AND name=$2 AND owner=$3',[this.namespace,name,owner]);}
 async heartbeat(){const {rows}=await this.query<WorkerHeartbeat>("SELECT heartbeat,expires_at>now() AS active,EXTRACT(EPOCH FROM now()-heartbeat)::double precision AS age_seconds FROM plot_private.leases WHERE namespace=$1 AND name='twitch-worker'",[this.namespace]);return rows[0]??null;}
 async healthAlert(worker:string,error:string|null){await this.query(`INSERT INTO plot_private.worker_status(namespace,worker,source_error) VALUES($1,$2,$3) ON CONFLICT(namespace,worker) DO UPDATE SET checked_at=now(),source_error=excluded.source_error`,[this.namespace,worker,error]);}
 async workerStatus(error:string|null){await this.healthAlert('markets',error);}
 async close(){if(this.directPool!==this.pool)await this.directPool.end();await this.pool.end();}
}
