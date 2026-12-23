import type {Database,WorkerHeartbeat} from './database.js';
export const DEFAULT_WORKER_STALE_SECONDS=60;
export type WorkerState='active'|'idle'|'stale';
/** The worker renews its lease every 8 s; a lease row older than this many seconds means its loop stopped. */
export function workerStaleSeconds(env:NodeJS.ProcessEnv=process.env){const seconds=Number(env.PLOT_WORKER_STALE_SECONDS);return Number.isFinite(seconds)&&seconds>0?seconds:DEFAULT_WORKER_STALE_SECONDS;}
export function workerState(heartbeat:Pick<WorkerHeartbeat,'active'|'age_seconds'>|null,staleSeconds:number):WorkerState{return !heartbeat?'idle':!heartbeat.active||heartbeat.age_seconds>staleSeconds?'stale':'active';}
export async function workerHealth(database:Database,env:NodeJS.ProcessEnv=process.env){
 const heartbeat=await database.heartbeat(),staleSeconds=workerStaleSeconds(env),worker=workerState(heartbeat,staleSeconds);
 return {ok:worker==='active',worker,staleSeconds,heartbeat:heartbeat?.heartbeat??null};
}
