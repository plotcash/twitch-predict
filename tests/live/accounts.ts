import {existsSync,readFileSync,statSync} from 'node:fs';
import {homedir} from 'node:os';
import {join,relative,resolve,isAbsolute,sep} from 'node:path';
import {z} from 'zod';
import type {LiveRole} from './profiles.js';

// The emails the live suite signs in with and the IMAP mailbox where Crossmint's codes for them arrive.
// It lives outside the repository (PLOT_LIVE_ACCOUNTS, default ~/.plot-live/accounts.json) and is never printed.
// Without `inbox`, the codes come from PLOT_LIVE_OTP_FILE, written by whoever reads the mailbox.
const schema=z.object({
 inbox:z.object({host:z.string().min(1),port:z.number().int().positive().default(993),secure:z.boolean().default(true),user:z.string().min(1),password:z.string().min(1),mailbox:z.string().min(1).default('INBOX')}).strict().optional(),
 emails:z.object({streamer:z.email().optional(),viewer:z.email().optional(),counter:z.email().optional()}).strict(),
}).strict();
export type LiveAccounts=z.infer<typeof schema>;
export type Inbox=NonNullable<LiveAccounts['inbox']>;

export const accountsPath=(env:Record<string,string|undefined>=process.env)=>env.PLOT_LIVE_ACCOUNTS||join(env.PLOT_LIVE_PROFILES??join(homedir(),'.plot-live'),'accounts.json');

/** True when `path` lies inside `repo`, where a secret could be committed. */
export function insideRepo(path:string,repo:string=process.cwd()){
 const inside=relative(resolve(repo),resolve(path));
 return inside!=='..'&&!inside.startsWith(`..${sep}`)&&!isAbsolute(inside);
}

/** True when users other than the owner can read or write `path` (never on Windows, which has no such bits). */
export const openToOthers=(path:string)=>process.platform!=='win32'&&(statSync(path).mode&0o077)!==0;

/** null without the file. A file inside the repository, readable by others or invalid fails naming the rule, never a value. */
export function loadAccounts(path:string,repo:string=process.cwd()):LiveAccounts|null{
 if(!existsSync(path))return null;
 if(insideRepo(path,repo))throw new Error(`${path} is inside the repository: keep the live accounts file outside it (PLOT_LIVE_ACCOUNTS)`);
 if(openToOthers(path))throw new Error(`${path} is readable by other users: run chmod 600 on it`);
 let raw:unknown;
 try{raw=JSON.parse(readFileSync(path,'utf8'));}catch{throw new Error(`${path} is not valid JSON`);}
 const parsed=schema.safeParse(raw);
 if(!parsed.success)throw new Error(`${path} is invalid: ${parsed.error.issues.map(i=>`${i.path.join('.')||'(root)'} ${i.code}`).join(', ')}`);
 return parsed.data;
}

/** The email a role signs in with, or null when the file does not name one. */
export const emailOf=(accounts:LiveAccounts|null,role:LiveRole)=>accounts?.emails[role]??null;
