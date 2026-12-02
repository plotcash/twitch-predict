import {readFileSync} from 'node:fs';
import {AsyncLocalStorage} from 'node:async_hooks';
import {Pool,type PoolClient,type PoolConfig} from 'pg';

export interface DocumentsOptions {
 directUrl?:string;
 env?:NodeJS.ProcessEnv;
 maxConnections?:number;
}

function buildPoolConfig(url:string,namespace:string,max:number,env:NodeJS.ProcessEnv=process.env):PoolConfig{
 const parsed=new URL(url);if(!['postgres:','postgresql:'].includes(parsed.protocol))throw new Error('DATABASE_URL inválida');
 const sslMode=(env.DATABASE_SSL??parsed.searchParams.get('sslmode')??'').trim().toLowerCase();
 const ca=env.DATABASE_CA_CERT?.trim().replace(/\\n/g,'\n');
 const isSupabase=parsed.hostname.endsWith('.supabase.com')||parsed.hostname.endsWith('.supabase.co');
 const isLocal=['127.0.0.1','localhost','::1','[::1]'].includes(parsed.hostname);
 // Strip sslmode from connectionString so pg-connection-string does not override explicit ssl settings.
 if(parsed.searchParams.has('sslmode'))parsed.searchParams.delete('sslmode');
 let ssl:PoolConfig['ssl'];
 if(sslMode==='disable'||(isLocal&&!sslMode&&!ca))ssl=undefined;
 else if(ca)ssl={rejectUnauthorized:true,ca};
 else if(sslMode==='verify-full'||sslMode==='verify-ca')ssl={rejectUnauthorized:true};
 else if(sslMode==='require'||sslMode==='no-verify'||isSupabase)ssl={rejectUnauthorized:false};
 return {connectionString:parsed.toString(),max,ssl,connectionTimeoutMillis:15000,idleTimeoutMillis:30000,application_name:'plot-'+namespace};
}

/** Private SQL aggregates. Every update locks the current committed row; no file or process lock is authoritative. */
export class Documents {
 readonly pool:Pool;
 readonly directPool:Pool;
 private fence=new AsyncLocalStorage<{name:string;owner:string}>();
 withLease<T>(name:string,owner:string,work:()=>Promise<T>){return this.fence.run({name,owner},work);}
 private context=new AsyncLocalStorage<PoolClient>();
 constructor(url:string,readonly namespace='plot',options:DocumentsOptions={}){
  const env=options.env??process.env;
  this.pool=new Pool(buildPoolConfig(url,namespace,options.maxConnections??5,env));
  this.pool.on('error',()=>console.error('Database pool connection interrupted'));
  const directUrl=options.directUrl?.trim()||env.DIRECT_DATABASE_URL?.trim();
  if(directUrl&&directUrl!==url){
   this.directPool=new Pool(buildPoolConfig(directUrl,`${namespace}-direct`,2,env));
   this.directPool.on('error',()=>console.error('Direct database pool connection interrupted'));
  }else{
   this.directPool=this.pool;
   const parsed=new URL(url);
   if(parsed.port==='6543'&&(parsed.hostname.endsWith('.supabase.com')||parsed.hostname.endsWith('.supabase.co'))){
    console.warn('Supabase transaction pooler (:6543) configured without DIRECT_DATABASE_URL; prefer Session Pooler (:5432) or set DIRECT_DATABASE_URL for LISTEN/NOTIFY.');
   }
  }
 }
 async migrate(){
  const run=async(client:PoolClient)=>{await client.query("SELECT pg_advisory_xact_lock(173918, 1)");await client.query(readFileSync('migrations/001-cloud.sql','utf8'));await client.query(readFileSync('migrations/002-plot-onchain.sql','utf8'));await client.query(readFileSync('migrations/003-plot-twitch-read.sql','utf8'));await client.query(readFileSync('migrations/004-plot-commands.sql','utf8'));await client.query(readFileSync('migrations/005-plot-sol-payments.sql','utf8'));await client.query(readFileSync('migrations/006-supabase-hardening.sql','utf8'));await client.query(readFileSync('migrations/007-plot-managed-intents.sql','utf8'));await client.query(readFileSync('migrations/008-plot-usdc-payments.sql','utf8'));await client.query(readFileSync('migrations/009-streamer-accounts.sql','utf8'));await client.query(readFileSync('migrations/010-market-creation-time.sql','utf8'));await client.query(readFileSync('migrations/011-market-broadcaster-identity.sql','utf8'));};
  if(this.directPool===this.pool){await this.transaction(run);return;}
  const client=await this.directPool.connect();
  try{await client.query('BEGIN');await client.query("SET LOCAL lock_timeout = '10s'");await client.query("SET LOCAL statement_timeout = '30s'");await run(client);await client.query('COMMIT');}
  catch(e){await client.query('ROLLBACK').catch(()=>{});throw e;}finally{client.release();}
 }
 private async transaction<T>(work:(client:PoolClient)=>Promise<T>):Promise<T>{
  const inherited=this.context.getStore();if(inherited)return work(inherited);
  const client=await this.pool.connect();
  try{await client.query('BEGIN');await client.query("SET LOCAL lock_timeout = '10s'");await client.query("SET LOCAL statement_timeout = '20s'");const result=await this.context.run(client,()=>work(client));await client.query('COMMIT');return result;}
  catch(e){await client.query('ROLLBACK').catch(()=>{});throw e;}finally{client.release();}
 }
 async read<T>(name:string,initial:()=>T):Promise<T>{
  const client=this.context.getStore()??this.pool;
  const result=await client.query('SELECT data FROM plot_private.documents WHERE namespace=$1 AND name=$2',[this.namespace,name]);
  return result.rows[0]?.data??initial();
 }
 async streamerAccountIds():Promise<Set<string>>{
  const client=this.context.getStore()??this.pool;
  const {rows}=await client.query<{account_id:string}>(
   'SELECT account_id FROM plot_private.account_roles WHERE namespace=$1 AND is_streamer',[this.namespace]);
  return new Set(rows.map(row=>row.account_id));
 }
 async update<T,R>(name:string,initial:()=>T,work:(state:T)=>R|Promise<R>):Promise<{state:T;result:R}>{
  return this.transaction(async client=>{
   const fence=this.fence.getStore();
   if(fence){const lease=await client.query('SELECT owner FROM plot_private.leases WHERE namespace=$1 AND name=$2 AND owner=$3 AND expires_at>clock_timestamp() FOR SHARE',[this.namespace,fence.name,fence.owner]);if(!lease.rowCount)throw new Error('Worker lease lost');}
   await client.query('INSERT INTO plot_private.documents(namespace,name,data) VALUES($1,$2,$3::jsonb) ON CONFLICT DO NOTHING',[this.namespace,name,JSON.stringify(initial())]);
   const {rows}=await client.query('SELECT data FROM plot_private.documents WHERE namespace=$1 AND name=$2 FOR UPDATE',[this.namespace,name]);
   const state=rows[0].data as T,before=JSON.stringify(state),result=await work(state);
   await client.query('UPDATE plot_private.documents SET data=$3::jsonb, revision=revision+1, updated_at=now() WHERE namespace=$1 AND name=$2',[this.namespace,name,JSON.stringify(state)]);
   if(['points','byte','byte-twitch'].includes(name)&&before!==JSON.stringify(state))await client.query("SELECT pg_notify('plot_market_events', $1)",[JSON.stringify({namespace:this.namespace,name})]);
   return {state,result};
  });
 }
 async notifyMarketChange(){await this.pool.query("SELECT pg_notify('plot_market_events', $1)",[JSON.stringify({namespace:this.namespace,name:'byte'})]);}
 async allowRequest(name:string,limit:number){
  const result=await this.pool.query(`INSERT INTO plot_private.request_limits(namespace,name,window_start,requests) VALUES($1,$2,date_trunc('minute',now()),1)
   ON CONFLICT(namespace,name) DO UPDATE SET window_start=excluded.window_start,requests=CASE WHEN plot_private.request_limits.window_start=excluded.window_start THEN plot_private.request_limits.requests+1 ELSE 1 END
   RETURNING requests`,[this.namespace,name]);return result.rows[0].requests<=limit;
 }
 async lease(name:string,owner:string,seconds=30):Promise<boolean>{
  const result=await this.pool.query(`INSERT INTO plot_private.leases(namespace,name,owner,expires_at) VALUES($1,$2,$3,now()+$4*interval '1 second')
   ON CONFLICT(namespace,name) DO UPDATE SET owner=excluded.owner,expires_at=excluded.expires_at,heartbeat=now()
   WHERE plot_private.leases.expires_at<now() OR plot_private.leases.owner=excluded.owner RETURNING owner`,[this.namespace,name,owner,seconds]);return !!result.rowCount;
 }
 async release(name:string,owner:string){await this.pool.query('DELETE FROM plot_private.leases WHERE namespace=$1 AND name=$2 AND owner=$3',[this.namespace,name,owner]);}
 async heartbeat(){const {rows}=await this.pool.query("SELECT heartbeat,expires_at>now() AS active FROM plot_private.leases WHERE namespace=$1 AND name='twitch-worker'",[this.namespace]);return rows[0]??null;}
 async close(){if(this.directPool!==this.pool)await this.directPool.end();await this.pool.end();}
}
