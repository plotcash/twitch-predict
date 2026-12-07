# 02d - Tests y medicion (pregunta 9)
Estado actual, sin recomendaciones. Confirmado: `bash scripts/with-postgres.sh npx tsx --test tests/plot-solana.test.ts tests/byte-provider-account.test.ts` -> 22 pass, 0 fail.

## tests/plot-solana.test.ts (132 lineas, sin DB; solo bytes de cuentas en memoria)
- :12-20 instrucciones Anchor (orden de cuentas, u64).
- :22-48 adapter PLOT con `PlotSolanaTransport` falso: `account(address)` lee un Map en memoria, `send` guarda datos. Cubre receipt/saldo/mercado/posicion (:31-41), `account()` (:36-39: balance '100', payout, mercado ausente, payout con estado 3) y, desde :42-47, un transport con `accounts(addresses)` por lotes: `batches` == [5] (1 lote, 5 direcciones para 2 refs repetidas) y `singles`==1 (solo la config). Es el unico conteo de llamadas RPC de `account()`.
- :50-87 `marketViews`: N mercados en un lote (:65-68 `batches`, `singles`), estados view/absent/invalid/unavailable, binding que falla, lote que falla, config invalida.
- :89-92 `verifiedTestConnection`; :94-103 PDAs/hashes; :105-113 verificacion de binario; :115-125 create_market; :127-132 lote de payouts cabe en 1232 bytes.

## tests/byte-provider-account.test.ts (367 lineas, Postgres real)
- Stubs: `runtime()` :20-23 (connection = fixture, `sponsorPool: database.pool`); `harness()` :25-70 usa `byteFixture` (tests/fixtures/byte-transport.ts: connection y fetch falsos en memoria, `state.calls` registra `METODO path?query` en :90) y `createByteUsdcProvider`; reloj `clock` manual, `later()` +4 s (pasa cache de 3 s). Mercados: INSERT a `plot_private.plot_twitch_markets` (:27-30) y `provider.lifecycle.create`. Apuestas: INSERT directo en `plot_managed_intents` (:50-57) + tx enviada al connection falso.
- Casos: :73 construir proveedor no llama red (`state.calls` vacio, :80); :90 marketView/venue; :116 suma intents verificados en una posicion, ignora prepared/otra wallet, `confirming` con submitted; :137 estados de entrega por cuentas cerradas y USDC; :161 apuestas reclamadas juntas cuentan USDC una vez; :184 intent submitted pasa a confirmed al finalizar tx (SELECT status :194); :198 lee Byte solo para mercados con apuestas, cache, mercado fallido aislado (cuenta lecturas HTTP por `pm` con `wrapFetch`: `reads` Map, :198-224); :226 solo mercados abiertos cuando apostó la wallet, 20 mercados pasados insertados, reintento tras pausa (`reads`, :226-263); :265 fallo en mercados sin apuestas no bloquea; :289 proceso nuevo sin poder leer mercado -> confirming; :310/:322 readMarkets; :334/:352 alertas/ambiguous create.
- Patron de conteo: wrapper de `fetch` que cuenta GET `/api/partner/markets/<pm>` (:198-205, :226-233). Hay `wrapConnection` (:25) para envolver el connection RPC; no se vio un contador SQL en este archivo.

## Handler router /account
- Codigo: src/cloud/provider-router.ts:31-42 (session -> wallet -> SELECT broadcaster,prediction FROM plot_twitch_markets WHERE namespace AND provider_id -> `target.account`).
- Test que lo golpea por HTTP: tests/session-query.test.ts:20-30 (`GET /api/plot/v1/account` con `fixtureProvider()`; solo asserta status 200 y `counter.queries<=2`). No asserta cuerpo ni cantidad de llamadas al provider.
- tests/market-feed-http.test.ts y tests/byte-factory.test.ts montan `cloudApp`/`providerRouter` con DB real pero para `/markets` y `managed-intents` (no `/account`).
- tests/plot-client-extras.test.ts:34-45 y tests/managed-app.e2e.ts:64 stubean `/api/plot/v1/account` del lado cliente (fetch/page.route), no ejercen el servidor.

## Contar queries/RPC (patrones existentes)
- SQL: `countQueries(db)` en tests/session-query.test.ts:11-17 (envuelve `db.pool.query` y `db.pool.connect`, contador `queries`). tests/cloud.test.ts:48-49 reemplaza `db.query`/`db.pool.query` para fallar ante acceso inesperado; :58 asserta que un SQL no toque `plot_private.documents`.
- RPC: `batches`/`singles` en plot-solana.test.ts:43-47, :59-68; `fixture.state.calls` en byte-provider-account.test.ts:80; offline() en market-feed-http.test.ts:16-22 (`calls` de marketView/marketViews).

## Levantar servidor local con Postgres y sesion
- scripts/with-postgres.sh: initdb temporal (usuario plot, auth trust, fsync=off) en puerto libre, DB `plot_test`, exporta `PLOT_TEST_DATABASE_URL`; lock en /tmp/plot-test.lock (1 corrida por maquina).
- Tests: tests/fixtures/database.ts:8-24 `withDatabase` crea `Database(url, 'test-<uuid>')`, `migrate()`, y limpia por namespace; `sqlOptions` salta si falta la variable; exige host local. `Accounts` aportan sesion: `accounts.walletLogin('<wallet>')` devuelve `{token}` (session-query.test.ts:21); `Authorization: Bearer <token>`. Servidor en proceso: `cloudApp(db,{AUTH_ORIGIN,DATABASE_URL},providers).listen(0,'127.0.0.1')` (market-feed-http.test.ts:27-33; session-query usa `withServer`).
- E2E: playwright.config.ts: webServer `tsx scripts/e2e-server.ts` en http://twitch-predict.localhost:1358 (health /api/health), workers 1. scripts/e2e-server.ts:5-14: exige PLOT_TEST_DATABASE_URL local, namespace `e2e-<uuid>`, `database.migrate()`, `cloudApp(database,env,fixtureProvider(...))` con env `PLOT_E2E_LOCAL_ORIGIN=true`, `PLOT_TEST_NETWORK=localnet`, `PLOT_SERVE_WEB=true`; Twitch falso via tests/fixtures/twitch-preload.mjs. Autenticacion E2E: wallet Phantom falsa (tests/fixtures/phantom.ts:5-18, `signIn` hace SIWS real contra el servidor) o `page.route` que stubea `/api/account/me` y `/api/plot/v1/account` (managed-app.e2e.ts:36,60,64).
- Seeds/scripts de datos dedicados para /account: no encontrado (los datos se insertan por SQL en cada test). Helper de sesion "dev" fuera de tests: no encontrado (scripts/plot-live-login.ts y live-browsers son para test:live, no usado).
