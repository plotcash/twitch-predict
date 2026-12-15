import type {Database} from '../database.js';

export const SOL_WALLET_ROLES=['resolver','payment','sponsor'] as const;
export type SolWalletRole=typeof SOL_WALLET_ROLES[number];
/** A live balance read. The address stays inside the provider and never reaches logs or HTTP. */
export type SolWalletReading={role:SolWalletRole;lamports:bigint};
export type SolBalanceStatus=SolWalletReading&{thresholdLamports:bigint;low:boolean;burnLamportsPerDay:bigint|null;daysLeft:number|null;checkedAt:number};
export type SolBalanceSample={lamports:bigint;observedAt:number};

export const DEFAULT_SOL_BALANCE_ALERT_LAMPORTS=1_000_000_000n;
export const SOL_BALANCE_RATE_WINDOW_MS=24*60*60_000;
export const SOL_BALANCE_SAMPLE_RETENTION_MS=7*24*60*60_000;
export const SOL_BALANCE_CHECK_INTERVAL_MS=10*60_000;

/** `PLOT_SOL_BALANCE_ALERT_LAMPORTS` in lamports; absent means 1 SOL. */
export function solBalanceAlertThreshold(env:NodeJS.ProcessEnv=process.env):bigint{
 const raw=env.PLOT_SOL_BALANCE_ALERT_LAMPORTS;
 if(raw===undefined||raw==='')return DEFAULT_SOL_BALANCE_ALERT_LAMPORTS;
 if(!/^(0|[1-9][0-9]*)$/.test(raw)||raw.length>20)throw new Error('Invalid PLOT_SOL_BALANCE_ALERT_LAMPORTS');
 return BigInt(raw);
}

export function isSolBalanceLow(lamports:bigint,thresholdLamports:bigint){
 return lamports<thresholdLamports;
}

/** Net burn per day and remaining days from the oldest sample inside the window; no net burn or no history leaves days unknown. */
export function estimateSolBurn(current:{lamports:bigint;observedAt:number},history:readonly SolBalanceSample[],windowMs=SOL_BALANCE_RATE_WINDOW_MS){
 const baseline=history.filter(sample=>sample.observedAt<current.observedAt&&sample.observedAt>=current.observedAt-windowMs)
  .sort((a,b)=>a.observedAt-b.observedAt)[0];
 if(!baseline)return {burnLamportsPerDay:null,daysLeft:null};
 const elapsed=current.observedAt-baseline.observedAt;
 if(elapsed<=0)return {burnLamportsPerDay:null,daysLeft:null};
 const spent=baseline.lamports-current.lamports;
 if(spent<=0n)return {burnLamportsPerDay:0n,daysLeft:null};
 const burnLamportsPerDay=spent*86_400_000n/BigInt(elapsed);
 if(burnLamportsPerDay<=0n)return {burnLamportsPerDay:0n,daysLeft:null};
 return {burnLamportsPerDay,daysLeft:solDaysLeft(current.lamports,burnLamportsPerDay)};
}

export function solDaysLeft(lamports:bigint,burnLamportsPerDay:bigint|null):number|null{
 if(burnLamportsPerDay===null||burnLamportsPerDay<=0n)return null;
 return Math.round(Number(lamports)/Number(burnLamportsPerDay)*100)/100;
}

/** Reads prior samples, stores the new reading and logs one line per wallet below its threshold. */
export async function checkSolBalances(database:Database,readings:readonly SolWalletReading[],options:{thresholdLamports:bigint;now?:number;windowMs?:number;log?:(line:string)=>void}):Promise<SolBalanceStatus[]>{
 const now=options.now??Date.now(),windowMs=options.windowMs??SOL_BALANCE_RATE_WINDOW_MS,roles=readings.map(reading=>reading.role);
 if(!readings.length)return [];
 if(new Set(roles).size!==roles.length)throw new Error('Duplicate SOL wallet role');
 if(readings.some(reading=>reading.lamports<0n))throw new Error('Invalid SOL balance');
 const {rows}=roles.length?await database.query<{wallet:SolWalletRole;lamports:string;observed_at:Date}>(
  `SELECT wallet,lamports::text AS lamports,observed_at FROM plot_private.plot_sol_balance_samples
   WHERE namespace=$1 AND wallet=ANY($2::text[]) AND observed_at>=$3 AND observed_at<$4 ORDER BY wallet,observed_at`,
  [database.namespace,roles,new Date(now-windowMs),new Date(now)],
 ):{rows:[]};
 const history=new Map<SolWalletRole,SolBalanceSample[]>(roles.map(role=>[role,[]]));
 for(const row of rows)history.get(row.wallet)?.push({lamports:BigInt(row.lamports),observedAt:row.observed_at.getTime()});
 const statuses:SolBalanceStatus[]=readings.map(reading=>{
  const estimate=estimateSolBurn({lamports:reading.lamports,observedAt:now},history.get(reading.role)??[],windowMs);
  return {role:reading.role,lamports:reading.lamports,thresholdLamports:options.thresholdLamports,low:isSolBalanceLow(reading.lamports,options.thresholdLamports),...estimate,checkedAt:now};
 });
 await database.transaction(async()=>{
  for(const status of statuses)await database.query(
   `INSERT INTO plot_private.plot_sol_balance_samples(namespace,wallet,lamports,threshold_lamports,burn_lamports_per_day,low,observed_at)
    VALUES($1,$2,$3,$4,$5,$6,$7)
    ON CONFLICT(namespace,wallet,observed_at) DO UPDATE SET lamports=EXCLUDED.lamports,threshold_lamports=EXCLUDED.threshold_lamports,burn_lamports_per_day=EXCLUDED.burn_lamports_per_day,low=EXCLUDED.low`,
   [database.namespace,status.role,status.lamports.toString(),status.thresholdLamports.toString(),status.burnLamportsPerDay?.toString()??null,status.low,new Date(now)]);
  await database.query('DELETE FROM plot_private.plot_sol_balance_samples WHERE namespace=$1 AND observed_at<$2',[database.namespace,new Date(now-SOL_BALANCE_SAMPLE_RETENTION_MS)]);
 });
 const log=options.log??(line=>console.warn(line));
 for(const status of statuses.filter(status=>status.low))log(JSON.stringify({event:'sol_balance_low',wallet:status.role,lamports:status.lamports.toString(),thresholdLamports:status.thresholdLamports.toString(),daysLeft:status.daysLeft,checkedAt:new Date(status.checkedAt).toISOString()}));
 return statuses;
}
