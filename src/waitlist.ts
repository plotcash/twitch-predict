import {z} from 'zod';
import type {Database} from './cloud/database.js';
export class Waitlist {
 constructor(private database:Database){}
 /** True when the email was not on the list yet. */
 async join(input:unknown){const email=z.string().trim().max(254).email().transform(value=>value.toLowerCase()).parse(input);const {rowCount}=await this.database.query('INSERT INTO plot_private.waitlist(namespace,email) VALUES($1,$2) ON CONFLICT DO NOTHING',[this.database.namespace,email]);return !!rowCount;}
}
