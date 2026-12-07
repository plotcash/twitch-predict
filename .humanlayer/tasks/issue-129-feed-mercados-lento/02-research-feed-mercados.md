---
date: 2026-12-06
git_commit: 29874de14880a0393d99cacc08ce0930ed7b409a
branch: agent/issue-129-el-feed-de-mercados-tarda-173-s-sacar-el-23b0
repository: plotcash/twitch-predict
topic: Lectura pública de mercados (GET /api/plot/v1/markets) y sus consumidores
type: research
tags: [markets, read, cache, solana, byte, worker, feed]
status: complete
---

# Research: lectura pública de mercados

## Research Question
Ver `01-research-questions-feed-mercados.md` (8 preguntas: armado de la respuesta, `marketView` PLOT y Byte, estado de red ya persistido, consumidores, base y pool, tests, perfil en producción).

## Research Methodology
4 `rstack:factory-researcher` en paralelo (Q1+Q6, Q2+Q3, Q4+Q8, Q5+Q7), solo lectura del repo, más 11 GET anónimos al endpoint público de producción. Síntesis del coordinador.

## Summary
- `GET /markets` (`src/cloud/provider-router.ts:37`) devuelve `readMarkets` (`src/markets/read.ts:6-17`) detrás de una caché en memoria de 3 s por filtro que guarda la `Promise` (dedupe de concurrentes), máx. 100 claves, se borra ante error, sin invalidación por eventos (`provider-router.ts:17-18`).
- `readMarkets`: 1 query (`LIMIT 100`, `ORDER BY created_at DESC`, sin filtro de estado, 3 joins) y después `Promise.all` de `provider.marketView` por fila. Error del provider → `chain=null` → todos los campos de red en `null` (`read.ts:14-16`).
- PLOT por mercado: `binding` = 1 query (`runtime.ts:82`) + 1 `getAccountInfo(...,'finalized')` (`solana.ts:78-83,208`); cada 60 s además relee la config (`solana.ts:60-64`), sin dedupe en vuelo. **Sin timeout** en RPC (`new Connection(url,'finalized')`, `solana.ts:203`). Lote existente: `SolanaPlotAdapter.many` → `transport.accounts` → `getMultipleAccountsInfo` en tandas de 100 (`solana.ts:92,213-214`), usado por `account()` y `payOut()`, no por `marketView`.
- Byte por mercado: 2 queries + 2 `partner.market` (caché 3 s por id, sin dedupe) + `partner.config()` (caché 60 s) (`byte-provider.ts:221-231`, `lifecycle.ts:40-52,91-99`, `byte/partner-client.ts:17-18,71-97`). Timeout 20 s por request (`partner-client.ts:67,156`).
- Estados terminales: PLOT `resolved`(2)/`canceled`(3); el programa no vuelve a tocar `state`, `winner`, `totals` desde ahí (`programs/plot/onchain/src/lib.rs:183,209,226,238,251-253`). Byte `resolved`/`invalid`→`canceled` (`lifecycle.ts:95-98`). La base ya marca el fin: `chain_settled_at` la escribe `reconcileTwitchMarket` cuando la red dice resolved/canceled o `never_created` (`src/cloud/plot/twitch.ts:82-101`); hay índice parcial `plot_twitch_markets_unsettled` (`migrations/013-plot-chain-settled.sql:3`).
- No hay columnas de pozos/stakes ni de chain status persistidas. API y worker son procesos separados de la misma imagen (`Dockerfile`, `deploy/plot-deploy.sh:41-65`); solo comparten Postgres; no hay LISTEN/NOTIFY ni pub/sub.
- Producción (2026-12-06 17:57–18:14, 10 muestras con caché fría): TTFB 2,27 / 2,35 / 3,48 / 3,81 / 3,82 / 4,22 / 5,05 / **23,4 / 161,8 / 168,3 s**. Payload 100.773 B (≈11,4 KB br). 100 mercados: 82 PLOT `canceled`/`canceled`, 18 Byte (16 `chainStatus=null` con `twitchStatus=open`, 1 locked, 1 canceled), 1 PLOT open con `chainStatus=null`. Ningún `resolved`. Edad de `closesAt` de los terminales: 0,7–1,7 días.

## Detailed Findings

### La respuesta mezcla base y red, campo por campo
| Origen | Campos |
|---|---|
| Base | `id`, `broadcasterId`, `predictionId`, `broadcasterLogin`, `broadcasterName`, `operatorManaged`, `providerId`, `title`, `gameId`, `gameName`, `options[].id/label`, `twitchStatus` (`phase`), `winnerId`, `match` (lol), `closesAt`, `timeoutAt`, `incentives.canAdd/backedOutcomeId` (`backed_outcome`) |
| Config en memoria | `asset`, `marketIdentity` |
| Red (`marketView`) | `options[].stake/optionIndex`, `chainStatus`, `streamerBps`, `treasuryBps`, `streamerFee`, `treasuryFee` (PLOT); `venue`, `incentives.options` (Byte) |

### `readMarkets` tiene 2 llamadores de producto
- API `/markets` vía caché (`provider-router.ts:18`).
- Worker `twitch-chat-worker` (`src/cloud/worker.ts:47-51`): por canal, `readMarkets(database,providers,channel)` sin caché; filtra `chainStatus==='open' && closesAt>now`. Corre en `loop()` (lease, 5 s entre ciclos, `worker.ts:21-30`).
- `marketReadHandler` en `src/cloud/plot/router.ts:111-137` es otra implementación con `cacheMs`; solo la usa `tests/plot-sol-http-postgres.test.ts` y `tests/plot-markets-cache.test.ts`.
- Tests que llaman `readMarkets`: `tests/lol-resolution.test.ts:88-90,152-153`, `tests/byte-incentive-read.test.ts:41-50`, `tests/byte-provider-account.test.ts:98,306-323`, `tests/byte-factory.test.ts`.

### PLOT `marketView` (`solana.ts:117-129`)
- Devuelve `{chainStatus, options:[{id,optionIndex,stake}], streamerBps, treasuryBps, streamerFee, treasuryFee}`; `stake` u64 string en `314+i*8`, `state` en `446`; fees solo si resolved (`gross*bps/1e4`) o canceled (`'0'`).
- Cuenta inexistente → `MarketNotInitializedError`; owner/largo/discriminator inválidos → `Invalid Market account`; config distinta → `Plot config mismatch` (`solana.ts:49-51,60-64,84-91`).
- Testing: `tests/plot-solana.test.ts:28-45` (Map de `AccountInfo`, transport fake con `account` y opcional `accounts`; lote vs no-lote).

### Byte `marketView` (`byte-provider.ts:221-231`)
- `{chainStatus, options, streamerBps:0, treasuryBps:0, streamerFee:null, treasuryFee:null, venue:{by:'Byte',account,minBet,maxBet,maxPool}, incentives?}`.
- `locked` es derivado por reloj (`open` y `now>=closeMs`). `chain.settled` de Byte se parsea pero no se usa (`partner-client.ts:9,39`).
- Errores de Byte → `ByteError('ambiguous'|'rejected')` → `readMarkets` deja `chain=null`.
- Testing: `tests/fixtures/byte-transport.ts` (`byteFixture()` con `fetch`/`connection` falsos, `failNext`), `tests/byte-provider-account.test.ts:20-27,89-109` (reloj inyectado, `h.later()` +4 s).

### Cliente y consumidores
- Contrato (`src/plot/plot-read-client.ts:52-66`): `{markets:[]}`; un mercado inválido rompe toda la lista. Con `chainStatus` null no puede haber `stake`/`optionIndex`/fees/bps; con `chainStatus` no null todas las opciones necesitan `stake` y `optionIndex`. `asset`, `venue`, `incentives`, `match` inválidos se vuelven null.
- Consumidores: panel (`src/ui/plot-market-panel.tsx:125-134`, poll 10 s vía `client-controller.ts:124-133`, reusa lista <5 s), prefetch (`src/ui/lib/markets-prefetch.ts:5-18`), overlay `streamer-app.tsx:13` (10 s, lista completa, filtra en cliente), gestor de streamer (`plot-streamer-manager.tsx:58`, `?plotBroadcaster=`), worker de chat.
- Feed "Active": solo `chainStatus` open/locked (`plot-market-panel.tsx:286`). "My bets": posiciones de `/account` y `snapshot.markets.find(id)`; **si el mercado no está en la lista, la posición no se renderiza** (`plot-market-panel.tsx:291-292,317-320`). `PlotResolutionCard` usa `chainStatus` y `winnerId` (`src/ui/components/plot-resolution-card.tsx:32-61`).

### Base y pool
- Pool `max=5` (`src/cloud/database.ts:24`), `connectionTimeoutMillis:15000`; sin `statement_timeout` fuera de transacciones (`database.ts:5-34`). API y worker con pool propio.
- Migraciones `migrations/NNN-*.sql` aplicadas por `Database.migrate()` al arrancar API y worker, con advisory lock, sin down (`database.ts:37-52`). Compatibilidad hacia atrás solo por convención (`docs/issue-workflow.md`).
- Índices de `plot_twitch_markets`: PK `(namespace,broadcaster,prediction)`, unique provider_market_id, parcial `unsettled` (`chain_settled_at IS NULL`), parcial `unpaid`, `game_id`. Ninguno sobre `created_at`/`closes_at`/`phase`.

### Tests y E2E
- `npm test` = `tsx --test tests/*.test.ts`; DB por `scripts/with-postgres.sh` (`PLOT_TEST_DATABASE_URL`), namespace aleatorio por test (`tests/fixtures/database.ts`).
- E2E: `scripts/e2e-server.ts` levanta `cloudApp` en 1358 con `tests/fixtures/provider.ts` (su `marketView` lanza). Los E2E del feed usan el harness `tests/fixtures/plot-market-harness.tsx` y `page.route('**/api/plot/v1/**')` (p. ej. `tests/market-games.e2e.ts:10-12`). `playwright.config.ts`: `*.e2e.ts`, workers 1.
- Sin test de la caché de `provider-router.ts`, de orden/límite de `readMarkets`, ni de "My bets" con mercado ausente.

## Code References
`src/markets/read.ts:6-17` · `src/cloud/provider-router.ts:17-18,37` · `src/cloud/plot/solana.ts:49-64,78-131,203-216` · `src/cloud/plot/runtime.ts:30-35,82` · `src/markets/solana-provider.ts:122` · `src/markets/byte-provider.ts:221-231` · `src/markets/byte/lifecycle.ts:40-52,91-99` · `src/markets/byte/partner-client.ts:17-18,66-97,156-166` · `src/markets/provider.ts:22-48` · `src/cloud/plot/twitch.ts:78-128` · `src/cloud/worker.ts:21-62` · `src/cloud/database.ts:5-52` · `src/plot/plot-read-client.ts:5-74` · `src/ui/plot-market-panel.tsx:125-153,286-320` · `programs/plot/onchain/src/lib.rs:183-289,520-536`

## Architecture Documentation
```mermaid
flowchart LR
 C[app / overlay cada 10 s] -->|GET /markets| R[provider-router caché 3 s]
 R --> RM[readMarkets]
 RM --> Q[(SQL LIMIT 100)]
 RM -->|por fila| P[PLOT marketView: SQL + getAccountInfo finalized]
 RM -->|por fila| B[Byte marketView: 2 SQL + 2 partner.market + config]
 W[worker twitch-chat cada ~5 s por canal] --> RM
 WR[worker reconcile] -->|chain_settled_at| Q
```

## Open Questions
- No se perfiló el servidor por dentro (no hay acceso): no se sabe cuánto de los 2–5 s es RPC, Byte o espera de pool. Las muestras de 160 s son compatibles con un `getAccountInfo` sin timeout o con espera de pool encadenada; no está verificado.
- Si la API de Byte puede cambiar un mercado `resolved`/`invalid` después de informarlo (no documentado en el repo).
