---
date: 2026-12-05
git_commit: f4c798f
branch: agent/issue-113-first-bet-on-a-new-device-fails-if-the-c-1r0d
repository: plotcash/twitch-predict
topic: Crossmint send flow, blockhash and intent lifecycle, bet UI, live suite
type: research
tags: [crossmint, managed-wallet, blockhash, solana, live-suite]
status: complete
---

# Research: Crossmint new-device send flow

## Research Question
See `01-research-questions-crossmint-new-device.md` (Q1–Q7).

## Research Methodology
Three parallel `factory-researcher` agents (Crossmint SDK + docs; client intent/blockhash lifecycle + server intents; UI, tests and live suite), plus direct reads of `node_modules/@crossmint/wallets-sdk/dist/wallets/wallet.d.ts` and `src/ui/plot-market-panel.tsx`. Minified SDK chunks were reformatted locally to cite functions.

## Summary
- The OTP / signer onboarding runs **inside** `SolanaWallet.sendTransaction(prepareOnly)`, in `preAuthIfNeeded()`, **before** the SDK POSTs the transaction to Crossmint's create-transaction API. `approve` does not onboard.
- The app compiles the transaction (with its `recentBlockhash`) **before** calling `sendTransaction`. The blockhash comes from a prefetch started together with the intent POST, so with a 60 s OTP the create-transaction request carries a blockhash ~64 s old. The SDK forwards the serialized transaction untouched (no "blockhash" reference in the SDK).
- Solana blockhashes are valid for 150 blocks (docs quote ~60–90 s; "as quickly as one minute"). Crossmint docs (offramp guide) say a prepared transaction's blockhash "expires roughly a minute after Crossmint builds it".
- The SDK maps an API error with `code === "TRANSACTION_EXPIRED"` from create-transaction to an error whose message is the API message or `"The transaction expired before it could be submitted. Create a new transaction."`. That contains "expired" and is what `src/plot/crossmint-wallet.ts:76` turns into "A previous wallet operation expired…". No SDK text mentions a "previous" operation.
- The intent is **not** what expires: server TTL is 5 min; with a 60 s block `takeFresh`, `assertInTime` (needs ≥ ~290 s) and the client's `expired_absent` check are not hit, and their messages ("took too long", "That operation expired before it was signed") differ from the observed one.
- The live step "viewer bets … on Sí" checks failures only while waiting for `/^Confirming your (last transaction|bet)/` to disappear; during the OTP the card says "Placing your bet: …", so the wait can succeed right after the sheet closes.

## Detailed Findings

### 1. Onboarding happens inside `sendTransaction`, before the transaction exists
`@crossmint/wallets-sdk` 1.25.1 (single copy; pinned by `client-sdk-react-ui` / `-react-base`).
- `SolanaWallet.sendTransaction` (`dist/chunk-QEMWUDJ5.js`): `await this.preAuthIfNeeded()` → `createTransaction(serializedTransaction, signerParams)` → with `prepareOnly` returns `{transactionId}` without approving.
- `preAuthIfNeeded` (`chunk-VSYFJ5SB.js`): optional `recover()`, then `signer.ensureAuthenticated()` for email/phone signers → `handleAuthRequired` (`chunk-JQD75NY6.js`) asks the TEE iframe for status; if not `ready`, calls the app's `onAuthRequired(…, sendOtp, verifyOtp, reject)` and waits. `sendOtp` → `request:start-onboarding` (30 s message timeout); `verifyOtp` → `request:complete-onboarding`.
- `approve({transactionId})` → `approveTransactionAndWait`: GET tx, sign pending approvals (`request:sign`), POST approval, then poll up to 60 s ("Transaction confirmation timeout"). No onboarding.
- The app uses an email signer: `src/ui/crossmint-runtime.tsx:41` (`createOnLogin={{chain:'solana',recoveryMethods:[{type:'email'}]}}`).
- Public `Wallet` API (`dist/wallets/wallet.d.ts`): `needsRecovery()`, `recover()`, `signers()`, `isSignerApproved()`, `useSigner()`. `preAuthIfNeeded()` is `protected`; no public "authenticate now" method.

Observed timeline matches: intent POST 1.9 s → `start-onboarding` 6.9 s → `complete-onboarding` 66 s → create-transaction after that.

### 2. Errors containing "expired"
| Text | Source | Trigger |
|---|---|---|
| API message or "The transaction expired before it could be submitted. Create a new transaction." | `chunk-7LUOCEUJ.js` (`vr`, class `R`, code `TRANSACTION_FAILED`) | API error `code==="TRANSACTION_EXPIRED"`; applied to create-transaction responses, so `sendTransaction(prepareOnly)` can throw it |
| same constant | `chunk-7LUOCEUJ.js` (`Br`), used in `approve` | tx returns `status:"failed"` with revert code `TRANSACTION_EXPIRED` |
| "The signer session expired before the code could be verified. A new code has been sent." | `OnboardingSessionExpiredError` (`chunk-HKC7NT4E.js`) | not thrown in the SDK itself; the OTP hook rethrows it (likely from the TEE) |
| "…requires a valid Crossmint JWT. The user's session is missing or has expired…" | `getJwtOrThrow` (`chunk-JQD75NY6.js`) | missing JWT |

Crossmint docs: no OTP/onboarding time limit documented; `validUntil` exists only for Solana quorum transactions; error-handling guide mentions "expired" only for EVM `AA22`. Sources: docs.crossmint.com `wallets/guides/send-transaction-solana`, `wallets/guides/error-handling`, `offramp/guides/sign-deposit-solana`, `api-reference/wallets/create-transaction`; solana.com `docs/advanced/confirmation`, `docs/core/transactions`.

Testing patterns: SDK errors are not faked anywhere in the repo; tests throw plain `Error`s from a fake `sendTransaction`.

### 3. Blockhash lifecycle in the app
- Source: `src/ui/crossmint-runtime.tsx:12-27` → `fetch('/api/managed-wallet/blockhash')` → `src/cloud/app.ts:138` → `src/markets/solana-provider.ts:124` `getLatestBlockhash('confirmed')` (only `blockhash` is used; `lastValidBlockHeight` dropped).
- Cache: `src/plot/crossmint-wallet.ts:65-67` single slot; used once and only if < 20 s old, else a new fetch. `prefetch()` (`:98`) is called only from `ManagedIntentClient.start` (`managed-wallet.ts:140`), in parallel with the intent POST.
- `send()` (`crossmint-wallet.ts:69-93`): blockhash → compile v0 message → `sendTransaction(prepareOnly)` (errors → `NotSubmittedError`; `/expired/i` → "A previous wallet operation expired…") → `onPrepared(transactionId)` → `approve` → status fallbacks. After compiling, the blockhash age is never checked again.
- `pay()` (purchases) goes through the same `send()`.

Testing patterns: `tests/plot-crossmint-wallet.test.ts:12-16` fake wallet (asserts `prepareOnly`, deserializes the tx), `:57-62` prefetch used once / refetched on failure.

### 4. Intent lifecycle (client) and server TTL
- `ManagedIntentClient` (`src/plot/managed-wallet.ts:126-191`): `start` saves `preparing`, `prefetch()`, `prepare` (POST with `Idempotency-Key: state.key`). `prepare` stores `fresh={id,preparedAt,expiresAt,instruction}`; an already-expired unsigned intent → `expired_absent` + "That operation expired before it was signed…" (`:145`).
- `signAndSubmit` (`:151-172`): `takeFresh` (same id, `isJustPrepared` = < 20 s from `src/plot/plot-intent-client.ts:11`, and > `EXPIRY_MARGIN_MS`=30 s left) else re-`prepare` with the same key; `executeInstructions([instruction],{idempotencyKey:'plot-intent-<id>',onPrepared})`. `onPrepared` checks current op + `assertInTime` (`APPROVAL_MARGIN_MS`=10 s → "The confirmation took too long…"), then saves `submitting` + `providerRef`. `NotSubmittedError` → back to `prepared`; any other error → stays `submitting` (reconcile path).
- `idempotencyKey` is ignored by the Crossmint adapter (`crossmint-wallet.ts:99`).
- Server (`src/cloud/plot/managed-intents.ts`): `lifetimeMs = 5 min` (`:76`, `runtime.ts:49`). Same `Idempotency-Key` + same request → same row, original `expiresAt`, regardless of expiry. `/submit` checks the landed tx `blockTime` within `[created_at-1s, expires_at]` (`:60`, `:97-121`).

Timeline with a 60 s OTP: prefetch/blockhash at −1.9 s, intent returned at 0 (`expiresAt` +300 s), `takeFresh` ok, blockhash ~2 s old used, SDK blocks 0→~64 s, create-transaction with a ~64 s-old blockhash. `assertInTime` would pass (60 < 290).

Testing patterns: `tests/plot-managed-new-device.test.ts` — real `ManagedIntentClient` with fake `ManagedWalletClient`, in-memory store, fixed API (`expiresAt` +60 s), `later(ms, work)` overrides `Date.now`.

### 5. Bet UI path
- `src/ui/plot-market-panel.tsx:136-144` `placeBet`: closes the sheet, `setPlacing`, `run(preparePrediction → signAndSubmitIntent)`. Card shows `"{Placing|Confirming} your bet: N PLOT on X…"` (`:146`, `:175`) and a `BusyNote` "Placing your bet…" / "Confirming your last transaction…" (`:171`).
- Errors: `run` (`:121-134`) → `setError(message)` unless pending with signature → `<ErrorState>` (`src/ui/components/list-state.tsx:16`, `div.phone-error[role=alert]` + "Retry" button that only refreshes). The bet sheet itself has only "Exceeds your balance" as `role=alert`.
- "Retry payment" is the purchase panel's button (`src/ui/plot-funding-panel.tsx:161`), not the bet's.

### 6. Tests
- `npm test` = `tsx --test tests/*.test.ts`; `typecheck` = `tsc --noEmit` (includes `tests/**/*.ts`, so `tests/live`); `lint` covers `tests`. E2E: `playwright.config.ts` (`*.e2e.ts`). Live: `playwright.live.config.ts` (`*.live.ts`), never in CI.
- `tests/plot-managed-rollback.test.ts:32-33` builds a real `crossmintWallet` over a fake `CrossmintSolanaWallet` with random blockhash. `tests/plot-crossmint-recovery.test.ts` is server-side.
- E2E with the managed bet sheet: `tests/plot-market-onchain.e2e.ts` (mocks `managed-intents`).

### 7. Live suite
- `tests/live/plot-live.live.ts:86-99`: click Sí, fill "PLOT to bet", click "Confirm bet"; `failure = 'dialog[open] [role="alert"], .phone-error'`; `toPass(120 s)` { throw if failure; dialog count 0; `/^Confirming your (last transaction|bet)/` count 0 }. During the OTP the card text starts with "Placing", so the assertion can pass as soon as the sheet closes, and a later `.phone-error` is not seen.
- `:104-108` "the bet appears in My bets": opens My bets, waits for group `Your bet on <title>` (60 s) and `<amount> PLOT`.

## Code References
- `src/plot/crossmint-wallet.ts:60-107`
- `src/plot/managed-wallet.ts:45-52,120-191`
- `src/plot/plot-intent-client.ts:11`
- `src/ui/crossmint-runtime.tsx:12-41`
- `src/ui/plot-market-panel.tsx:121-175`
- `src/ui/components/list-state.tsx:16`
- `src/cloud/plot/managed-intents.ts:60,76,81-121`
- `tests/live/plot-live.live.ts:86-108`
- `node_modules/@crossmint/wallets-sdk/dist/wallets/wallet.d.ts:277-360`

## Architecture Documentation
```mermaid
sequenceDiagram
 participant UI
 participant Intent as ManagedIntentClient
 participant Ad as crossmintWallet adapter
 participant SDK as Crossmint SDK
 UI->>Intent: start (prefetch blockhash ∥ POST intent)
 UI->>Intent: signAndSubmit
 Intent->>Ad: executeInstructions(onPrepared)
 Ad->>Ad: blockhash() (prefetched, <20 s)
 Ad->>SDK: sendTransaction(serialized, prepareOnly)
 SDK->>SDK: preAuthIfNeeded → OTP (user, ~60 s)
 SDK->>SDK: POST create-transaction (blockhash now ~64 s old)
 SDK-->>Ad: transactionId | error
 Ad->>Intent: onPrepared(transactionId)
 Ad->>SDK: approve
```

## Open Questions
- The raw Crossmint error from the failing live run was not captured (only the app's translated message). The `TRANSACTION_EXPIRED` → blockhash link is inferred from code paths and docs, not from a logged response.
- Whether Crossmint replaces the blockhash server-side for wallets transactions (only the offramp guide implies it builds/expires it).
- Origin and timeout of `OnboardingSessionExpiredError`.
