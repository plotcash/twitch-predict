import {Auth} from '../auth.js';
import type {CrossmintSessionVerifier} from '../crossmint-session.js';
import type {Accounts} from './accounts.js';
import type {Database} from './database.js';
export class CloudAuth {
 constructor(private accounts:Accounts,private database:Database,private crossmintVerifier?:CrossmintSessionVerifier){}
 async challenge(wallet:string,origin:string,preferredToken?:string){
  const preferred=preferredToken?await this.accounts.me(preferredToken).catch(()=>null):null;
  const auth=new Auth(this.accounts),result=await auth.challenge(wallet,origin);
  const challenge=auth.exportState().challenges[result.challengeId];
  await this.database.query('DELETE FROM plot_private.auth_challenges WHERE namespace=$1 AND expires_at<=now()',[this.database.namespace]);
  await this.database.query('INSERT INTO plot_private.auth_challenges(namespace,id,wallet,origin,message,expires_at,account_id) VALUES($1,$2,$3,$4,$5,$6,$7)',[this.database.namespace,challenge.id,wallet,origin,challenge.message,new Date(challenge.expires),preferred?.id??null]);return result;
 }
 authenticate(id:string,signature:string,origin:string){return this.database.transaction(async()=>{
  const {rows}=await this.database.query('SELECT * FROM plot_private.auth_challenges WHERE namespace=$1 AND id=$2 AND expires_at>now() FOR UPDATE',[this.database.namespace,id]);
  const row=rows[0];if(!row)throw new Error('The signature expired. Reconnect your wallet.');
  const identity=Object.create(this.accounts) as Accounts;
  identity.walletLogin=(wallet:string)=>this.accounts.walletLoginForAccount(wallet,row.account_id??undefined);
  const verifier=new Auth(identity);verifier.importState({challenges:{[id]:{id,address:row.wallet,origin:row.origin,message:row.message,expires:row.expires_at.getTime()}}});
  const result=await verifier.authenticate(id,signature,origin);
  await this.database.query('DELETE FROM plot_private.auth_challenges WHERE namespace=$1 AND id=$2',[this.database.namespace,id]);return result;
 });}
 async crossmintSession(jwt:string){if(!this.crossmintVerifier)throw new Error('Crossmint is not configured');const proof=await this.crossmintVerifier(jwt);return this.accounts.walletLogin(proof.wallet);}
}
