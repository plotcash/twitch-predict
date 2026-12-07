import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import { Keypair, Transaction, SystemProgram } from '@solana/web3.js';
import { PlotIntentController, type PlotIntentApi, type PlotRequest } from '../src/plot/plot-intent-client.js';
import { PlotWalletSigner } from '../src/plot/plot-transaction-signer.js';
import { parsePlotAccount } from '../src/plot/plot-account-client.js';
const request: PlotRequest = { wallet:'test-wallet',operation:'place_prediction',parameters:{marketIdentity:'ab'.repeat(32),option:0,amount:'600',sequence:'1'} };
function storage() { const m = new Map<string,string>(); return { async getItem(k:string) { return m.get(k) ?? null; }, async setItem(k:string,v:string) { m.set(k,v); } }; }
test('ambiguous submission survives restart and blocks a fresh key until reconciled', async () => {
 const store=storage(), keys:string[]=[]; let submissions=0, status:'submitted'|'confirmed'='submitted';
 const api:PlotIntentApi={ async prepare(key) { keys.push(key); return {id:'intent',transaction:'YWJj',lastValidBlockHeight:42,status:'prepared'}; }, async submit() { submissions++; throw new Error('ambiguous'); }, async reconcile() { return status; } };
 const signer={ async sign() { return 'c2ln'; } };
 const first=new PlotIntentController(store,api,signer,'endpoint-wallet'); await first.start('same-key',request);
 await assert.rejects(() => first.signAndSubmit());
 const reopened=new PlotIntentController(store,api,signer,'endpoint-wallet'); assert.equal((await reopened.state())?.stage,'submitting');
 await assert.rejects(() => reopened.start('new-key',request)); assert.equal((await reopened.reconcile()).stage,'submitted');
 status='confirmed'; assert.equal((await reopened.reconcile()).stage,'confirmed'); assert.equal(submissions,1); assert.deepEqual(keys,['same-key']);
});
test('a prepared transaction is signed as is, and prepared again only after a restart or a pause', async t => {
 t.mock.timers.enable({apis:['Date'],now:1_000_000});
 const run=async(reopen:boolean,wait:number)=>{
  const store=storage(); let prepares=0; const signed:string[]=[];
  const api:PlotIntentApi={async prepare(){prepares++;return {id:'i',transaction:`tx-${prepares}`,lastValidBlockHeight:4,status:'prepared'};},async submit(){return 'confirmed';},async reconcile(){return 'confirmed';}};
  const signer={async sign(tx:string){signed.push(tx);return 'c2ln';}};
  let client=new PlotIntentController(store,api,signer,'fresh'); await client.start('key',request);
  if(reopen)client=new PlotIntentController(store,api,signer,'fresh');
  t.mock.timers.tick(wait);
  assert.equal((await client.signAndSubmit()).stage,'confirmed');
  return {prepares,signed};
 };
 assert.deepEqual(await run(false,1000),{prepares:1,signed:['tx-1']});
 assert.deepEqual(await run(true,0),{prepares:2,signed:['tx-2']});
 assert.deepEqual(await run(false,20_000),{prepares:2,signed:['tx-2']});
});
test('lost preparation is retried only with the persisted idempotency key', async () => {
 const store=storage(), keys:string[]=[]; let attempts=0;
 const api:PlotIntentApi={async prepare(key) { keys.push(key); if (++attempts===1) throw new Error('lost'); return {id:'i',transaction:'YWJj',lastValidBlockHeight:3,status:'prepared'}; }, async submit(){}, async reconcile(){return 'confirmed';}};
 const client=new PlotIntentController(store,api,{async sign(){return 'c2ln';}},'s');
 await assert.rejects(()=>client.start('original',request)); await client.resumePreparation(); assert.deepEqual(keys,['original','original']);
});
test('wallet signer requires matching signer and unchanged message', async () => {
 const user=Keypair.generate(), sponsor=Keypair.generate(), recipient=Keypair.generate();
 const tx=new Transaction({feePayer:sponsor.publicKey,recentBlockhash:Keypair.generate().publicKey.toBase58()}).add(SystemProgram.transfer({fromPubkey:user.publicKey,toPubkey:recipient.publicKey,lamports:1}));
 const encoded=tx.serialize({requireAllSignatures:false,verifySignatures:false}).toString('base64');
 const good=new PlotWalletSigner({async connect(){return {publicKey:user.publicKey};},async signTransaction(t){t.partialSign(user);return t;}});
 assert.ok(await good.sign(encoded,user.publicKey.toBase58()));
 const bad=new PlotWalletSigner({async connect(){return {publicKey:user.publicKey};},async signTransaction(t){t.instructions[0].data[0]^=1;t.partialSign(user);return t;}});
 await assert.rejects(()=>bad.sign(encoded,user.publicKey.toBase58()));
});
test('account rejects another wallet and preserves confirming amounts', () => {
 const data={wallet:'wallet',balance:null,readStatus:'confirming',positions:[{marketId:'m',optionId:'y',optionIndex:0,sequence:'0',stake:'600',payout:null,claimed:false,chainStatus:'open'}]};
 assert.equal(parsePlotAccount(data,'wallet').balance,null); assert.throws(()=>parsePlotAccount(data,'other'));
 assert.throws(()=>parsePlotAccount({...data,balance:'-1'},'wallet'));
});
test('a persistence failure before submission never sends signed bytes', async () => {
 const base=storage(); let fail=false, sent=0;
 const store={getItem:base.getItem,async setItem(k:string,v:string){ if(fail && JSON.parse(v).stage==='submitting') throw new Error('disk'); await base.setItem(k,v); }};
 const api:PlotIntentApi={async prepare(){return {id:'i',transaction:'YWJj',lastValidBlockHeight:4,status:'prepared'};},async submit(){sent++;},async reconcile(){return 'confirmed';}};
 const controller=new PlotIntentController(store,api,{async sign(){return 'c2ln';}},'test'); await controller.start('key',request); fail=true;
 await assert.rejects(()=>controller.signAndSubmit()); assert.equal(sent,0); assert.equal((await controller.state())?.stage,'prepared');
});
test('a persistence failure after submission retains the uncertain state', async () => {
 const base=storage(); let fail=false, sent=0;
 const store={getItem:base.getItem,async setItem(k:string,v:string){if(fail && JSON.parse(v).stage==='submitted') throw new Error('disk'); await base.setItem(k,v);}};
 const api:PlotIntentApi={async prepare(){return {id:'i',transaction:'YWJj',lastValidBlockHeight:4,status:'prepared'};},async submit(){sent++;},async reconcile(){return 'confirmed';}};
 const controller=new PlotIntentController(store,api,{async sign(){return 'c2ln';}},'test'); await controller.start('key',request); fail=true;
 await assert.rejects(()=>controller.signAndSubmit()); assert.equal(sent,1); assert.equal((await controller.state())?.stage,'submitting'); assert.equal((await controller.reconcile()).stage,'confirmed');
});
test('authenticated transport keeps idempotency header and sends bearer only to the injected endpoint', async () => {
 const {plotTransport}=await import('../src/plot/plot-account-client.js'); const {PlotHttpIntentApi}=await import('../src/plot/plot-intent-client.js');
 let actualUrl='', headers: Record<string,string> = {};
 const transport=plotTransport('https://fixture.invalid',async()=> 'fixture-token',async (url,init)=>{actualUrl=String(url);headers=init?.headers as Record<string,string>;return new Response(JSON.stringify({id:'i',transaction:'YWJj',lastValidBlockHeight:1,status:'prepared'}),{status:200});});
 await new PlotHttpIntentApi(transport).prepare('key',request);
 assert.equal(actualUrl,'https://fixture.invalid/api/plot/v1/intents'); assert.equal(headers.authorization,'Bearer fixture-token'); assert.equal(headers['Idempotency-Key'],'key');
});
test('the pending request is a snapshot, not a mutable reference', async () => {
 const local:PlotRequest = {...request,parameters:{...request.parameters}}; let observed='';
 const api:PlotIntentApi={async prepare(_key,r){observed=r.parameters.amount!;return {id:'i',transaction:'YWJj',lastValidBlockHeight:4,status:'prepared'};},async submit(){},async reconcile(){return 'confirmed';}};
 const c=new PlotIntentController(storage(),api,{async sign(){return 'c2ln';}},'snapshot'); const started=c.start('key',local); local.parameters.amount='1'; await started; assert.equal(observed,'600');
});
test('a Phantom operation never keeps what the card showed', async () => {
 const store=storage();
 const api:PlotIntentApi={async prepare(){return {id:'i',transaction:'YWJj',lastValidBlockHeight:4,status:'prepared'};},async submit(){return 'submitted';},async reconcile(){return 'submitted';}};
 const controller=new PlotIntentController(store,api,{async sign(){return 'c2ln';}},'phantom');
 await controller.start('key',request,{marketId:'m',optionId:'y',stakeBefore:'0',poolBefore:'300'});
 assert.equal((await controller.signAndSubmit()).stage,'submitted');
 assert.equal((await controller.state())?.shown,undefined);
});
