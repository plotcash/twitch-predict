import {createHash,randomUUID} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {Buffer} from 'node:buffer';
import {PublicKey,type Connection,type VersionedTransactionResponse} from '@solana/web3.js';
import bs58 from 'bs58';
import type {Pool} from 'pg';
import type {SponsorDependencies,SponsorOperation} from '../../plot/sponsor.js';

export type ManagedInstruction={programId:string;accounts:{pubkey:string;isSigner:boolean;isWritable:boolean}[];data:string};
export type ManagedIntentRequest={userId:string;idempotencyKey:string;wallet:string;operation:SponsorOperation;parameters:unknown};
export type ManagedIntentProof={programId:string;accounts:{pubkey:string;isSigner:boolean}[];data:string;wallet:string;createdAt:number;expiresAt:number};
export type ManagedIntent={id:string;instruction:ManagedInstruction;expiresAt:string;status:string};

/** Managed intents live in the separate sponsor database, not the app database. */
export async function initializeManagedIntents(pool:Pool):Promise<void>{
  const client=await pool.connect();
  try{
    await client.query('BEGIN');
    await client.query('SELECT pg_advisory_xact_lock(173918, 2)');
    await client.query(readFileSync('migrations/007-plot-managed-intents.sql','utf8'));
    await client.query('COMMIT');
  }catch(error){await client.query('ROLLBACK').catch(()=>{});throw error;}
  finally{client.release();}
}

const hash=(value:string)=>createHash('sha256').update(value).digest('hex');
function canonical(value:unknown):string{
  if(value===null||typeof value==='string'||typeof value==='boolean')return JSON.stringify(value);
  if(typeof value==='number'&&Number.isSafeInteger(value))return JSON.stringify(value);
  if(Array.isArray(value))return '['+value.map(canonical).join(',')+']';
  if(typeof value==='object'&&Object.getPrototypeOf(value)===Object.prototype){const record=value as Record<string,unknown>;return '{'+Object.keys(record).sort().map(key=>JSON.stringify(key)+':'+canonical(record[key])).join(',')+'}';}
  throw new Error('Unsupported JSON value');
}

/** A managed wallet submits its own transaction, so the stored instruction must match on-chain. */
export function verifyManagedIntent(tx:VersionedTransactionResponse|null,expected:ManagedIntentProof):void{
  if(!tx||!tx.meta||tx.meta.err||tx.blockTime==null)throw new Error('La transacción no está confirmada.');
  const at=tx.blockTime*1000;
  if(at>expected.expiresAt||at<expected.createdAt-1000)throw new Error('La transacción quedó fuera de la vigencia.');
  const message=tx.transaction.message as unknown as {
    accountKeys?:PublicKey[];staticAccountKeys?:PublicKey[];
    instructions?:{programIdIndex:number;accounts:number[];data:Uint8Array|string}[];
    compiledInstructions?:{programIdIndex:number;accounts?:number[];accountKeyIndexes?:number[];data:Uint8Array|string}[];
    isAccountSigner?:(index:number)=>boolean;
  };
  const keys=message.accountKeys??message.staticAccountKeys??[];
  const instructions=(message.compiledInstructions??message.instructions??[]).map(instruction=>{
    const raw=instruction as {programIdIndex:number;accounts?:number[];accountKeyIndexes?:number[];data:Uint8Array|string};
    return {programIdIndex:raw.programIdIndex,accounts:raw.accounts??raw.accountKeyIndexes??[],data:raw.data};
  });
  const isSigner=(index:number)=>message.isAccountSigner?.(index)===true;
  const walletIndex=keys.findIndex((key,index)=>key.toBase58()===expected.wallet&&isSigner(index));
  if(walletIndex<0)throw new Error('La wallet no firmó la transacción.');
  const matches=instructions.filter(instruction=>keys[instruction.programIdIndex]?.toBase58()===expected.programId);
  if(matches.length!==1)throw new Error('La transacción no ejecutó la instrucción esperada.');
  const [instruction]=matches;
  const data=typeof instruction.data==='string'?bs58.decode(instruction.data):instruction.data;
  if(Buffer.from(data).toString('base64')!==expected.data)throw new Error('Los argumentos no coinciden.');
  if(instruction.accounts.length!==expected.accounts.length)throw new Error('Las cuentas no coinciden.');
  for(let index=0;index<instruction.accounts.length;index++){
    const key=instruction.accounts[index],want=expected.accounts[index];
    if(keys[key]?.toBase58()!==want.pubkey||isSigner(key)!==want.isSigner)throw new Error('Las cuentas no coinciden.');
  }
}

export class ManagedIntents {
  constructor(private readonly pool:Pool,private readonly build:SponsorDependencies['build'],private readonly connection:Connection,private readonly program:PublicKey,private readonly lifetimeMs=5*60_000){}
  async prepare(request:ManagedIntentRequest):Promise<ManagedIntent>{
    if(!request.userId||request.userId.length>256||!request.idempotencyKey||request.idempotencyKey.length>128)throw new Error('Invalid request');
    const wallet=new PublicKey(request.wallet).toBase58();
    const requestHash=hash(canonical({wallet,operation:request.operation,parameters:request.parameters}));
    const old=await this.pool.query('SELECT * FROM plot_managed_intents WHERE user_id=$1 AND idempotency_key=$2',[request.userId,request.idempotencyKey]);
    if(old.rowCount){const row=old.rows[0];if(row.request_hash!==requestHash)throw new Error('Idempotency conflict');return this.intent(row);}
    const built=await this.build({...request,wallet});
    const transaction=built.transaction;
    if(transaction.instructions.length!==1)throw new Error('Unexpected transaction shape');
    const [instruction]=transaction.instructions;
    if(!instruction.programId.equals(this.program))throw new Error('Program not allowed');
    const accounts=instruction.keys.map(key=>({pubkey:key.pubkey.toBase58(),isSigner:key.isSigner,isWritable:key.isWritable}));
    if(!accounts.some(account=>account.pubkey===wallet&&account.isSigner))throw new Error('Wallet is not a signer');
    const data=instruction.data.toString('base64'),id=randomUUID();
    const row=await this.pool.query(`INSERT INTO plot_managed_intents(id,user_id,idempotency_key,request_hash,wallet,operation,program_id,instruction,accounts,created_at,expires_at,status)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,now(),now()+($10 * interval '1 millisecond'),'prepared') RETURNING *`,
      [id,request.userId,request.idempotencyKey,requestHash,wallet,request.operation,instruction.programId.toBase58(),data,JSON.stringify(accounts),this.lifetimeMs]);
    return this.intent(row.rows[0]);
  }
  async submit(userId:string,id:string,signature:string):Promise<string>{
    if(!/^[1-9A-HJ-NP-Za-km-z]{64,90}$/.test(signature))throw new Error('Invalid signature');
    const result=await this.locked(async client=>{
      const found=await client.query('SELECT * FROM plot_managed_intents WHERE id=$1 AND user_id=$2 FOR UPDATE',[id,userId]);
      if(!found.rowCount)throw new Error('Intent not found');
      const row=found.rows[0];
      if(row.signature){if(row.signature!==signature)throw new Error('Intent already submitted');return row.signature as string;}
      // A transaction may finalize after a client reconnects. Its on-chain block
      // time must fall within the original window, even when this retry is later.
      if(row.status!=='prepared')throw new Error('Intent is not open');
      const used=await client.query('SELECT id FROM plot_managed_intents WHERE signature=$1 AND id<>$2',[signature,id]);
      if(used.rowCount)throw new Error('Signature already used');
      const tx=await this.connection.getTransaction(signature,{commitment:'finalized',maxSupportedTransactionVersion:0});
      verifyManagedIntent(tx,{
        programId:row.program_id,data:row.instruction,wallet:row.wallet,
        accounts:(row.accounts as {pubkey:string;isSigner:boolean}[]).map(account=>({pubkey:account.pubkey,isSigner:account.isSigner})),
        createdAt:new Date(row.created_at).getTime(),expiresAt:new Date(row.expires_at).getTime(),
      });
      await client.query("UPDATE plot_managed_intents SET status='confirmed',signature=$1 WHERE id=$2",[signature,id]);
      return signature;
    });
    return result;
  }
  async getIntent(userId:string,id:string):Promise<{id:string;status:string;signature:string|null}>{
    const found=await this.pool.query('SELECT id,status,signature FROM plot_managed_intents WHERE id=$1 AND user_id=$2',[id,userId]);
    if(!found.rowCount)throw new Error('Intent not found');
    return found.rows[0];
  }
  async reconcile(userId:string,id:string):Promise<{id:string;status:string;signature:string|null}>{
    const row=await this.getIntent(userId,id);
    if(row.status==='confirmed'||!row.signature)return row;
    const tx=await this.connection.getTransaction(row.signature,{commitment:'finalized',maxSupportedTransactionVersion:0});
    if(!tx)return row;
    const status=tx.meta?.err?'failed':'confirmed';
    if(status!=='confirmed')await this.pool.query('UPDATE plot_managed_intents SET status=$1 WHERE id=$2',[status,id]);
    else await this.pool.query("UPDATE plot_managed_intents SET status='confirmed' WHERE id=$1",[id]);
    return {...row,status};
  }
  private intent(row:{id:string;instruction:string;accounts:{pubkey:string;isSigner:boolean;isWritable:boolean}[];status:string;expires_at:Date;program_id:string}):ManagedIntent{
    return {id:row.id,instruction:{programId:row.program_id,accounts:row.accounts,data:row.instruction},expiresAt:new Date(row.expires_at).toISOString(),status:row.status};
  }
  private async locked<T>(work:(client:import('pg').PoolClient)=>Promise<T>):Promise<T>{
    const client=await this.pool.connect();
    try{await client.query('BEGIN');const result=await work(client);await client.query('COMMIT');return result;}
    catch(error){await client.query('ROLLBACK').catch(()=>{});throw error;}
    finally{client.release();}
  }
}
