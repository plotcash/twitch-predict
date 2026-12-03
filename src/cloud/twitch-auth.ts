import {TwitchAuth} from '../twitch-auth.js';
import type {IdentityStore} from '../identity.js';
import type {Database} from './database.js';
import {OAuthFlows} from './oauth-flows.js';
export class CloudTwitchAuth {
 private flows:OAuthFlows;
 constructor(private accounts:IdentityStore,private database:Database,private config:ConstructorParameters<typeof TwitchAuth>[1],private request:typeof fetch=fetch){this.flows=new OAuthFlows(database,'twitch');}
 get configured(){return !!this.config.clientId&&!!this.config.clientSecret;}
 private instance(){return new TwitchAuth(this.accounts,this.config,this.request);}
 async start(token?:string){const auth=this.instance(),result=await auth.start(token),state=new URL(result.url).searchParams.get('state')!;await this.flows.save(state,'flow',auth.exportState().flows[state]);return result;}
 async callback(state:string,cookie:string,code:string|undefined,denied=false){
  const flow=await this.flows.consume(state,'flow',cookie);
  if(denied||!code||code.length>2048)throw new Error('Twitch connection canceled or invalid');
  const auth=this.instance(),ticket=await auth.exchange(flow,code);await this.flows.save(ticket,'ticket',auth.exportState().pending[ticket]);return ticket;
 }
 complete(token:string|undefined,ticket:string,cookie:string){return this.database.transaction(async()=>{
  const pending=await this.flows.consume(ticket,'ticket',cookie);if(!pending.identity?.login)throw new Error('Invalid Twitch ticket');
  const auth=this.instance();auth.importState({flows:{},pending:{[ticket]:{...pending,identity:{...pending.identity,login:pending.identity.login}}}});return auth.complete(token,ticket,cookie);
 });}
}
