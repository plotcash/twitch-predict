import {validateAPIKey,verifyCrossmintJwt} from '@crossmint/server-sdk';

export type CrossmintEnvironment='staging'|'production';
export type CrossmintConfig={clientApiKey:string;serverApiKey:string;projectId:string;environment:CrossmintEnvironment};
export type CrossmintSessionProof={userId:string;wallet:string};
/** Turns a Crossmint session JWT into the Solana wallet Crossmint holds for that user. */
export type CrossmintSessionVerifier=(jwt:string)=>Promise<CrossmintSessionProof>;

const BASE:Record<CrossmintEnvironment,string>={staging:'https://staging.crossmint.com',production:'https://www.crossmint.com'};
const base58Address=/^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const jwtShape=/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/;

/**
 * Reads Crossmint keys from the environment. Both keys must belong to the same project and
 * environment; only staging is accepted until production is explicitly enabled.
 */
export function crossmintConfig(env:NodeJS.ProcessEnv=process.env):CrossmintConfig|null{
  const clientApiKey=env.CROSSMINT_CLIENT_API_KEY?.trim()??'',serverApiKey=env.CROSSMINT_SERVER_API_KEY?.trim()??'';
  if(!clientApiKey||!serverApiKey)return null;
  const client=validateAPIKey(clientApiKey),server=validateAPIKey(serverApiKey);
  if(!client.isValid||!server.isValid)throw new Error('Las API keys de Crossmint no son válidas.');
  if(client.usageOrigin!=='client'||server.usageOrigin!=='server')throw new Error('Configurá una key cliente (ck_) y una key servidor (sk_) de Crossmint.');
  if(client.projectId!==server.projectId||client.environment!==server.environment)throw new Error('Las keys de Crossmint son de proyectos o entornos distintos.');
  if(client.environment!=='staging')throw new Error('Sólo está habilitado el entorno staging de Crossmint.');
  return {clientApiKey,serverApiKey,projectId:server.projectId,environment:'staging'};
}

export function crossmintBaseUrl(environment:CrossmintEnvironment){return BASE[environment];}

type Dependencies={
  verifyJwt?:(jwt:string)=>Promise<{sub?:unknown}>;
  request?:typeof fetch;
};

/**
 * The client never names its wallet: the server verifies the JWT (signature, expiry, audience =
 * project) and then asks Crossmint for the `me` wallet with that same JWT, so Crossmint resolves
 * the wallet of the token's holder. A `userId:<sub>` locator does not work: wallets created on
 * login are owned by the login identity (e.g. `email:...`), which the JWT does not carry.
 */
export function createCrossmintSessionVerifier(config:CrossmintConfig,dependencies:Dependencies={}):CrossmintSessionVerifier{
  const base=crossmintBaseUrl(config.environment);
  const verifyJwt=dependencies.verifyJwt??(jwt=>verifyCrossmintJwt(jwt,`${base}/.well-known/jwks.json`,{audience:config.projectId}));
  const request=dependencies.request??fetch;
  return async jwt=>{
    if(typeof jwt!=='string'||jwt.length>8192||!jwtShape.test(jwt))throw new Error('La sesión de Crossmint no es válida.');
    let payload:{sub?:unknown};
    try{payload=await verifyJwt(jwt);}catch{throw new Error('La sesión de Crossmint no es válida o venció. Volvé a entrar.');}
    const userId=typeof payload.sub==='string'?payload.sub:'';
    if(!/^[A-Za-z0-9_.@:-]{1,200}$/.test(userId))throw new Error('La sesión de Crossmint no identifica al usuario.');
    const response=await request(`${base}/api/2025-06-09/wallets/me:solana:smart`,{headers:{'X-API-KEY':config.clientApiKey,Authorization:`Bearer ${jwt}`},signal:AbortSignal.timeout(10_000)});
    if(response.status===404)throw new Error('Tu cuenta todavía no tiene una wallet Solana. Volvé a intentar en unos segundos.');
    if(!response.ok)throw new Error('No se pudo consultar la wallet de Crossmint.');
    const wallet=await response.json().catch(()=>null) as {address?:unknown;chainType?:unknown;type?:unknown}|null;
    if(!wallet||typeof wallet.address!=='string'||!base58Address.test(wallet.address))throw new Error('Crossmint devolvió una wallet inválida.');
    if((wallet.chainType!==undefined&&wallet.chainType!=='solana')||(wallet.type!==undefined&&wallet.type!=='smart'))throw new Error('La wallet de Crossmint no es una smart wallet Solana.');
    return {userId,wallet:wallet.address};
  };
}
