import {test} from 'node:test';
import assert from 'node:assert/strict';
import type {Pool} from 'pg';
import {PaymentReconciler} from '../src/cloud/plot/reconcile.js';
import {MockPaymentProvider} from '../src/cloud/plot/payment.js';
import type {PlotChain} from '../src/cloud/plot/chain.js';

test('normal runtime rejects mock creation and previously paid mock reconciliation before any database or chain access', async()=>{
 const mock=new MockPaymentProvider();
 await mock.createOrder({id:'paid',wallet:'wallet',amount:'600'});
 mock.confirm('paid');
 const pool={query(){throw new Error('unexpected database access');}} as unknown as Pool;
 const chain={submitCredit(){throw new Error('unexpected credit');}} as unknown as PlotChain;
 const reconciler=new PaymentReconciler(pool,'test',mock,chain);
 await assert.rejects(reconciler.create({id:'new',wallet:'wallet',amount:'600'}),/Mock payments disabled/);
 await assert.rejects(reconciler.reconcile('paid'),/Mock payments disabled/);
});
