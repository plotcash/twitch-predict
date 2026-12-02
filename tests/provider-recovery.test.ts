import {test} from 'node:test';
import assert from 'node:assert/strict';
import {recoverPaymentId} from '../src/markets/solana-provider.js';
import {withDatabase,sqlOptions} from './fixtures/database.js';
import {PaymentReconciler} from '../src/cloud/plot/reconcile.js';
import {PostgresMockPaymentProvider} from '../src/cloud/plot/payment.js';
test('fresh identity recovers old wallet payment without creating a second receipt',sqlOptions,()=>withDatabase(async(db,accounts)=>{
 const wallet='original-wallet',id='a'.repeat(64);let credits=0;
 const provider=new PostgresMockPaymentProvider(db.pool,db.namespace);
 const receipts=new Map<string,unknown>();
 const service=new PaymentReconciler(db.pool,db.namespace,provider,{findPaymentReceipt:async key=>receipts.get(key) as never??null,submitCredit:async input=>{credits++;receipts.set(input.key,{...input,signature:'fixture',finalized:true});return 'fixture';}},true);
 await service.create({id,wallet,amount:'600'});await provider.confirm(id,wallet);
 const fresh=await accounts.walletLogin(wallet);assert.equal(await recoverPaymentId(db,wallet,id,fresh.account.id),id);
 await assert.rejects(recoverPaymentId(db,'other-wallet',id,fresh.account.id));
 await service.reconcile(id);await service.reconcile(await recoverPaymentId(db,wallet,id,fresh.account.id));assert.equal(credits,1);
}));
