---
date: 2026-12-07
git_commit: efcd489
branch: agent/issue-132-la-lectura-de-cuenta-crece-con-todo-el-h-54ck
repository: plotcash/twitch-predict
topic: Lectura de cuenta, preparación de apuestas, intents gestionados y orden de lecturas del cliente
type: research
tags: [account, solana, byte, intents, migrations, client]
status: complete
---

# Research: lectura de cuenta (síntesis)

## Research Question
Preguntas 1–9 de [01-research-questions-account-read.md](01-research-questions-account-read.md).

## Research Methodology
Cuatro `rstack:factory-researcher` en paralelo, uno por área (A: PLOT, B: Byte e intents, C+D: preparar apuesta y cliente, E: tests). Sin CodeGraph (no hay índice ni CLI en la máquina): lectura directa del código. Detalle en
[02a](02a-research-plot-account.md) · [02b](02b-research-byte-intents.md) · [02c](02c-research-prepare-client.md) · [02d](02d-research-tests.md).

## Summary
- `GET /account` (`src/cloud/provider-router.ts:31-45`) hace `SELECT broadcaster,prediction FROM plot_twitch_markets WHERE namespace,provider_id` sin filtro ni límite y pasa **todas** las filas al provider.
- PLOT `account()` (`src/cloud/plot/solana.ts:151-172`): una query `binding` (`SELECT outcomes`, `runtime.ts:82`) por mercado vía `Promise.all` (pool de 5), y un `many()` de `1+2N` cuentas (ATA, N mercados, N posiciones), lotes de 100 en serie, `finalized`. Las cuentas `Position` (92 bytes; owner en offset 41, market en 9, claimed en 90) **no se cierran** al cobrar/perder. No existe tabla local "en qué mercados participó una wallet" para PLOT. El transporte ya usa `getProgramAccounts` con filtros `memcmp` (`unclaimed`, `solana.ts` ~`finalizedRpcTransport`).
- La base ya tiene fase/ganador de cada mercado y `plot_market_views` (migración 025, del worker de #129), pero `/account` no los usa.
- Byte `account()` (`src/markets/byte-provider.ts:268-299`): `SELECT` de `plot_managed_intents` por wallet+operation+status sin límite; reconcilia dentro del request, en paralelo y sin tope ni timeout, cada intent `submitted` (`getTransaction` finalizado); por mercado candidato lee Byte y, si cancelado/ganado, más RPC.
- `plot_managed_intents` (migración 007, sin otras ALTER) solo tiene PK, `UNIQUE(user_id,idempotency_key)` y único parcial por `signature`. Sin índice por `wallet`. `initializeManagedIntents` (`managed-intents.ts:27-39`) reaplica 007/012/022/023 sobre `sponsorPool`.
- Runner de migraciones (`src/cloud/database.ts:39-53`): todas las pendientes en **una transacción**, `lock_timeout` 20 s, `statement_timeout` 60 s, orden por nombre. `CREATE INDEX CONCURRENTLY` no funciona.
- Worker (`src/cloud/worker.ts:39-58`): jobs como `loop(nombre, canRun=>…)` con lease por nombre. **Ningún job** reconcilia intents `place_prediction` `submitted`; solo el request de cuenta o `intent.reconcile` del cliente.
- `authorizeMarket` (`runtime.ts:30-35`): trae todos los mercados del namespace y compara `twitchMarketHash` fila por fila; solo lo llama `sponsor-builder.ts:40`. El hash (`identity.ts:3-8`) no está guardado en ninguna columna. `recoverIntentOwner` (`solana-provider.ts:24-28`) busca por `wallet`+`id`/`idempotency_key`; callers en `solana-provider.ts:70,73`, `byte-provider.ts:308`, `byte/incentives.ts:275`.
- Cliente: `refresh` (`src/plot/client-controller.ts:227-257`) ya lanza **en paralelo** cuenta por defecto, mercados, intent y lanes. Lo que espera a mercados: (a) una lane extra (Byte) cuando no le toca por sí misma espera `markets` para ver si el feed trae mercados suyos (`:237`); (b) `readExtraMarkets` corre después de todo.
- Tests: `tests/plot-solana.test.ts` (transporte falso con Map; cuenta `batches`/`singles`), `tests/byte-provider-account.test.ts` (Postgres real + `byteFixture`, `state.calls`, `wrapFetch`), `countQueries(db)` en `tests/session-query.test.ts:11-17`. Servidor HTTP de tests: `cloudApp(...).listen(0)` + `accounts.walletLogin(wallet)` (`tests/market-feed-http.test.ts:27-33`). Ambos archivos pasan hoy (22 casos).

## Detailed Findings
Ver 02a–02d (citas `file:line`, tablas de queries de `plot_managed_intents`, snippet de registro de jobs, call-tree del cliente, patrones de test por sección).

## Code References
- `src/cloud/provider-router.ts:31-45` · `src/cloud/plot/solana.ts:151-185` · `src/cloud/plot/runtime.ts:28-35,82`
- `src/markets/byte-provider.ts:60-80,230-299` · `src/markets/solana-provider.ts:24-28`
- `migrations/007-plot-managed-intents.sql` · `src/cloud/database.ts:39-53` · `src/cloud/worker.ts:39-58`
- `src/plot/client-controller.ts:227-257`

## Open Questions
- Si el RPC de producción admite `getProgramAccounts` con `memcmp` por owner sobre el programa (ya se usa por market en `unclaimed`).
- Latencia real del endpoint en plot.cash: no medida (requiere sesión).
