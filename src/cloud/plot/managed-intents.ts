import {createHash,randomUUID} from 'node:crypto';
import {readFileSync} from 'node:fs';
import bs58 from 'bs58';
import {PublicKey,SystemProgram,Transaction,type Connection,type Keypair,type VersionedTransactionResponse} from '@solana/web3.js';
import {compiledExecution} from './swig-execution.js';
import type {Pool} from 'pg';
import type {SponsorDependencies,SponsorOperation,SponsorPolicy} from '../../plot/sponsor.js';

/** Sponsor that tops up a managed wallet before its first bet in a market; limits reuse the sponsor policy. */
export type ManagedRentFunding={payer:Keypair;policy:Pick<SponsorPolicy,'maxRent'|'maxPerUser'|'maxGlobal'|'maxAccountsPerUser'|'maxAccountsGlobal'>};

export type ManagedInstruction={programId:string;accounts:{pubkey:string;isSigner:boolean;isWritable:boolean}[];data:string};
export type ManagedIntentRequest={userId:string;idempotencyKey:string;wallet:string;operation:SponsorOperation;parameters:unknown};
export type ManagedIntentProof={programId:string;accounts:{pubkey:string;isSigner:boolean}[];data:string;wallet:string;createdAt:number;expiresAt:number};
export type ManagedIntentRecovery=(proof:ManagedIntentProof)=>Promise<{status:'failed'}|{signature:string}|null>;
export type ManagedIntent={id:string;instruction:ManagedInstruction;expiresAt:string;status:string};

/** Managed intents live in the separate sponsor database, not the app database. */
export async function initializeManagedIntents(pool:Pool):Promise<void>{
  const client=await pool.connect();
  try{
    await client.query('BEGIN');
    await client.query('SELECT pg_advisory_xact_lock(173918, 2)');
    await client.query(readFileSync('migrations/007-plot-managed-intents.sql','utf8'));
    await client.query(readFileSync('migrations/012-plot-managed-rent-grants.sql','utf8'));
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

/**
 * A managed wallet submits its own transaction, so the stored instruction must match on-chain.
 * Keypair wallets sign it top-level; Swig smart wallets (Crossmint) run it by CPI, see swig-execution.
 */
export function verifyManagedIntent(tx:VersionedTransactionResponse|null,expected:ManagedIntentProof):void{
  if(!tx||!tx.meta||tx.meta.err||tx.blockTime==null)throw new Error('The transaction is not confirmed.');
  const at=tx.blockTime*1000;
  if(at>expected.expiresAt||at<expected.createdAt-1000)throw new Error('The transaction is outside its validity window.');
  const execution=compiledExecution(tx,expected.wallet,'The wallet did not sign the transaction.');
  const matches=execution.instructions.filter(instruction=>instruction.programId===expected.programId);
  if(matches.length!==1)throw new Error('The transaction did not run the expected instruction.');
  const [instruction]=matches;
  if(instruction.data.toString('base64')!==expected.data)throw new Error('The arguments do not match.');
  if(instruction.accounts.length!==expected.accounts.length)throw new Error('The accounts do not match.');
  for(let index=0;index<instruction.accounts.length;index++){
    const key=instruction.accounts[index],want=expected.accounts[index];
    if(key!==want.pubkey)throw new Error('The accounts do not match.');
    // CPI carries no signer flags; the program itself rejects an unsigned owner (see swig-execution).
    if(!execution.swig&&execution.isSigner(key)!==want.isSigner)throw new Error('The accounts do not match.');
  }
}

export class ManagedIntents {
  constructor(private readonly pool:Pool,private readonly build:SponsorDependencies['build'],private readonly connection:Connection,private readonly program:PublicKey,private readonly lifetimeMs=5*60_000,private readonly rentFunding?:ManagedRentFunding,private readonly recover?:ManagedIntentRecovery){}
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
    if(request.operation==='place_prediction'&&built.newAccounts>0)await this.fundRent(request.userId,request.idempotencyKey,requestHash,wallet,built.rentLamports);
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
  async getIntent(userId:string,id:string):Promise<{id:string;status:string;signature:string|null;expiresAt:string}>{
    const found=await this.pool.query('SELECT id,status,signature,expires_at FROM plot_managed_intents WHERE id=$1 AND user_id=$2',[id,userId]);
    if(!found.rowCount)throw new Error('Intent not found');
    const {expires_at:expires,...row}=found.rows[0];
    return {...row,expiresAt:new Date(expires).toISOString()};
  }
  async reconcile(userId:string,id:string):Promise<{id:string;status:string;signature:string|null;expiresAt:string}>{
    const row=await this.getIntent(userId,id);
    if(row.status==='prepared'&&!row.signature&&this.recover){
      const found=await this.pool.query('SELECT * FROM plot_managed_intents WHERE id=$1 AND user_id=$2',[id,userId]);
      const stored=found.rows[0];
      const recovered=await this.recover({programId:stored.program_id,accounts:stored.accounts,data:stored.instruction,wallet:stored.wallet,createdAt:new Date(stored.created_at).getTime(),expiresAt:new Date(stored.expires_at).getTime()});
      if(recovered&&'signature' in recovered)await this.submit(userId,id,recovered.signature);
      else if(recovered?.status==='failed')await this.pool.query("UPDATE plot_managed_intents SET status='failed' WHERE id=$1 AND user_id=$2 AND status='prepared' AND signature IS NULL",[id,userId]);
      return this.getIntent(userId,id);
    }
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
  /**
   * The position is created inside the managed wallet's own transaction, so the wallet pays its rent.
   * Crossmint wallets start with 0 SOL: send exactly what leaves the wallet rent-exempt (or empty)
   * after the position is paid, within the sponsor's per-user and global limits.
   */
  private async fundRent(userId:string,key:string,requestHash:string,wallet:string,rent:bigint){
    if(rent<=0n)return;
    const funding=this.rentFunding;if(!funding)throw new Error('Managed rent funding is not configured');
    if(rent>funding.policy.maxRent)throw new Error('Position rent above sponsor policy');
    const owner=new PublicKey(wallet);
    const client=await this.pool.connect();
    try{
      // Keep the lock across reservation, broadcast and confirmation. The reservation
      // commits before broadcast so a crash can never erase a transfer from the limits.
      await client.query('SELECT pg_advisory_lock(173918, 3)');
      let existing=await client.query('SELECT * FROM plot_managed_rent_grants WHERE user_id=$1 AND idempotency_key=$2',[userId,key]);
      if(existing.rowCount){
        const row=existing.rows[0];
        if(row.request_hash!==requestHash||row.wallet!==wallet)throw new Error('Idempotency conflict');
        if(row.status==='confirmed')return;
      }else{
        const [balance,floor]=await Promise.all([this.connection.getBalance(owner,'confirmed'),this.connection.getMinimumBalanceForRentExemption(0,'confirmed')]);
        const have=BigInt(balance),min=BigInt(floor),left=have-rent;
        if(have>=rent&&(left===0n||left>=min))return;
        const grant=rent+min-have;
        const usage=await client.query(`SELECT COALESCE(SUM(lamports),0)::text AS global,COALESCE(SUM(lamports) FILTER (WHERE user_id=$1),0)::text AS personal,
          COUNT(*)::int AS grants_global,(COUNT(*) FILTER (WHERE user_id=$1))::int AS grants_personal FROM plot_managed_rent_grants`,[userId]);
        const row=usage.rows[0];
        if(BigInt(row.personal)+grant>funding.policy.maxPerUser||BigInt(row.global)+grant>funding.policy.maxGlobal||row.grants_personal+1>funding.policy.maxAccountsPerUser||row.grants_global+1>funding.policy.maxAccountsGlobal)throw new Error('Sponsor rent limit reached');
        const lifetime=await this.connection.getLatestBlockhash('confirmed');
        const transfer=new Transaction({feePayer:funding.payer.publicKey,recentBlockhash:lifetime.blockhash}).add(SystemProgram.transfer({fromPubkey:funding.payer.publicKey,toPubkey:owner,lamports:grant}));
        transfer.sign(funding.payer);
        const signature=bs58.encode(transfer.signature!);
        existing=await client.query(`INSERT INTO plot_managed_rent_grants(user_id,wallet,lamports,signature,idempotency_key,request_hash,transaction_bytes,blockhash,last_valid_block_height,status)
          VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,'reserved') RETURNING *`,[userId,wallet,grant.toString(),signature,key,requestHash,transfer.serialize().toString('base64'),lifetime.blockhash,lifetime.lastValidBlockHeight]);
      }
      const row=existing.rows[0];
      const found=await this.connection.getSignatureStatuses([row.signature],{searchTransactionHistory:true});
      const status=found.value[0];
      if(status?.err)throw new Error('Rent top-up failed');
      if(!status || !['confirmed','finalized'].includes(status.confirmationStatus??'')){
        if(!status && await this.connection.getBlockHeight('finalized')>Number(row.last_valid_block_height))throw new Error('Rent top-up expired; reconciliation required');
        await this.connection.sendRawTransaction(Buffer.from(row.transaction_bytes,'base64'),{preflightCommitment:'confirmed'});
        const confirmed=await this.connection.confirmTransaction({signature:row.signature,blockhash:row.blockhash,lastValidBlockHeight:Number(row.last_valid_block_height)},'confirmed');
        if(confirmed.value.err)throw new Error('Rent top-up failed');
      }
      await client.query("UPDATE plot_managed_rent_grants SET status='confirmed' WHERE signature=$1",[row.signature]);
    }finally{
      await client.query('SELECT pg_advisory_unlock(173918, 3)').catch(()=>{});
      client.release();
    }
  }
  private async locked<T>(work:(client:import('pg').PoolClient)=>Promise<T>):Promise<T>{
    const client=await this.pool.connect();
    try{await client.query('BEGIN');const result=await work(client);await client.query('COMMIT');return result;}
    catch(error){await client.query('ROLLBACK').catch(()=>{});throw error;}
    finally{client.release();}
  }
}
