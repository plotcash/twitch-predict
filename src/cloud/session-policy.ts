/** How long an account session lasts; see docs/account-sessions.md. */
export type SessionPolicy={readonly idleMs:number;readonly maxMs:number;readonly touchMs:number};
export const DEFAULT_SESSION_IDLE_HOURS=720;
export const DEFAULT_SESSION_MAX_HOURS=2160;
const hour=3_600_000;
function hours(env:NodeJS.ProcessEnv,key:string,fallback:number){
 const value=env[key];if(value===undefined||value==='')return fallback;
 if(!/^[1-9][0-9]{0,5}$/.test(value))throw new Error(`Invalid ${key}`);
 return Number(value);
}
/** Reads PLOT_SESSION_IDLE_HOURS and PLOT_SESSION_MAX_HOURS (missing or empty means the default). Invalid values throw. */
export function sessionPolicy(env:NodeJS.ProcessEnv=process.env):SessionPolicy{
 const idleMs=hours(env,'PLOT_SESSION_IDLE_HOURS',DEFAULT_SESSION_IDLE_HOURS)*hour,maxMs=hours(env,'PLOT_SESSION_MAX_HOURS',DEFAULT_SESSION_MAX_HOURS)*hour;
 if(maxMs<idleMs)throw new Error('Invalid PLOT_SESSION_MAX_HOURS');
 return {idleMs,maxMs,touchMs:Math.min(hour,idleMs/2)};
}
