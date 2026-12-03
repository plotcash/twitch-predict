import type {GoogleIdentity} from '../identity.js';
import {tokenHash} from './accounts.js';
import type {Database} from './database.js';
export type OAuthFlow={cookieHash:string;expires:number;accountId?:string;wallet?:string;nonceHash?:string;kind?:'account'|'channel';twitchId?:string;identity?:(GoogleIdentity&{login?:string})};
export class OAuthFlows {
 constructor(readonly database:Database,readonly provider:string){}
 async save(id:string,stage:'flow'|'ticket',flow:OAuthFlow){
  await this.database.query('DELETE FROM plot_private.oauth_flows WHERE namespace=$1 AND provider=$2 AND expires_at<=now()',[this.database.namespace,this.provider]);
  await this.database.query(`INSERT INTO plot_private.oauth_flows(namespace,provider,id,stage,cookie_hash,expires_at,account_id,wallet,nonce_hash,kind,twitch_id,subject,login,display_name,email,linked_at)
   VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16)`,[this.database.namespace,this.provider,id,stage,flow.cookieHash,new Date(flow.expires),flow.accountId??null,flow.wallet??null,flow.nonceHash??null,flow.kind??null,flow.twitchId??null,flow.identity?.id??null,flow.identity?.login??null,flow.identity?.displayName??null,flow.identity?.email??null,flow.identity?.linkedAt??null]);
 }
 async consume(id:string,stage:'flow'|'ticket',cookie:string):Promise<OAuthFlow>{
  if(!cookie)throw new Error('The connection expired or belongs to another browser');
  const {rows}=await this.database.query('DELETE FROM plot_private.oauth_flows WHERE namespace=$1 AND provider=$2 AND id=$3 AND stage=$4 AND cookie_hash=$5 AND expires_at>now() RETURNING *',[this.database.namespace,this.provider,id,stage,tokenHash(cookie)]);
  const row=rows[0];if(!row)throw new Error('The connection expired or belongs to another browser');
  return {cookieHash:row.cookie_hash,expires:row.expires_at.getTime(),accountId:row.account_id??undefined,wallet:row.wallet??undefined,nonceHash:row.nonce_hash??undefined,kind:row.kind??undefined,twitchId:row.twitch_id??undefined,
   ...(row.subject?{identity:{id:row.subject,login:row.login??undefined,displayName:row.display_name,email:row.email??undefined,linkedAt:row.linked_at.toISOString()}}:{})};
 }
}
