import {test} from 'node:test';
import assert from 'node:assert/strict';
import {CLOCK_SKEW_MS,findCode,visibleText,waitForCode,type Mail} from './live/inbox.js';
import type {Inbox} from './live/accounts.js';

const t0=Date.parse('2026-12-08T12:00:00Z');
const mail=(o:Partial<Mail>&{at:number}):Mail=>({to:['counter+plot@example.com'],subject:'Your login code',text:'',received:new Date(o.at),...o});
const inbox:Inbox={host:'imap.example.com',port:993,secure:true,user:'live@example.com',password:'s3cret-app-password',mailbox:'INBOX'};

test('the code is the newest six-digit one sent to that address since the request',()=>{
 const mails=[
  mail({at:t0+5_000,text:'Use 111111 to sign in'}),
  mail({at:t0+20_000,text:'Use 222222 to sign in'}),
  mail({at:t0+30_000,to:['viewer@example.com'],text:'Use 333333 to sign in'}),
  mail({at:t0-CLOCK_SKEW_MS-1,text:'Use 444444 to sign in'}),
 ];
 assert.equal(findCode(mails,{to:'COUNTER+plot@example.com',since:t0}),'222222');
 assert.equal(findCode(mails,{to:'viewer@example.com',since:t0}),'333333');
 assert.equal(findCode(mails,{to:'streamer@example.com',since:t0}),null);
});

test('a code received a few seconds before the request still counts, an older one does not',()=>{
 assert.equal(findCode([mail({at:t0-CLOCK_SKEW_MS+1_000,text:'Code: 555555'})],{to:'counter+plot@example.com',since:t0}),'555555');
 assert.equal(findCode([mail({at:t0-CLOCK_SKEW_MS-1_000,text:'Code: 555555'})],{to:'counter+plot@example.com',since:t0}),null);
});

test('a code already typed is skipped, so a resend waits for the new one',()=>{
 const mails=[mail({at:t0+1_000,text:'Code 123456'}),mail({at:t0+9_000,text:'Code 654321'})];
 assert.equal(findCode(mails,{to:'counter+plot@example.com',since:t0,used:new Set(['654321'])}),'123456');
 assert.equal(findCode(mails,{to:'counter+plot@example.com',since:t0,used:new Set(['654321','123456'])}),null);
});

test('the subject wins over the body, and neither a CSS color nor a longer number is a code',()=>{
 assert.equal(findCode([mail({at:t0,subject:'987654 is your code',text:'Ref 123456'})],{to:'counter+plot@example.com',since:t0}),'987654');
 const html='<html><head><style>p{color:#123456}</style></head><body><p style="color:#abcdef">Order 12345678</p><p>Your code is <b>246810</b></p></body></html>';
 assert.equal(findCode([mail({at:t0,text:visibleText(html)})],{to:'counter+plot@example.com',since:t0}),'246810');
 assert.equal(findCode([mail({at:t0,text:'Order 12345678 on 2026-12-08'})],{to:'counter+plot@example.com',since:t0}),null);
});

test('a code next to the word "code" wins over other six-digit numbers, and a URL never counts',()=>{
 const at=(subject:string,text:string)=>findCode([mail({at:t0,subject,text})],{to:'counter+plot@example.com',since:t0});
 assert.equal(at('Order 202612','Your login code is 314159'),'314159');
 assert.equal(at('Sign in','Open https://example.com/verify?t=987654 or type 271828, your code'),'271828');
 assert.equal(at('Sign in','https://example.com/verify?t=987654'),null);
 assert.equal(at('Your code: 161803','Ref 123456'),'161803');
 assert.equal(at('Sign in','Your code is 141 421. It expires in 10 minutes.'),'141421');
});

test('waiting retries a failed read and returns the code once it arrives, marking it used',async()=>{
 let reads=0;const used=new Set<string>();
 const read=async()=>{reads++;if(reads===1)throw new Error('inbox: could not read INBOX on imap.example.com (ETIMEDOUT)');return reads<3?[]:[mail({at:Date.now(),text:'Code 135790'})];};
 const code=await waitForCode(inbox,{to:'counter+plot@example.com',since:Date.now(),ms:60_000,used,read,sleep:async()=>{}});
 assert.equal(code,'135790');assert.equal(reads,3);assert.ok(used.has('135790'));
});

test('waiting gives up after its time with the last read failure and never the credentials',async()=>{
 const read=async()=>{throw new Error('inbox: could not read INBOX on imap.example.com (AUTHENTICATIONFAILED)');};
 await assert.rejects(waitForCode(inbox,{to:'counter+plot@example.com',since:Date.now(),ms:0,used:new Set(),read,sleep:async()=>{}}),(error:Error)=>{
  assert.match(error.message,/^no Crossmint code reached the inbox in 0 s; last read: inbox: could not read INBOX on imap.example.com \(AUTHENTICATIONFAILED\)$/);
  assert.doesNotMatch(error.message,/s3cret|live@example.com/);
  return true;
 });
});
