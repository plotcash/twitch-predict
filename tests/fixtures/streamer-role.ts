import type {Database} from '../../src/cloud/database.js';
import type {Accounts} from '../../src/cloud/accounts.js';
export async function grantStreamer(accounts:Accounts,token:string,database:Database=accounts.database){
 const {id}=await accounts.me(token);
 await database.query('INSERT INTO plot_private.identity_roles(namespace,account_id,is_streamer) VALUES($1,$2,true) ON CONFLICT(namespace,account_id) DO UPDATE SET is_streamer=true',[database.namespace,id]);
}
