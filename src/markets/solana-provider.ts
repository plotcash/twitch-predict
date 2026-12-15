import {decimalAmount} from './amount.js';
import {formatSol} from '../plot/ui-bridge.js';
import {createHash} from 'node:crypto';
import {z} from 'zod';
import type {Pool} from 'pg';
import {Accounts} from '../cloud/accounts.js';
import type {Database} from '../cloud/database.js';
import type {Analytics} from '../cloud/analytics.js';
import {operationReporter} from '../cloud/plot/operation-analytics.js';
import {createPlotRuntimeFromEnv} from '../cloud/plot/runtime.js';
import {twitchMarketHash} from '../cloud/plot/identity.js';
import {SolPreflightRejectedError} from '../cloud/plot/sol-payment.js';
import {createOnrampOrder,createUsdcTopUpOrder,usdcBalanceUnits} from '../cloud/plot/onramp.js';
import {crossmintConfig} from '../crossmint-session.js';
import {PLOT_PACKAGES,type NewPlotPackageId} from '../plot/packages.js';
import {ProviderError,type MarketProvider,type MarketActor,type ProviderAction,type ProviderInput} from './provider.js';
const hash=(account:string,key:string)=>createHash('sha256').update(JSON.stringify([account,key])).digest('hex');
const amount=z.string().regex(/^[0-9]{1,20}$/).refine(value=>BigInt(value)<=0xffffffffffffffffn);
const identity=z.string().regex(/^[a-f0-9]{64}$/);
const intent=z.discriminatedUnion('operation',[
 z.object({wallet:z.string(),operation:z.literal('place_prediction'),parameters:z.object({marketIdentity:identity,option:z.number().int().min(0).max(5),amount:amount.refine(value=>BigInt(value)>0n),sequence:amount}).strict()}).strict(),
 z.object({wallet:z.string(),operation:z.literal('claim'),parameters:z.object({marketIdentity:identity}).strict()}).strict(),
]);
export async function recoverIntentOwner(pool:Pool,table:'plot_sponsor_intents'|'plot_managed_intents',wallet:string,lookup:{id:string}|{key:string}){
 const column='id' in lookup?'id':'idempotency_key',value='id' in lookup?lookup.id:lookup.key;
 const {rows}=await pool.query(`SELECT id,user_id FROM ${table} WHERE wallet=$1 AND ${column}=$2 ORDER BY created_at LIMIT 2`,[wallet,value]);
 if(rows.length>1)throw new ProviderError('Multiple previous operations need reconciliation',409);
 return rows[0] as {id:string;user_id:string}|undefined;
}
export async function recoverPaymentId(database:Database,wallet:string,id:string,userId:string){
 const {rows}=await database.query('SELECT id FROM plot_private.plot_payment_orders WHERE namespace=$1 AND wallet=$2 AND id=ANY($3::text[])',[database.namespace,wallet,[id,hash(userId,id)]]);
 if(rows.length!==1)throw new ProviderError('Order not found for this wallet',404);return rows[0].id as string;
}
export async function createSolanaProvider(database:Database,env:NodeJS.ProcessEnv,analytics?:Analytics):Promise<MarketProvider>{
 return solanaProviderFromRuntime(database,env,await createPlotRuntimeFromEnv(database,env),analytics);
}
export function solanaProviderFromRuntime(database:Database,env:NodeJS.ProcessEnv,runtime:Awaited<ReturnType<typeof createPlotRuntimeFromEnv>>,analytics?:Analytics):MarketProvider{
 const accounts=new Accounts(database),crossmint=crossmintConfig(env);
 const {dependencies,chain,sponsorPool}=runtime;
 const offers=()=>{
  const sol=dependencies.sol?.packages()??[],usdc=dependencies.usdc?.packages()??[];
  const packages=Object.entries(PLOT_PACKAGES).map(([id,pack])=>({
   id,plot:pack.plot,
   lamports:sol.find(offer=>offer.plot===pack.plot)?.lamports??null,
   usdc:usdc.find(offer=>offer.plot===pack.plot)?.units??null,
  }));
  return {network:'devnet',solEnabled:!!dependencies.sol,usdcEnabled:!!dependencies.usdc,packages,
   offers:packages.map(pack=>({id:pack.id,amount:pack.plot,methods:[
    ...(pack.lamports?[{id:'sol',label:'SOL · Phantom',price:formatSol(pack.lamports)}]:[]),
    ...(pack.usdc?[{id:'usdc',label:'USDC · Google or email',price:decimalAmount(pack.usdc,6)+' USDC'}]:[]),
   ]})),
  };
 };
 const requireWallet=async(actor:MarketActor)=>{if(!actor.wallet||!await accounts.ownsWallet(actor.id,actor.wallet))throw new ProviderError('Wallet no longer linked',403);return actor.wallet;};
 const perform=async(action:ProviderAction,actor:MarketActor,input:ProviderInput):Promise<unknown>=>{
  const wallet=await requireWallet(actor),body=input.body;
  if(action.startsWith('intent.')){
   const service=input.managed?runtime.managed:runtime.service,table=input.managed?'plot_managed_intents':'plot_sponsor_intents';
   if(action==='intent.warm'){
    // Fire-and-forget from the bet sheet: pays the position rent early so prepare does not wait for it.
    if(!input.managed)throw new ProviderError('Not found',404);
    const parsed=z.object({wallet:z.string(),marketIdentity:z.string().regex(/^[0-9a-f]{64}$/)}).strict().parse(body);
    if(parsed.wallet!==wallet)throw new ProviderError('Wallet mismatch',403);
    if(actor.isStreamer)throw new ProviderError('Streamer accounts cannot bet',403);
    return runtime.managed.warm({userId:actor.id,wallet,marketIdentity:parsed.marketIdentity});
   }
   if(action==='intent.prepare'){
    const parsed=intent.parse(body);if(parsed.wallet!==wallet)throw new ProviderError('Wallet mismatch',403);
    if(actor.isStreamer&&parsed.operation==='place_prediction')throw new ProviderError('Streamer accounts cannot bet',403);
    const key=z.string().min(1).max(128).parse(input.key),previous=await recoverIntentOwner(sponsorPool,table,wallet,{key});
    return service.prepare({userId:previous?.user_id??actor.id,idempotencyKey:key,...parsed});
   }
   const id=z.string().uuid().parse(input.id),previous=await recoverIntentOwner(sponsorPool,table,wallet,{id});
   if(!previous)throw new ProviderError('Intent not found',404);
   if(action==='intent.get'||action==='intent.recover')return service.getIntent(previous.user_id,id);
   if(action==='intent.submit'){
    if(input.managed)return runtime.managed.submit(previous.user_id,id,z.string().min(64).max(90).parse(body.signature));
    const signature=await runtime.rawService.submit(previous.user_id,id,z.string().min(1).max(2000).parse(body.transaction));return {signature,status:(await runtime.service.getIntent(previous.user_id,id)).status};
   }
   if(input.managed)return runtime.managed.reconcile(previous.user_id,id);
   const current=await runtime.service.getIntent(previous.user_id,id);
   if(current.status==='prepared')await runtime.service.expireUnsigned(previous.user_id,id);
   else if(current.status==='submitted')await runtime.service.reconcile(previous.user_id,id);
   return runtime.service.getIntent(previous.user_id,id);
  }
  if(action.startsWith('order.')){
   const currency=input.currency??'SOL',payment=currency==='USDC'?dependencies.usdc:dependencies.sol,reconciler=currency==='USDC'?dependencies.usdcPayments:dependencies.payments;
   if(!reconciler||!payment&&!dependencies.allowMockConfirmation)throw new ProviderError('Payment method unavailable',404);
   if(action==='order.create'){
    const parsed=z.object({idempotencyKey:z.string().min(1).max(128),package:z.enum(['small','medium','plot-1000','plot-3000','plot-5000'])}).strict().parse(body);
    const units=parsed.package==='small'?'600':parsed.package==='medium'?'400':PLOT_PACKAGES[parsed.package].plot;
    return reconciler.create({id:hash(actor.id,parsed.idempotencyKey),wallet,amount:units});
   }
   if(action==='order.pending'){
    const table=currency==='USDC'?'plot_usdc_payments':'plot_sol_payments';
    const {rows}=await database.query(`SELECT payment.id,payment.amount::text,payment.status,payment.signature,source.payment_signature FROM plot_private.plot_payment_orders payment JOIN plot_private.${table} source ON source.namespace=payment.namespace AND source.id=payment.id WHERE payment.namespace=$1 AND payment.wallet=$2 AND payment.status<>'finalized' ORDER BY payment.updated_at`,[database.namespace,wallet]);return {orders:rows};
   }
   const id=await recoverPaymentId(database,wallet,z.string().min(1).max(128).parse(input.id),actor.id);
   if(action==='order.mock-confirm'){if(!dependencies.allowMockConfirmation)throw new ProviderError('Unavailable',404);await dependencies.mock.confirm(id,wallet);return {status:'paid',simulated:true};}
   if(action==='order.prepare'){if(!payment)throw new ProviderError('Payment method unavailable',404);return payment.prepare(id,wallet);}
   if(action==='order.confirm'||action==='order.recover'&&body.signature){if(!payment)throw new ProviderError('Payment method unavailable',404);await payment.confirm(id,wallet,z.string().min(64).max(90).parse(body.signature));}
   return reconciler.reconcile(id);
  }
  if(action==='payment.broadcast'){
   if(!dependencies.sol)throw new ProviderError('SOL payments unavailable',404);
   try{return {signature:await dependencies.sol.broadcast(wallet,z.string().min(64).max(3000).parse(body.transaction))};}catch(error){if(error instanceof SolPreflightRejectedError)throw new ProviderError(error.message,422,'preflight_rejected');throw error;}
  }
  if(action==='payment.expired-absent'){
   if(!dependencies.sol)throw new ProviderError('SOL payments unavailable',404);
   return {expiredAbsent:await dependencies.sol.expiredAbsent(z.string().min(80).max(90).parse(body.signature),z.string().min(32).max(48).parse(body.blockhash))};
  }
  throw new ProviderError('This provider requires Solana signing',400);
 };
 const report=analytics?.enabled?operationReporter(analytics,database,sponsorPool,runtime.program):undefined;
 const invoke=async(action:ProviderAction,actor:MarketActor,input:ProviderInput)=>{
  const result=await perform(action,actor,input);
  void report?.(action,actor,input,result);
  return result;
 };
 return {
  config:{id:'solana-devnet',network:env.PLOT_TEST_NETWORK??'devnet',asset:{id:runtime.mint.toBase58(),symbol:'PLOT',decimals:0},execution:'solana',program:runtime.program.toBase58(),mint:runtime.mint.toBase58()},packages:offers,
  account:(wallet,only)=>chain.account(wallet,only),marketView:(broadcaster,prediction)=>chain.marketView(broadcaster,prediction),marketViews:(refs,o)=>chain.marketViews(refs,o?.commitment),marketIdentity:twitchMarketHash,lifecycle:chain,invoke,
  managedWalletConfig:()=>{if(!crossmint)throw new ProviderError('Crossmint is not configured',503);return {provider:'crossmint',clientApiKey:crossmint.clientApiKey,environment:crossmint.environment,chain:'solana',network:'devnet'};},
  paymentBalance:async wallet=>String(await usdcBalanceUnits(runtime.connection,wallet)),blockhash:()=>runtime.connection.getLatestBlockhash('confirmed'),
  solWalletBalances:async()=>{
   const wallets=[['resolver',runtime.wallets.resolver],['payment',runtime.wallets.payment],['sponsor',runtime.wallets.sponsor]] as const;
   const accounts=await runtime.connection.getMultipleAccountsInfo(wallets.map(([,wallet])=>wallet),'confirmed');
   return wallets.map(([role],index)=>({role,lamports:BigInt(accounts[index]?.lamports??0)}));
  },
  topUpUsdc:async(wallet,receiptEmail,requiredUnits)=>{
   if(!crossmint)throw new ProviderError('Crossmint is not configured',503);
   return createUsdcTopUpOrder(crossmint,{wallet,receiptEmail,requiredUnits,balanceUnits:await usdcBalanceUnits(runtime.connection,wallet)});
  },
  buyUsdc:async(wallet,receiptEmail,units)=>{
   if(!crossmint)throw new ProviderError('Crossmint is not configured',503);
   return createUsdcTopUpOrder(crossmint,{wallet,receiptEmail,requiredUnits:units,balanceUnits:0n});
  },
  onramp:async(wallet,input)=>{if(!crossmint)throw new ProviderError('Crossmint is not configured',503);const pack=z.enum(Object.keys(PLOT_PACKAGES) as [NewPlotPackageId,...NewPlotPackageId[]]).parse(input.package);return createOnrampOrder(crossmint,{wallet,package:pack,receiptEmail:input.receiptEmail,balanceUnits:await usdcBalanceUnits(runtime.connection,wallet)});},close:runtime.close,
 };
}
