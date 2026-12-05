---
type: research-questions
task: issue-113-first-bet-new-device-expired
---

# Research questions

1. **Crossmint SDK send flow.** In the installed `@crossmint/wallets-sdk` (bundled by `@crossmint/client-sdk-react-ui`, see `node_modules`), what happens step by step inside `SolanaWallet.sendTransaction({serializedTransaction, options:{prepareOnly:true}})` and inside `approve({transactionId})`? In which of the two does a device-signer onboarding (`signers/start-onboarding`, `signers/complete-onboarding`, the "Confirm it's you" / emailed OTP prompt) happen, and what HTTP requests are made before/after it? Does the SDK send the serialized transaction's `recentBlockhash` to Crossmint's API as-is, or does Crossmint replace it?
2. **Crossmint error texts containing "expired".** Which errors can `sendTransaction(prepareOnly)` or `approve` throw whose message contains "expired" (SDK source and Crossmint public docs for the Solana transactions API / smart wallets / signers)? What causes each (blockhash too old, transaction expired, signer/OTP expired, a previous pending transaction)? What is Crossmint's documented OTP/onboarding time limit, and Solana's blockhash validity window (blocks/seconds)?
3. **Blockhash lifecycle in the app.** How does `src/plot/crossmint-wallet.ts` obtain and cache the blockhash (`prefetch`, `blockhash()`, the 20 s window), who passes `options.blockhash` (trace from `src/ui/crossmint-runtime.tsx` / `src/crossmint-session.ts` or wherever `crossmintWallet(` is called), which RPC call and commitment it uses, and when `prefetch` is called relative to the intent `POST /api/plot/v1/managed-intents`.
4. **Intent lifecycle on the client.** In `src/plot/managed-wallet.ts` (`ManagedIntentClient`), how do `start`, `prepare`, `takeFresh`, `signAndSubmit`, `assertInTime`, `EXPIRY_MARGIN_MS`, `APPROVAL_MARGIN_MS` and the idempotency key `plot-intent-<id>` interact? What does `isJustPrepared` (`src/plot/plot-intent-client.ts`) check? What does the server return for the intent `expiresAt` (TTL) and how does it behave when the same `Idempotency-Key` is POSTed again before/after expiry (`src/cloud/plot/managed-intents.ts`, read only)?
5. **UI path of the bet sheet.** Which UI component calls `start` / `signAndSubmit` for a bet with a managed (Crossmint) wallet, how is a `NotSubmittedError` message surfaced (the "Retry payment" button, `alert` role elements), and what does tapping Retry do? Same for `ManagedPurchaseClient.pay` if it shares the copy.
6. **Existing tests and fakes.** How do `tests/plot-managed-new-device.test.ts`, `tests/plot-managed-rollback.test.ts`, `tests/plot-crossmint-recovery.test.ts` and `tests/plot-crossmint-wallet.test.ts` fake `CrossmintSolanaWallet` / `ManagedWalletClient`, fake time (`Date.now` overrides), and run (`npm test` script, node:test, tsx?). Which E2E Playwright specs cover the bet sheet with a managed wallet?
7. **Live suite.** In `tests/live/plot-live.live.ts` and `tests/live/README.md`, what does the step "viewer bets 50 PLOT on Sí" wait for, what does "the bet appears in My bets" check, and which selectors/roles exist for the error `alert` in the bet sheet and in My bets? How is the live suite typechecked/linted in CI (it is not run there)?

## Key Context Pointers

- `src/plot/crossmint-wallet.ts` (line ~76: `/expired/i` → "A previous wallet operation expired")
- `src/plot/managed-wallet.ts` (`ManagedIntentClient`, `EXPIRY_MARGIN_MS`, `APPROVAL_MARGIN_MS`)
- `src/plot/plot-intent-client.ts` (`isJustPrepared`, `IntentState`)
- `src/cloud/plot/managed-intents.ts` (server, read only)
- `src/ui/crossmint-runtime.tsx`, `src/crossmint-session.ts`
- `node_modules/@crossmint/wallets-sdk` (and whatever `@crossmint/client-sdk-react-ui` depends on)
- Crossmint docs: https://docs.crossmint.com (wallets, signers, Solana transactions)
- `tests/live/plot-live.live.ts`, `tests/live/README.md`
- Observed request timeline (from a live run): intent POST at 1.9 s, `signers/start-onboarding` at 6.9 s, `signers/complete-onboarding` at 66 s after the click.
