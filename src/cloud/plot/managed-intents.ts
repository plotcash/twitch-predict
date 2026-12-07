import {createHash,randomUUID} from 'node:crypto';
import {readFileSync} from 'node:fs';
import bs58 from 'bs58';
import {PublicKey,SystemProgram,Transaction,type Connection,type Keypair,type VersionedTransactionResponse} from '@solana/web3.js';
import {compiledExecution} from './swig-execution.js';
import type {Pool} from 'pg';
import type {SponsorDependencies,SponsorOperation,SponsorPolicy} from '../../plot/sponsor.js';

/**
 * Sponsor that tops up a managed wallet before its first bet in a market. The per-user and global limits apply to
 * a rolling window (24 h by default) so they renew; `maxTotal` caps everything ever granted (defaults to maxGlobal).
 */
export type ManagedRentFunding={payer:Keypair;policy:Pick<SponsorPolicy,'maxRent'|'maxPerUser'|'maxGlobal'|'maxAccountsPerUser'|'maxAccountsGlobal'>;windowMs?:number;maxTotal?:bigint};
export type ManagedWarmResult={status:'funded'|'not_needed'};
/** One top-up per wallet and market, shared by /warm and prepare so they never pay the same position twice. */
const rentKey=(wallet:string,identity:string)=>`rent:${wallet}:${identity}`;

export type ManagedInstruction={programId:string;accounts:{pubkey:string;isSigner:boolean;isWritable:boolean}[];data:string};
export type ManagedIntentRequest={userId:string;idempotencyKey:string;wallet:string;operation:SponsorOperation;parameters:unknown};
export type ManagedIntentProof={programId:string;accounts:{pubkey:string;isSigner:boolean}[];data:string;wallet:string;createdAt:number;expiresAt:number};
export type ManagedIntentRecovery=(proof:ManagedIntentProof)=>Promise<{status:'failed'}|{signature:string}|null>;
export type ManagedIntent={id:string;instruction:ManagedInstruction;expiresAt:string;status:string};
/** `submitted`: executed and verified at confirmed commitment; reconcile moves it to `confirmed` once finalized. */
export type ManagedSubmission={signature:string;status:'submitted'|'confirmed'};

/** Managed intents live in the separate sponsor database, not the app database. */
export async function initializeManagedIntents(pool:Pool):Promise<void>{
  const client=await pool.connect();
  try{
    await client.query('BEGIN');
    await client.query('SELECT pg_advisory_xact_lock(173918, 2)');
    await client.query(readFileSync('migrations/007-plot-managed-intents.sql','utf8'));
    await client.query(readFileSync('migrations/012-plot-managed-rent-grants.sql','utf8'));
    await client.query(readFileSync('migrations/022-plot-byte-incentives.sql','utf8'));
    await client.query(readFileSync('migrations/023-plot-byte-incentive-candidates.sql','utf8'));
    await client.query(readFileSync('migrations/026-plot-managed-intents-wallet.sql','utf8'));
    await client.query(readFileSync('migrations/028-plot-managed-intents-blockhash.sql','utf8'));
    await client.query('COMMIT');
  }catch(error){await client.query('ROLLBACK').catch(()=>{});throw error;}
  finally{client.release();}
}

const hash=(value:string)=>createHash('sha256').update(value).digest('hex');
function marketIdentity(parameters:unknown):string{
  const identity=(parameters as {marketIdentity?:unknown}|null)?.marketIdentity;
  if(typeof identity!=='string'||!/^[0-9a-f]{64}$/.test(identity))throw new Error('Invalid parameters');
  return identity;
}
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

/**
 * `rentScope` names the rent top-up a prepare may reuse: by default one per wallet and market (PLOT's position, shared
 * with /warm); a provider whose bets each open their own account (Byte's `bet`) scopes it per bet instead.
 */
export class ManagedIntents {
  constructor(private readonly pool:Pool,private readonly build:SponsorDependencies['build'],private readonly connection:Connection,private readonly program:PublicKey,private readonly lifetimeMs=5*60_000,private readonly rentFunding?:ManagedRentFunding,private readonly recover?:ManagedIntentRecovery,private readonly rentScope:(parameters:unknown)=>string=marketIdentity){}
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
    if(request.operation==='place_prediction'&&built.newAccounts>0)await this.fundRent(request.userId,wallet,this.rentScope(request.parameters),built.rentLamports);
    const data=instruction.data.toString('base64'),id=randomUUID();
    const row=await this.pool.query(`INSERT INTO plot_managed_intents(id,user_id,idempotency_key,request_hash,wallet,operation,program_id,instruction,accounts,created_at,expires_at,status)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,now(),now()+($10 * interval '1 millisecond'),'prepared') RETURNING *`,
      [id,request.userId,request.idempotencyKey,requestHash,wallet,request.operation,instruction.programId.toBase58(),data,JSON.stringify(accounts),this.lifetimeMs]);
    return this.intent(row.rows[0]);
  }
  async submit(userId:string,id:string,signature:string):Promise<ManagedSubmission>{
    if(!/^[1-9A-HJ-NP-Za-km-z]{64,90}$/.test(signature))throw new Error('Invalid signature');
    return this.locked(async client=>{
      const found=await client.query('SELECT * FROM plot_managed_intents WHERE id=$1 AND user_id=$2 FOR UPDATE',[id,userId]);
      if(!found.rowCount)throw new Error('Intent not found');
      const row=found.rows[0];
      if(row.signature){if(row.signature!==signature)throw new Error('Intent already submitted');return {signature,status:row.status==='confirmed'?'confirmed':'submitted'};}
      // A transaction may finalize after a client reconnects. Its on-chain block
      // time must fall within the original window, even when this retry is later.
      if(row.status!=='prepared')throw new Error('Intent is not open');
      const used=await client.query('SELECT id FROM plot_managed_intents WHERE signature=$1 AND id<>$2',[signature,id]);
      if(used.rowCount)throw new Error('Signature already used');
      // Crossmint returns once the transaction executed, usually a second before it finalizes. A confirmed,
      // verified transaction is recorded as `submitted`; only a finalized one counts as `confirmed`. Both reads run at once,
      // and a failed confirmed read does not matter once the finalized one found the transaction.
      const [final,seen]=await Promise.allSettled((['finalized','confirmed'] as const).map(commitment=>this.connection.getTransaction(signature,{commitment,maxSupportedTransactionVersion:0})));
      let tx=final.status==='fulfilled'?final.value:null;
      const status:ManagedSubmission['status']=tx?'confirmed':'submitted';
      if(!tx){if(seen.status==='rejected')throw seen.reason;tx=seen.value;}
      verifyManagedIntent(tx,{
        programId:row.program_id,data:row.instruction,wallet:row.wallet,
        accounts:(row.accounts as {pubkey:string;isSigner:boolean}[]).map(account=>({pubkey:account.pubkey,isSigner:account.isSigner})),
        createdAt:new Date(row.created_at).getTime(),expiresAt:new Date(row.expires_at).getTime(),
      });
      // The blockhash lets reconcile tell when a confirmed transaction can no longer land.
      await client.query('UPDATE plot_managed_intents SET status=$1,signature=$2,recent_blockhash=$3 WHERE id=$4',[status,signature,tx!.transaction.message.recentBlockhash??null,id]);
      return {signature,status};
    });
  }
  /**
   * Pays the position rent ahead of the bet, when the bet sheet opens, so prepare finds the wallet funded.
   * Idempotent per wallet and market: no transfer when the wallet already has the position or enough SOL.
   */
  async warm(request:{userId:string;wallet:string;marketIdentity:string}):Promise<ManagedWarmResult>{
    if(!request.userId||request.userId.length>256||!/^[0-9a-f]{64}$/.test(request.marketIdentity))throw new Error('Invalid request');
    const wallet=new PublicKey(request.wallet).toBase58(),identity=Buffer.from(request.marketIdentity,'hex');
    const config=PublicKey.findProgramAddressSync([Buffer.from('config')],this.program)[0];
    const market=PublicKey.findProgramAddressSync([Buffer.from('market'),config.toBuffer(),identity],this.program)[0];
    const position=PublicKey.findProgramAddressSync([Buffer.from('position'),market.toBuffer(),new PublicKey(wallet).toBuffer()],this.program)[0];
    if(await this.connection.getAccountInfo(position,'confirmed'))return {status:'not_needed'};
    // The builder applies every bet check (linked wallet, open market, PLOT balance) to a minimal first bet.
    const built=await this.build({userId:request.userId,idempotencyKey:rentKey(wallet,request.marketIdentity),wallet,operation:'place_prediction',parameters:{amount:'1',marketIdentity:request.marketIdentity,option:0,sequence:'0'}});
    if(built.newAccounts===0)return {status:'not_needed'};
    return {status:await this.fundRent(request.userId,wallet,request.marketIdentity,built.rentLamports)?'funded':'not_needed'};
  }
  async getIntent(userId:string,id:string):Promise<{id:string;status:string;signature:string|null;expiresAt:string}>{
    return (await this.load(userId,id)).row;
  }
  /** The intent as getIntent answers it, plus the blockhash reconcile needs (null for rows recorded before it was stored). */
  private async load(userId:string,id:string):Promise<{row:{id:string;status:string;signature:string|null;expiresAt:string};blockhash:string|null}>{
    const found=await this.pool.query('SELECT id,status,signature,expires_at,recent_blockhash FROM plot_managed_intents WHERE id=$1 AND user_id=$2',[id,userId]);
    if(!found.rowCount)throw new Error('Intent not found');
    const {expires_at:expires,recent_blockhash:blockhash,...row}=found.rows[0];
    return {row:{...row,expiresAt:new Date(expires).toISOString()},blockhash:blockhash??null};
  }
  async reconcile(userId:string,id:string):Promise<{id:string;status:string;signature:string|null;expiresAt:string}>{
    const {row,blockhash}=await this.load(userId,id);
    if(row.status==='prepared'&&!row.signature&&this.recover){
      const found=await this.pool.query('SELECT * FROM plot_managed_intents WHERE id=$1 AND user_id=$2',[id,userId]);
      const stored=found.rows[0];
      const recovered=await this.recover({programId:stored.program_id,accounts:stored.accounts,data:stored.instruction,wallet:stored.wallet,createdAt:new Date(stored.created_at).getTime(),expiresAt:new Date(stored.expires_at).getTime()});
      if(recovered&&'signature' in recovered)await this.submit(userId,id,recovered.signature);
      else if(recovered?.status==='failed')await this.pool.query("UPDATE plot_managed_intents SET status='failed' WHERE id=$1 AND user_id=$2 AND status='prepared' AND signature IS NULL",[id,userId]);
      return this.getIntent(userId,id);
    }
    if(row.status==='confirmed'||row.status==='failed'||!row.signature)return row;
    // A `submitted` intent becomes `confirmed` only once its transaction finalizes.
    const tx=await this.connection.getTransaction(row.signature,{commitment:'finalized',maxSupportedTransactionVersion:0});
    if(!tx){
      // Verified at confirmed but dropped with its fork: once its blockhash expired and the network never saw it, it
      // can no longer land. Rows recorded before the blockhash was stored keep waiting.
      if(blockhash&&await this.expiredAbsent(row.signature,blockhash)){
        await this.pool.query("UPDATE plot_managed_intents SET status='failed' WHERE id=$1 AND status='submitted'",[id]);
        return this.getIntent(userId,id);
      }
      return row;
    }
    const status=tx.meta?.err?'failed':'confirmed';
    await this.pool.query('UPDATE plot_managed_intents SET status=$1 WHERE id=$2',[status,id]);
    return {...row,status};
  }
  /** Same rule as sol-broadcast: the blockhash expired in finalized and the signature is not in the network's history. */
  private async expiredAbsent(signature:string,blockhash:string):Promise<boolean>{
    if((await this.connection.isBlockhashValid(blockhash,{commitment:'finalized'})).value!==false)return false;
    return (await this.connection.getSignatureStatuses([signature],{searchTransactionHistory:true})).value[0]===null;
  }
  private intent(row:{id:string;instruction:string;accounts:{pubkey:string;isSigner:boolean;isWritable:boolean}[];status:string;expires_at:Date;program_id:string}):ManagedIntent{
    return {id:row.id,instruction:{programId:row.program_id,accounts:row.accounts,data:row.instruction},expiresAt:new Date(row.expires_at).toISOString(),status:row.status};
  }
  /**
   * The position is created inside the managed wallet's own transaction, so the wallet pays its rent.
   * Crossmint wallets start with 0 SOL: send exactly what leaves the wallet rent-exempt (or empty)
   * after the position is paid, within the sponsor's limits. Returns whether a transfer was needed.
   */
  private async fundRent(userId:string,wallet:string,identity:string,rent:bigint):Promise<boolean>{
    if(rent<=0n)return false;
    const funding=this.rentFunding;if(!funding)throw new Error('Managed rent funding is not configured');
    if(rent>funding.policy.maxRent)throw new Error('Position rent above sponsor policy');
    const owner=new PublicKey(wallet),key=rentKey(wallet,identity),requestHash=hash(canonical({wallet,identity}));
    const client=await this.pool.connect();
    try{
      // Per wallet: /warm and prepare for the same wallet wait for each other, other wallets do not.
      await client.query('SELECT pg_advisory_lock(hashtextextended($1,173918))',[wallet]);
      let existing=await client.query('SELECT * FROM plot_managed_rent_grants WHERE idempotency_key=$1 AND wallet=$2',[key,wallet]);
      if(existing.rowCount){
        const row=existing.rows[0];
        if(row.request_hash!==requestHash)throw new Error('Idempotency conflict');
        if(row.status==='confirmed')return true;
      }else{
        const [balance,floor]=await Promise.all([this.connection.getBalance(owner,'confirmed'),this.connection.getMinimumBalanceForRentExemption(0,'confirmed')]);
        const have=BigInt(balance),min=BigInt(floor),left=have-rent;
        if(have>=rent&&(left===0n||left>=min))return false;
        const grant=rent+min-have;
        const lifetime=await this.connection.getLatestBlockhash('confirmed');
        const transfer=new Transaction({feePayer:funding.payer.publicKey,recentBlockhash:lifetime.blockhash}).add(SystemProgram.transfer({fromPubkey:funding.payer.publicKey,toPubkey:owner,lamports:grant}));
        transfer.sign(funding.payer);
        const signature=bs58.encode(transfer.signature!);
        // The global lock covers only the limit check and the reservation, which commits before broadcast so a
        // crash can never erase a transfer from the limits. Broadcast and confirmation run under the wallet lock.
        existing=await this.reserve(client,userId,grant,funding,[userId,wallet,grant.toString(),signature,key,requestHash,transfer.serialize().toString('base64'),lifetime.blockhash,lifetime.lastValidBlockHeight]);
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
      return true;
    }finally{
      await client.query('SELECT pg_advisory_unlock(hashtextextended($1,173918))',[wallet]).catch(()=>{});
      client.release();
    }
  }
  private async reserve(client:import('pg').PoolClient,userId:string,grant:bigint,funding:ManagedRentFunding,values:unknown[]){
    await client.query('BEGIN');
    try{
      await client.query('SELECT pg_advisory_xact_lock(173918, 3)');
      const window=`${Math.max(1,Math.floor((funding.windowMs??86_400_000)/1000))} seconds`;
      const usage=await client.query(`SELECT COALESCE(SUM(lamports) FILTER (WHERE created_at>now()-$2::interval),0)::text AS global,
        COALESCE(SUM(lamports) FILTER (WHERE user_id=$1 AND created_at>now()-$2::interval),0)::text AS personal,
        (COUNT(*) FILTER (WHERE created_at>now()-$2::interval))::int AS grants_global,
        (COUNT(*) FILTER (WHERE user_id=$1 AND created_at>now()-$2::interval))::int AS grants_personal,
        COALESCE(SUM(lamports),0)::text AS total FROM plot_managed_rent_grants`,[userId,window]);
      const row=usage.rows[0],policy=funding.policy,total=funding.maxTotal??policy.maxGlobal;
      if(BigInt(row.personal)+grant>policy.maxPerUser||BigInt(row.global)+grant>policy.maxGlobal||row.grants_personal+1>policy.maxAccountsPerUser||row.grants_global+1>policy.maxAccountsGlobal||BigInt(row.total??'0')+grant>total)throw new Error('Sponsor rent limit reached');
      const inserted=await client.query(`INSERT INTO plot_managed_rent_grants(user_id,wallet,lamports,signature,idempotency_key,request_hash,transaction_bytes,blockhash,last_valid_block_height,status)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,'reserved') RETURNING *`,values);
      await client.query('COMMIT');
      return inserted;
    }catch(error){await client.query('ROLLBACK').catch(()=>{});throw error;}
  }
  private async locked<T>(work:(client:import('pg').PoolClient)=>Promise<T>):Promise<T>{
    const client=await this.pool.connect();
    try{await client.query('BEGIN');const result=await work(client);await client.query('COMMIT');return result;}
    catch(error){await client.query('ROLLBACK').catch(()=>{});throw error;}
    finally{client.release();}
  }
}
