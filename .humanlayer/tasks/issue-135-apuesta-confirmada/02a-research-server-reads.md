---
date: 2026-12-07
git_commit: 12b9ecf
branch: agent/issue-135-mostrar-la-apuesta-y-el-pozo-apenas-la-r-ofuo
repository: plotcash/twitch-predict
topic: Lecturas on-chain, commitment y submit de intents (servidor)
type: research
tags: [solana, commitment, managed-intents, feed, account]
status: complete
---

# Research A · Lecturas on-chain y commitment (servidor)

Guardado por el coordinador a partir de la respuesta del investigador (que no podía escribir archivos). Líneas al commit `12b9ecf`.

## Research Question
Preguntas 1–3 de `01-research-questions-reflejo-apuesta.md`.

## Summary
- PLOT: todas las lecturas de cuenta y mercado son `finalized` y devuelven `readStatus:'finalized'` fijo. Byte: casi todo `confirmed`; los pozos de Byte vienen de la API de Byte.
- `ManagedIntents.submit` bloquea la fila (`FOR UPDATE`) y dentro de la transacción hace `getTransaction(finalized)` y, si es null, `getTransaction(confirmed)`, en serie.
- Una tx `submitted` (confirmed) que nunca finaliza queda `submitted` para siempre; no hay camino a `failed`/expirado. Para PLOT gestionado no hay worker de reconcile.
- El feed sale de SQL (`plot_market_views.view`), lo rellena un worker cada 1 s con lecturas `finalized`; caché en memoria de 1 s. No hay campo "pendiente".

## Detailed Findings

### Q1 · PLOT lee todo en `finalized`; Byte en `confirmed`
- `new Connection(url,'finalized')` en `src/cloud/plot/solana.ts:274`, creada por `verifiedTestConnection` (`src/cloud/plot/runtime.ts:63`).
- `finalizedRpcTransport` (`solana.ts:281-295`) usa `finalized` en `getAccountInfo`, `getMultipleAccountsInfo`, `getProgramAccounts`; alimentan `account`, `unclaimed`, `positions`.
- `account` y `marketViews` devuelven `readStatus:'finalized'` fijo (`solana.ts:175,193,208`). El payout lee posiciones sin reclamar en `finalized` (`solana.ts:234,290`).
- Consumidores: `/api/plot/v1/account` (`src/cloud/provider-router.ts:31-42`), worker `market-view-worker`, `payOut`.
- Byte: `getAccountInfo`, `getSignaturesForAddress`, `getTransaction`, `getLatestBlockhash` en `confirmed` (`src/markets/byte-provider.ts:109-111,180,191,199,375`; `byte/payout.ts:21,37-42`). Saldo USDC `confirmed` (`src/cloud/plot/onramp.ts:25`). `preflightCommitment:'confirmed'` en `byte-provider.ts:230`, `byte/incentives.ts:171`.
- Pozos de Byte: `partner.market(...).pools` de la API de Byte (`byte-provider.ts:241-251`).
- Verificación de intents: `submit` prueba `finalized` y luego `confirmed` (`managed-intents.ts:118-119`); `reconcile` solo `finalized` (`:163`); `warm` y `fundRent` `confirmed` (`:139,192-196`).
- Pagos: `usdc-payment.ts:67` verifica con `getParsedTransaction(...,'finalized')`.
- Commitment fijo en código, sin env. Config de PLOT revalidada cada 60 s (`solana.ts:68`).
- Testing patterns: `tests/account-read-bounded.test.ts:43,70,76` afirma `readStatus:'finalized'`; `plot-solana.test.ts`, `plot-sponsor-rpc.test.ts`, `byte-provider-account.test.ts`. No hay tests que simulen confirmed vs finalized en lecturas de cuenta PLOT.

### Q2 · `submit` hace dos `getTransaction` en serie con la fila bloqueada; una confirmed que no finaliza queda colgada
`ManagedIntents.submit` (`managed-intents.ts:104-128`):
1. Valida la firma con regex (`:105`), `BEGIN` (`locked`, `:239-244`).
2. `SELECT ... WHERE id AND user_id FOR UPDATE` (`:107`): fila bloqueada hasta `COMMIT`, incluidas las llamadas RPC.
3. Idempotente si la fila ya tiene firma: devuelve `confirmed` o `submitted`; error si la firma difiere (`:110`).
4. Falla si el estado no es `prepared` (`:113`) o si otra fila usa la firma (`:114-115`).
5. `getTransaction(sig,'finalized')`; si null, `getTransaction(sig,'confirmed')` y `status='submitted'` (`:118-119`). Con tx finalized, `status='confirmed'`.
6. `verifyManagedIntent` (`:60-76`): sin error y con `blockTime`; `blockTime` en `[createdAt-1s, expiresAt]`; firma la wallet (o Swig por CPI); exactamente una instrucción del programa con mismos datos, cuentas y flags de signer.
7. `UPDATE ... SET status,signature` (`:125`). Estados: `prepared`, `submitted`, `confirmed`, `failed`.

- `submitted → confirmed` solo en `reconcile` (`:151-168`): `getTransaction(sig,'finalized')`; null → sin cambios; `meta.err` → `failed`; si no → `confirmed`.
- Tx confirmed que nunca finaliza: queda `submitted` para siempre. `abandoned`/`failedOnChain` (`byte-provider.ts:171-203`) solo actúan sobre `prepared` sin firma. Esa fila sigue contando como apuesta en `bets()` (`byte-provider.ts:79-81`) con `readStatus:'confirming'`.
- Quién revisa: Byte tiene `byte-intent-worker` (`src/cloud/worker.ts:48`, `reconcileSubmitted`, `byte-provider.ts:327`: 100 más nuevas en `submitted`, de a 5) y cada lectura de cuenta reconcilia N (`RECONCILE_PER_READ`) con tope de espera (`byte-provider.ts:82-90`). PLOT gestionado: sin worker; `intent.reconcile` solo cuando el cliente lo llama (`src/markets/solana-provider.ts:76-78`).
- Testing patterns: `byte-provider-account.test.ts:130,184-195` (account confirma un submitted al finalizar), `:406` (máx 3 reconciles y 1,5 s), `plot-managed-actions.test.ts` (mocks de `getSignatureStatuses`). Sin test de confirmed que no finaliza.

### Q3 · Feed desde SQL rellenado por worker en `finalized`; cuenta sin caché y sin estado pendiente para PLOT
- Feed `GET /api/plot/v1/markets`: `readMarkets` (`src/markets/read.ts:9-30`) una consulta SQL; datos de cadena de `plot_market_views.view`; nunca va a la red en el request. Pozos en `options[].stake`, más `chainStatus`, `streamerBps`, `treasuryBps`, `streamerFee`, `treasuryFee`, `venue`, `incentives`. Sin campo de pendiente.
- Caché del feed: `Map` en memoria, TTL 1 s, hasta 100 claves (`provider-router.ts:18-19`), invalidación solo por expiración o promesa fallida. Worker de vistas cada 1 s (`worker.ts:45`); relee candidatos no finales; `resolved`/`canceled` final (`src/markets/views.ts:43,50,53-58`); por proveedor (`:62`): PLOT batched `finalized`, Byte hasta 10 concurrentes.
- Consecuencia: una apuesta PLOT confirmada no aparece en el pozo hasta que la vista se relea en `finalized`.
- Cuenta `GET /api/plot/v1/account[?providerId]`: `{wallet,balance,readStatus:'finalized'|'confirming',positions[]}`; posición: `marketId, optionId, optionIndex, sequence, stake, payout, claimed, chainStatus` (tipo en `src/plot/plot-account-client.ts:1`). Sin caché. `confirming` solo lo emite Byte (`byte-provider.ts:324`); PLOT siempre `finalized`, una apuesta no finalizada no aparece. Fallos 401/400/503 `{error:'Account unavailable'}`.
- `/api/account/me` (`src/cloud/app.ts:218`): solo perfil de sesión (`AccountProfile`, `src/identity.ts:3`), sin cadena. `Cache-Control: no-store` (`app.ts:63`).
- Testing patterns: `tests/market-views.test.ts`, `market-feed.e2e.ts`, `account-read-bounded.test.ts`, `account-read.e2e.ts`.

### Librería `@solana/web3.js` 1.98.4
- `processed`: visto en el bloque más reciente del nodo, puede omitirse. `confirmed`: voto supermayoritario, todavía puede revertirse. `finalized`: no se revierte. Default suele ser `finalized`.
- Una tx `confirmed` puede no finalizar si el fork se descarta (raro). `solana.com` devolvió 429, texto exacto no confirmado.
- Links: https://solana.com/developers/docs/defi/finality · https://solana.com/developers/docs/core/transactions/confirmation · https://solana.com/docs/rpc · https://solana.com/docs/rpc/http/gettransaction
- `getSignatureStatuses` se usa en `managed-intents.ts:205` con `confirmationStatus` `confirmed`/`finalized`.

## Code References
`src/cloud/plot/solana.ts`, `src/cloud/plot/managed-intents.ts`, `src/cloud/provider-router.ts`, `src/markets/read.ts`, `src/markets/views.ts`, `src/markets/byte-provider.ts`, `src/markets/solana-provider.ts`, `src/cloud/worker.ts`, `src/cloud/app.ts`.

## Open Questions
- Texto oficial exacto sobre confirmed que no finaliza (429).
- No se revisó la doc de `getSignatureStatuses`.
