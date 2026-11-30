import { test, expect } from '@playwright/test';
import { address, createSolanaRpc } from '@solana/kit';
import { predictionMarkets } from '@whetstone-research/doppler-sdk/solana';
import { Connection, PublicKey } from '@solana/web3.js';
test.skip(process.env.MARKET_MODE !== 'solana', 'Legacy Solana checks require MARKET_MODE=solana');
test('dashboard creates a confirmed Doppler market with two actual SPL mints', async ({ page }) => {
  await page.goto('/'); await expect(page.getByRole('heading',{name:'Del stream al mercado.'})).toBeVisible();
  const health = await page.request.get('/api/health'); expect(health.ok()).toBeTruthy();
  const unauthorized = await page.request.post('/api/predictions',{data:{}}); expect(unauthorized.status()).toBe(401);
  const createdResponse = page.waitForResponse(r => r.url().endsWith('/api/demo') && r.request().method() === 'POST');
  await page.getByRole('button',{name:'Probar una predicción'}).click();
  const created = await (await createdResponse).json();
  // Select the exact new record; a previous successful card can still be visible
  // while the asynchronous POST and dashboard refresh are in flight.
  await expect(page.locator(`[data-key="${created.key}"] .pill`)).toHaveText('Creado en cadena', {timeout:90000});
  const markets = await page.request.get('/api/markets').then(r=>r.json());
  expect(markets.filter((m:{key:string}) => m.key === created.key)).toHaveLength(1);
  const record = markets.find((m:{key:string}) => m.key === created.key); expect(record.network).toBe('localnet'); expect(record.outcomes).toHaveLength(2);
  const rpc = new Connection(process.env.SOLANA_RPC_URL ?? 'http://127.0.0.1:8899','confirmed');
  const account = await rpc.getAccountInfo(new PublicKey(record.market)); expect(account?.owner.toBase58()).toBe('HYHdyy7QZg8Ucky9Z97xNtSCvrZxVNkeoney8xEPXjiZ');
  const view = await predictionMarkets.fetchPredictionMarket(createSolanaRpc(process.env.SOLANA_RPC_URL ?? 'http://127.0.0.1:8899'), address(record.market));
  expect(view.status.canBuy).toBe(true); expect(view.entries).toHaveLength(2);
  for (const outcome of record.outcomes) { const mint = await rpc.getParsedAccountInfo(new PublicKey(outcome.mint)); expect(mint.value?.owner.toBase58()).toBe('TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA'); }
  for (const signature of record.signatures) { const status = await rpc.getSignatureStatus(signature,{searchTransactionHistory:true}); expect(status.value?.err).toBeNull(); }
  await page.screenshot({path:'test-results/dashboard.png',fullPage:true});
});
