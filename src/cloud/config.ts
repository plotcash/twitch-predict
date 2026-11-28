import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';
const manifest=JSON.parse(readFileSync('extension/manifest.json','utf8')); 
export function cloudConfig(env:NodeJS.ProcessEnv=process.env){
 const validateOrigin=(raw:string,label:string)=>{
  const parsed=new URL(raw);
  const localTest=env.PLOT_E2E_LOCAL_ORIGIN==='true'&&['localnet','devnet'].includes(env.PLOT_TEST_NETWORK??'')&&parsed.protocol==='http:'&&['127.0.0.1','localhost','[::1]'].includes(parsed.hostname);
  if((parsed.protocol!=='https:'&&!localTest)||parsed.origin!==raw||parsed.username||parsed.password)throw new Error(`${label} debe ser un origen HTTPS canónico`);
  return parsed.origin;
 };
 const canonicalOrigin=validateOrigin(env.AUTH_ORIGIN??'','AUTH_ORIGIN');
 const extraOrigins=(env.ALLOWED_ORIGINS??'').split(',').map(s=>s.trim()).filter(Boolean).map(raw=>validateOrigin(raw,'ALLOWED_ORIGINS'));
 const origins=[...new Set([canonicalOrigin,...extraOrigins])];
 const channels=(env.PLOT_CHANNELS??'').split(',').map(s=>s.trim().toLowerCase()).filter(Boolean);
 if(channels.some(c=>! /^[a-z0-9_]{1,40}$/.test(c)))throw new Error('PLOT_CHANNELS inválido');
 if(!env.DATABASE_URL)throw new Error('Falta DATABASE_URL');
 const directDatabase=env.DIRECT_DATABASE_URL?.trim()||undefined;
 if(directDatabase){const u=new URL(directDatabase);if(!['postgres:','postgresql:'].includes(u.protocol))throw new Error('DIRECT_DATABASE_URL inválida');}
 const extensionId=[...createHash('sha256').update(Buffer.from(manifest.key,'base64')).digest('hex').slice(0,32)].map(c=>String.fromCharCode(97+parseInt(c,16))).join('');
 // Chrome Web Store assigns its own ID; keep the unpacked beta ID supported too.
 const extensionIds=[extensionId,'gedkjfnfpjploiedjaljkmdhoolajhbd'];
 return {origin:canonicalOrigin,origins,channels,extensionId,extensionIds,environment:{...env,PLOT_CLOUD:'1'},database:env.DATABASE_URL,directDatabase,namespace:env.PLOT_NAMESPACE??'plot-staging'};
}
