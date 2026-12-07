export const SESSION_ENDED_NOTICE='Your session ended. Sign in again.';

/**
 * A session ended (expired or closed from another device) when the read carried a token, the server
 * answered 401 and nobody replaced that token meanwhile. `client.me()` clears the token it sent on a
 * 401, so `current` is usually null; a different token means a new sign-in is under way.
 */
export function sessionEnded(sent:string|null|undefined,error:unknown,current:string|null|undefined):boolean{
 if(!sent||(error as {status?:number}|null)?.status!==401)return false;
 return !current||current===sent;
}

/** Best-effort: ends the managed provider session in this browser. Never throws. */
export async function endProviderSession(logout:()=>Promise<void>):Promise<void>{
 try{await logout();}catch{/* The Plot session is already gone; the sign-in screen shows anyway. */}
}
