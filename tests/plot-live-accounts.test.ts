import {test} from 'node:test';
import assert from 'node:assert/strict';
import {chmodSync,mkdtempSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {accountsPath,emailOf,insideRepo,loadAccounts,openToOthers} from './live/accounts.js';

const dir=mkdtempSync(join(tmpdir(),'plot-live-accounts-'));
const write=(name:string,body:unknown,mode=0o600)=>{const path=join(dir,name);writeFileSync(path,typeof body==='string'?body:JSON.stringify(body));chmodSync(path,mode);return path;};
const valid={inbox:{host:'imap.example.com',user:'live@example.com',password:'s3cret-app-password'},emails:{counter:'live+counter@example.com',viewer:'live+viewer@example.com'}};

test('the accounts file defaults to ~/.plot-live/accounts.json, next to the profiles',()=>{
 assert.equal(accountsPath({PLOT_LIVE_ACCOUNTS:'/secure/accounts.json'}),'/secure/accounts.json');
 assert.equal(accountsPath({PLOT_LIVE_PROFILES:'/profiles'}),'/profiles/accounts.json');
});

test('without the file there are no accounts, and no role can sign in on its own',()=>{
 const accounts=loadAccounts(join(dir,'missing.json'));
 assert.equal(accounts,null);assert.equal(emailOf(accounts,'counter'),null);
});

test('a valid file gives each role its email and the IMAP defaults',()=>{
 const accounts=loadAccounts(write('valid.json',valid));
 assert.deepEqual(accounts?.inbox,{host:'imap.example.com',port:993,secure:true,user:'live@example.com',password:'s3cret-app-password',mailbox:'INBOX'});
 assert.equal(emailOf(accounts,'counter'),'live+counter@example.com');
 assert.equal(emailOf(accounts,'streamer'),null);
});

test('a file inside the repository or readable by others is refused',()=>{
 assert.throws(()=>loadAccounts(write('..repo.json',valid),dir),{message:`${join(dir,'..repo.json')} is inside the repository: keep the live accounts file outside it (PLOT_LIVE_ACCOUNTS)`});
 assert.throws(()=>loadAccounts(write('repo.json',valid),dir),{message:`${join(dir,'repo.json')} is inside the repository: keep the live accounts file outside it (PLOT_LIVE_ACCOUNTS)`});
 if(process.platform!=='win32')assert.throws(()=>loadAccounts(write('open.json',valid,0o644)),{message:`${join(dir,'open.json')} is readable by other users: run chmod 600 on it`});
});

test('an invalid file names the broken keys and never echoes a value',()=>{
 assert.throws(()=>loadAccounts(write('json.json','{"inbox":')),{message:`${join(dir,'json.json')} is not valid JSON`});
 const path=write('bad.json',{inbox:{...valid.inbox,port:'s3cret-app-password'},emails:{counter:'not-an-email',bot:'x@example.com'}});
 assert.throws(()=>loadAccounts(path),(error:Error)=>{
  assert.match(error.message,/inbox\.port/);assert.match(error.message,/emails\.counter/);assert.match(error.message,/emails/);
  assert.doesNotMatch(error.message,/s3cret|not-an-email/);
  return true;
 });
});

test('insideRepo tells a path in the repository from one outside it (PLOT_LIVE_OTP_FILE)',()=>{
 assert.equal(insideRepo('/repo/.plot-live/otp','/repo'),true);
 assert.equal(insideRepo('/repo','/repo'),true);
 assert.equal(insideRepo('/home/live/.plot-live/otp','/repo'),false);
 assert.equal(insideRepo('/repo-other/otp','/repo'),false);
});

test('openToOthers flags a code file other users can read (PLOT_LIVE_OTP_FILE)',{skip:process.platform==='win32'},()=>{
 const file=join(dir,'otp');writeFileSync(file,'123456\n');
 chmodSync(file,0o644);assert.equal(openToOthers(file),true);
 chmodSync(file,0o600);assert.equal(openToOthers(file),false);
});
