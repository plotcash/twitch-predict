import {ImapFlow} from 'imapflow';
import {simpleParser,type AddressObject} from 'mailparser';
import type {Inbox} from './accounts.js';

// Reads Crossmint's emailed codes (sign-in and "Confirm it's you") from the IMAP mailbox of tests/live/accounts.ts.
// A code is never printed: it only goes from the email to the field.

/** What the code search needs from one email. */
export type Mail={to:string[];received:Date;subject:string;text:string};

/** Received this long before the request still counts: mail servers and this machine disagree by a few seconds. */
export const CLOCK_SKEW_MS=30_000;
const addresses=(field:AddressObject|AddressObject[]|undefined)=>[field??[]].flat().flatMap(o=>o.value.map(a=>a.address??'')).filter(Boolean);
const SIX_DIGITS=/(?<![#\w&=/])\d{6}(?![\w])/;
const NEAR_CODE=[/\bcode\b\D{0,40}?(?<![#\w&=/])(\d{3}[ -]?\d{3})(?![\w-])/i,/(?<![#\w&=/])(\d{3}[ -]?\d{3})(?![\w-])\D{0,20}\b(?:is your|code)\b/i];
/** A six-digit code: one next to the word "code" first (also written "123 456"), then any standalone one. URLs never count. */
function codeIn(texts:string[]):string|null{
 const clean=texts.map(t=>t.replace(/\bhttps?:\/\/\S+/gi,' '));
 for(const pattern of NEAR_CODE)for(const t of clean){const m=t.match(pattern);if(m)return m[1]!.replace(/\D/g,'');}
 for(const t of clean){const m=t.match(SIX_DIGITS);if(m)return m[0];}
 return null;
}

/** The visible text of an email body: tags, styles and entities out, so a CSS color like #123456 is never a code. */
export function visibleText(html:string):string{
 return html.replace(/<(style|script|head)[\s\S]*?<\/\1>/gi,' ').replace(/<[^>]+>/g,' ').replace(/&nbsp;/g,' ').replace(/&#?\w+;/g,' ').replace(/\s+/g,' ');
}

/** The newest six-digit code sent to `to` since `since` and not in `used`: next to the word "code" in the subject or body first, then any standalone one. */
export function findCode(mails:Mail[],o:{to:string;since:number;used?:ReadonlySet<string>}):string|null{
 const to=o.to.toLowerCase();
 const fresh=mails.filter(m=>m.to.some(a=>a.toLowerCase()===to)&&m.received.getTime()>=o.since-CLOCK_SKEW_MS).sort((a,b)=>b.received.getTime()-a.received.getTime());
 for(const mail of fresh){
  const code=codeIn([mail.subject,mail.text]);
  if(code&&!o.used?.has(code))return code;
 }
 return null;
}

async function fetchMails(client:ImapFlow,mailbox:string,to:string,since:number):Promise<Mail[]>{
 await client.connect();
 const lock=await client.getMailboxLock(mailbox);
 try{
  const uids=await client.search({to,since:new Date(since-CLOCK_SKEW_MS-24*3600_000)},{uid:true});
  if(!uids||uids.length===0)return [];
  const mails:Mail[]=[];
  for await(const message of client.fetch(uids.slice(-20),{source:true,internalDate:true},{uid:true})){
   if(!message.source)continue;
   const parsed=await simpleParser(message.source);
   const received=message.internalDate instanceof Date?message.internalDate:new Date(message.internalDate??parsed.date??0);
   mails.push({to:[...addresses(parsed.to),...addresses(parsed.cc)],received,subject:parsed.subject??'',text:parsed.text||visibleText(typeof parsed.html==='string'?parsed.html:'')});
  }
  return mails;
 }finally{lock.release();}
}

/** One IMAP read: the emails addressed to `to` received since `since`. A failure names only the IMAP code: the original error is dropped, so no server reply or credential reaches the log. */
export async function readMails(inbox:Inbox,to:string,since:number):Promise<Mail[]>{
 const client=new ImapFlow({host:inbox.host,port:inbox.port,secure:inbox.secure,auth:{user:inbox.user,pass:inbox.password},logger:false});
 client.on('error',()=>{});
 const mails=await fetchMails(client,inbox.mailbox,to,since).catch((error:unknown)=>{
  const code=(error as {serverResponseCode?:unknown;code?:unknown}|null);
  const name=[code?.serverResponseCode,code?.code].find(v=>typeof v==='string');
  return new Error(`inbox: could not read ${inbox.mailbox} on ${inbox.host}${name?` (${name})`:''}`);
 });
 await client.logout().catch(()=>{});
 if(mails instanceof Error)throw mails;
 return mails;
}

/** Polls the mailbox every 5 s until a fresh code for `to` arrives; a failed read is retried. Throws after `ms`, with the last read failure. Marks the code used. */
export async function waitForCode(inbox:Inbox,o:{to:string;since:number;ms:number;used:Set<string>;read?:typeof readMails;sleep?:(ms:number)=>Promise<void>}):Promise<string>{
 const read=o.read??readMails,sleep=o.sleep??(ms=>new Promise(r=>setTimeout(r,ms)));
 const deadline=Date.now()+o.ms;
 let failure:Error|null=null;
 for(;;){
  const mails=await read(inbox,o.to,o.since).catch((error:Error)=>{failure=error;return [];});
  const code=findCode(mails,o);
  if(code){o.used.add(code);return code;}
  if(Date.now()>=deadline)throw new Error(`no Crossmint code reached the inbox in ${Math.round(o.ms/1000)} s${failure?`; last read: ${(failure as Error).message}`:''}`);
  await sleep(5000);
 }
}
