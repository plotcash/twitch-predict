export function cloudConfig(env:NodeJS.ProcessEnv=process.env){
 const validateOrigin=(raw:string,label:string)=>{
  const parsed=new URL(raw);
  const localTest=env.PLOT_E2E_LOCAL_ORIGIN==='true'&&['localnet','devnet'].includes(env.PLOT_TEST_NETWORK??'')&&parsed.protocol==='http:'&&(['127.0.0.1','localhost','[::1]'].includes(parsed.hostname)||parsed.hostname.endsWith('.localhost'));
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
 // Twitch EventSub only accepts webhooks on port 443: a deployment served on another port (the hackathon preview on :8443)
 // receives them through a separate HTTPS origin. Both the API and the worker (which registers the subscriptions) use it.
 const botWebhookOrigin=env.TWITCH_BOT_WEBHOOK_ORIGIN?.trim()?validateOrigin(env.TWITCH_BOT_WEBHOOK_ORIGIN.trim(),'TWITCH_BOT_WEBHOOK_ORIGIN'):undefined;
 return {origin:canonicalOrigin,origins,botWebhookOrigin,channels,environment:{...env,PLOT_CLOUD:'1'},database:env.DATABASE_URL,directDatabase,namespace:env.PLOT_NAMESPACE??'plot-staging'};
}
