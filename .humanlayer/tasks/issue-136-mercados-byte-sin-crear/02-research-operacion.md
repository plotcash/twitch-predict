---
date: 2026-12-07
git_commit: aaa11e19a76d2f6bd825287894c7a1f1be517096
branch: agent/issue-136-mercados-byte-que-nunca-se-crearon-queda-bknk
repository: plotcash/twitch-predict
topic: Operación y observabilidad de la creación de mercados Byte (sección C, preguntas 6-7)
type: research
status: complete
---
# Sección C: operación y observabilidad

## P6. Resolución de `ambiguous:`, logs, analytics, health, reglas de secretos

**Resolución.** Dos funciones en `src/markets/byte/ambiguous.ts`, usadas por la CLI `scripts/byte-ambiguous.ts` (`associate <broadcaster> <prediction> <pm_…>` | `absent <broadcaster> <prediction>`; solo devnet: `scripts/byte-ambiguous.ts:31-37`).
- `associateByteMarket` (`ambiguous.ts:18-39`): valida `pm_[A-Za-z0-9_-]{1,64}` (`:11,:20`). Consulta join `plot_twitch_markets`+`plot_chain_commands` (operation `create`, `signature LIKE 'ambiguous:%'`, provider byte) (`:21-23`); si no hay fila: 409 `not_ambiguous`. Verifica con `partner.market(pm)` + `assertUsdcMarket` (USDC, mismas opciones, cuenta del programa Byte) (`:27`). En una transacción hace `provider_market_id=pm` (solo si era NULL) y `signature=pm` en el comando (`:29-33`). Unicidad de pm por índice único: 23505 -> 409 `pm_already_linked` (`:35-36`). Estado final: comando `create` con `signature=pm_…`, mercado vinculado; el siguiente ciclo lo lee.
- `declareByteMarketAbsent` (`:42-48`): DELETE del comando `create` ambiguo (solo si `provider_market_id IS NULL`); el siguiente ciclo reserva y reenvía el create una vez (BYTE_MARKETS.md:43-44). Si no había ambiguo: 409.
- Los `rejected:<pm>` (`lifecycle.ts:50,:97`) no tienen camino de resolución en la CLI (la consulta exige `ambiguous:%`). No hay endpoint HTTP ni vista de operador para esto (grep `plot_chain_commands` en `src`/`scripts`: solo `lifecycle.ts`, `ambiguous.ts`, `plot/twitch.ts`).

**Logs estructurados (JSON por `console.error`).**
- `byte_create_ambiguous|byte_create_mismatch|byte_resolve_conflict`: `{event,broadcaster,prediction,pm?}`; `pm` solo si `detail` matchea el regex `pm_…` (`src/markets/byte-provider.ts:53-58`). Tipo `ByteAlert`: `lifecycle.ts:10`; emisiones: `:94`, `:97` (mismatch), `:107` (ambiguo tras crear), 409 de resolve.
- `byte_incentive_rejected`: `{event,broadcaster,prediction,pm,intent,reason}` (`src/markets/byte/incentives.ts:182-185`).
- Otros: `lol_market_creation_failed|..._upstream_unavailable` (`src/cloud/lol-creation.ts:300,305`); `market-view-worker: <id> unavailable|recovered` una vez por transición (`src/markets/views.ts:17-21`); mensajes fijos `"<name> cycle unavailable; retrying"` (`src/cloud/worker.ts:28`).
- Un create rechazado (4xx/5xx sin ambigüedad): `lifecycle.ts:95` relanza el error, `send` deja `signature` NULL (`twitch.ts:75-78`), `reconcileTwitchMarkets` lo captura y relanza el primero (`twitch.ts:129-132`), el worker lo reduce a `source_error='Market reconciliation unavailable'` (`worker.ts:55`). No hay log por mercado ni evento de analytics para esa falla. El reintento es a los 120 s (`twitch.ts:54,:63`; test `byte-lifecycle.test.ts:192`).

**Analytics** (`src/analytics/events.ts`, `src/cloud/analytics.ts`). `FactEvents` (`events.ts:33-46`): `waitlist_joined, account_created, bet_placed, points_purchased, market_created{origin}, market_create_ambiguous, market_settled{result: resolved|canceled|never_created}, market_paid_out{attempts}, incentive_rejected`. Cada una lleva `market_id=<broadcaster>:<prediction>` y `channel` opcional (`analytics.ts:100-101`). `market_create_ambiguous` se emite desde `alert` (`byte-provider.ts:57`). `never_created` se emite al asentar (`twitch.ts:89`, callback en `worker.ts:55` y `app.ts:225`). `Analytics.fact` es best-effort, nunca lanza, dedupe por `operation` (`analytics.ts:24-47`). No hay evento para create rechazado ni `create_mismatch`/`rejected:`. Esquemas `.strict()`: no hay campo para textos de error (`events.ts:3-5`).

**/api/health** (`src/cloud/app.ts:120`): `{ok,service,marketMode,network,protocol,worker:'active'|'idle',sourceError,sourceCheckedAt}`. `worker` sale de `leases` `twitch-worker` (`database.ts:62`); `sourceError/sourceCheckedAt` de `plot_private.worker_status` (worker `markets`), escrito por `database.workerStatus` (`database.ts:63`) al final de cada ciclo de `twitch-worker` (`worker.ts:56`) con uno de `'Twitch verification unavailable'`, `'Market reconciliation unavailable'` o null. No expone comandos de creación fallidos ni conteos. Test del shape: `tests/request-limits.test.ts:94-99`.

**Reglas para key/respuestas Byte.**
- La key solo en API y worker; nunca a navegador, respuestas, logs ni errores (BYTE_MARKETS.md:12).
- `partner-client.ts:24-33`: "Never relay upstream bodies"; mensajes fijos por status; la key va solo en `authorization` (`:169`).
- Alertas: "never the key nor Byte's response" (`byte-provider.ts:52`, `incentives.ts:181`); CLI censura la key (`scripts/byte-ambiguous.ts:21-22`).
- Tests: `byte-provider-account.test.ts:347-349,365-367` (log exacto y sin key), `byte-ambiguous.test.ts:122-146`.

## P7. Tests y siembra

**Comandos** (`package.json:14-15`; `scripts/with-postgres.sh:1-5`; `playwright.config.ts`): unitarios `bash scripts/with-postgres.sh npm test` (`tsx --test tests/*.test.ts`); E2E `bash scripts/with-postgres.sh npx playwright test` (`testMatch *.e2e.ts`, workers 1, puerto 1358, un run por máquina por flock); `npm run check` (BYTE_MARKETS.md:88). Sin `PLOT_TEST_DATABASE_URL` los tests SQL se saltan (`tests/fixtures/database.ts:7-9`).

**Cobertura actual.**
- Ciclo de vida Byte: `tests/byte-lifecycle.test.ts` (crear, reenvío único, ambiguo -> `never_created` `:82-99`, mismatch, 4xx a los 120 s `:192`, ventana fuera de rango, read/resolve/invalidate/lock); `tests/byte-ambiguous.test.ts` (associate, absent, CLI sin key); `tests/byte-provider-account.test.ts` (alerts, logs, facts); `tests/byte-market-views.test.ts` (`marketViews`: absent/ambiguo->unavailable/rejected->invalid `:72-86`, límite 10, timeouts); `tests/byte-mixed.test.ts`, `byte-payout.test.ts`, `byte-factory.test.ts`.
- Reconciliación: `tests/plot-chain-create.test.ts` (reserva antes de enviar, ambiguo no se repite), `plot-postgres.test.ts`, `lol-resolution.test.ts`, `analytics.test.ts` (usa `reconcileTwitchMarkets`).
- Feed/vistas: `tests/market-read.test.ts` (ventana de 2 h, scopes, vista ausente/ajena -> campos de cadena null `:81`), `market-feed-http.test.ts`, `market-views.test.ts` (refresher), E2E `tests/market-feed.e2e.ts`.

**Fakes.** `tests/fixtures/byte-transport.ts`: `byteFixture(initial)` devuelve `{state,fetch,connection,key:'byte-test-only'}`; sin red. `state.failNext.create` admite `'timeout'|'timeout-always'|500|'500-always'|409|'wrong-currency'|'wrong-owner'|'wrong-incentive-wallet'` (`:19`), `state.calls` lista los POST. `tests/fixtures/provider.ts`: `fixtureProvider({config,marketView,marketViews,...})` para el feed. `tests/fixtures/database.ts`: `withDatabase` (namespace `test-<uuid>`, migra, limpia por namespace).

**Siembra unitaria.**
- Mercado Byte: INSERT directo en `plot_private.plot_twitch_markets(namespace,broadcaster,prediction,wallet,outcomes,closes_at,timeout_at,title,outcome_labels,provider_id='byte-usdc-devnet')` (`byte-lifecycle.test.ts:30-36`, `byte-ambiguous.test.ts:29-33`), luego `reconcileTwitchMarket(pool,ns,lifecycle,row,now,onSettled)` con reloj inyectado.
- Estados de comando: `failNext={create:'timeout-always'}` + un ciclo deja `ambiguous:<32 hex>`; `UPDATE plot_chain_commands SET sent_at=now()-interval '121 seconds'` simula antigüedad (`byte-lifecycle.test.ts:36`); `phase/winner` por UPDATE (`setPhase`).
- Feed: `insert(database,prediction,{provider,closesAt,settled,createdAt,title})` + `photo()` INSERT en `plot_market_views` (`market-read.test.ts:16-28`); sin vista = mercado sin fila.

**Siembra E2E.** No hay E2E de lifecycle Byte con el fake de transporte; `market-feed.e2e.ts:24-29` siembra con `INSERT … SELECT … generate_series` (provider `solana-devnet`, `phase`, `winner`, `chain_settled_at`, `created_at`), usa `fixtureProvider` + `MarketProviders` + `marketViewRefresher(database,providers)` para escribir vistas, y monta `cloudApp(database,env,providers)` en un servidor propio (`:46-56`). `scripts/e2e-server.ts` (puerto 1358) usa un `fixtureProvider` PLOT sin Byte (`:17-18`). No encontrado: E2E que siembre un mercado Byte sin `provider_market_id` o con `ambiguous:` en la UI.
