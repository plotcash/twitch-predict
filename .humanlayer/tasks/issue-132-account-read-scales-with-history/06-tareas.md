---
task: issue-132-account-read-scales-with-history
type: tareas
issue: 132
functional: 04-spec-funcional.md
technical: 05-spec-tecnica.md
---
# Tareas: lectura de cuenta acotada a las posiciones del viewer

Orden: **T-1 primero, antes de tocar cualquier camino de lectura**, y commiteado con su salida "antes". Después T-2 → T-4 → T-5 → T-6 → T-8 → T-9 (grupo A). T-3 y T-7 son independientes y pueden ir en paralelo después de T-1; T-9 espera a todas.
Antes de cada commit: `npm run typecheck && npm run lint`. "§" remite a `05-spec-tecnica.md`; los CA, a `04-spec-funcional.md`.
Prohibido: `npm run test:live` y tocar `.github/workflows/`. No editar `tests/plot-solana.test.ts` ni los casos existentes de `tests/byte-provider-account.test.ts` (solo agregar casos).

## Agrupación por implementador
| Grupo | Tareas (en orden) | Por qué van juntas |
|---|---|---|
| **A · camino de lectura de cuenta** | T-1, T-2, T-4, T-5, T-6, T-8, T-9 | T-4 cambia el fixture y el script que crea T-1 y usa `plotMarketQueries`/`market_identity` que crea T-2. T-5 usa el descubrimiento que crea T-4 y cambia la interfaz `MarketProvider.account`. T-6 escribe el mismo archivo y la misma interfaz que T-5 (`byte-provider.ts`, `MarketProvider`) y el mismo estado (`plot_managed_intents.status` que lee la cuenta Byte). T-8 usa el fixture de T-1 y el camino de T-4/T-5. T-9 corre el script de T-1/T-4 sobre el resultado. |
| **B · índices de intents** (independiente) | T-3 | Escribe solo índices de `plot_managed_intents`/`plot_sponsor_intents` y el inicializador del sponsor. No crea ni cambia interfaces que use otra tarea (los índices son transparentes para el código). |
| **C · cliente** (independiente) | T-7 | Solo `client-controller.ts` y su test; no depende del servidor ni de otra tarea. |

B y C no comparten archivos con A. Si corren en paralelo, se mergean al branch antes de T-9.

---

## T-1 · Medir antes: fixture de cadena y script de latencia (grupo A)
- **Archivos:** `tests/fixtures/plot-chain.ts` (nuevo); `scripts/measure-account-read.ts` (nuevo); `tests/measure-account-read.test.ts` (nuevo); `.humanlayer/tasks/issue-132-account-read-scales-with-history/medicion-antes.md` (salida); `07-progreso.md` (una línea con el resumen).
- **Estado que escribe:** ninguno de producción. Crea las interfaces de test `plotChain()`/`seedPlotMarkets()` (§6.1) y `measure()` (§7).
- **Qué hacer:** §6.1 "Cadena en memoria" y §7, sobre el código actual sin tocar `src/`. El adapter del script usa `binding` copiado de `src/cloud/plot/runtime.ts:82` (todavía no existe `markets`). El transporte ya implementa `positions` (tipalo como `PlotSolanaTransport & {positions(…)}`); el código de hoy lo ignora. Test de humo: `measure({markets:[20],positions:2,rpcMs:[0],runs:2})` devuelve una tabla con las columnas de §7 y una fila por combinación.
- **CA:** CA-13.
- **Verificación:** `bash scripts/with-postgres.sh npx tsx --test tests/measure-account-read.test.ts`; después `bash scripts/with-postgres.sh npx tsx scripts/measure-account-read.ts --markets 100,200 --positions 2 --rpc-ms 0,100 --runs 30 --out .humanlayer/tasks/issue-132-account-read-scales-with-history/medicion-antes.md` y commitear el archivo.
- **Depende de:** nada. **Acoplada con** T-4 (cambia este script y fixture), T-8 y T-9 (los usan).

## T-2 · Identidad de mercado por índice y autorización sin recorrer la tabla (grupo A)
- **Archivos:** `migrations/027-plot-market-identity.sql` (nuevo); `src/cloud/plot/market-queries.ts` (nuevo); `src/cloud/plot/runtime.ts` (`createPlotRuntime`: borra `allMarkets` y el `authorizeMarket` inline; `createPlotRuntimeFromEnv`: `binding:queries.binding`); `tests/market-identity-migration.test.ts` (nuevo).
- **Estado que escribe:** esquema de `plot_private.plot_twitch_markets` (columna generada `market_identity`, índice `plot_twitch_markets_identity`, funciones `plot_private.plot_identity_part`/`twitch_market_hash`).
- **Interfaz que crea:** `plotMarketQueries(pool,namespace)` → `{binding, markets, byIdentity}` y `authorizePlotMarket(queries, marketView)` (§2.3).
- **Qué hacer:** §3.3 (SQL exacto) y §2.3. El adapter todavía no recibe `markets` (eso es T-4). Tests: patrón de `tests/plot-market-views-migration.test.ts` (re-aplicar el archivo, catálogo, SQL vieja). El hash SQL debe dar `6927e138b0220443bd0f9503f759f9fe3250423d7009796d2dfc98ccf3dae4a4` para `channel-123/prediction-456` y coincidir con `twitchMarketHash` para `b/p` y `ñandú/prédiction ✓`. La SQL "vieja" se copia como texto en el test: `INSERT` de `src/cloud/plot/twitch.ts:25` (con y sin `ON CONFLICT`), consulta del router (`provider-router.ts:37-40`), `binding` (`runtime.ts:82`) y `allMarkets` (`runtime.ts:30`). Autorización: 200 filas, `countQueries` = 1 por llamada, `EXPLAIN` con `enable_seqscan=off` usa `plot_twitch_markets_identity`, identidad desconocida → `false` sin llamar a `marketView`.
- **CA:** CA-6, CA-8.
- **Verificación:** `bash scripts/with-postgres.sh npx tsx --test tests/market-identity-migration.test.ts tests/plot-market-views-migration.test.ts tests/plot-sponsor-builder.test.ts tests/session-query.test.ts`
- **Depende de:** T-1 (orden: medir antes de cambiar). **Acoplada con** T-4 (usa la interfaz y la columna).

## T-3 · Índices de intents por wallet (grupo B, independiente)
- **Archivos:** `migrations/026-plot-managed-intents-wallet.sql` (nuevo); `src/cloud/plot/managed-intents.ts` (`initializeManagedIntents` lee 026 después de 023); `src/plot/sponsor.ts` (`initialize()`); `tests/intent-wallet-index.test.ts` (nuevo); `tests/plot-managed-actions.test.ts` (el caso `managed intent schema is installed transactionally in the sponsor pool` espera `statements[6]` = SQL de 026 y `statements[7]='COMMIT'`).
- **Estado que escribe:** índices `plot_managed_intents_wallet`, `plot_managed_intents_submitted`, `plot_sponsor_intents_wallet`.
- **Qué hacer:** §3.1 y §3.2. Test de índices en un esquema propio como `tests/analytics.test.ts:115-119` (`search_path` a `sponsor_<uuid>`, `initializeManagedIntents(pool)` y `new PlotSponsor(...).initialize()`), y también contra la base de la app (`migrate()` ya aplicó 026): `EXPLAIN` con `enable_seqscan=off` de la consulta de `byte-provider.ts:68`, de `recoverIntentOwner` (`solana-provider.ts:24-28`) para las dos tablas, de `bet-builder.ts:54` y de la del job (§2.5) usa el índice esperado. Re-aplicar 026 dos veces sin error y correr la SQL actual de intents (INSERT de `managed-intents.ts:98-99`, UPDATE de `:124`).
- **CA:** CA-7, CA-8.
- **Verificación:** `bash scripts/with-postgres.sh npx tsx --test tests/intent-wallet-index.test.ts tests/plot-managed-actions.test.ts tests/plot-sponsor.test.ts tests/analytics.test.ts tests/byte-bet-intents.test.ts`
- **Depende de:** T-1 (solo orden). Sin acoplamiento.

## T-4 · PLOT descubre las posiciones del dueño (grupo A)
- **Archivos:** `src/cloud/plot/solana.ts` (`PlotPositionAccount`, `positions?` en `PlotSolanaTransport` y en `finalizedRpcTransport`, `PlotMarketLookup`, `markets?` en la config, `account(wallet, only?)`, helpers `positionOf` y saldo); `src/cloud/plot/runtime.ts` (`markets:queries.markets` al construir el adapter); `scripts/measure-account-read.ts` y `tests/fixtures/plot-chain.ts` (usar `plotMarketQueries` para `binding` y `markets`); `tests/account-read-bounded.test.ts` (nuevo, casos a nivel adapter).
- **Estado que escribe:** ninguno persistido. Cambia la interfaz `SolanaPlotAdapter.account` (parámetro opcional) y `PlotSolanaTransport`.
- **Qué hacer:** §2.2 completo. Con `only` el algoritmo no cambia (debe seguir dando `batches==[5]` en `tests/plot-solana.test.ts`). Casos (llamando al adapter directo, sin router): `PLOT account lists claimed, lost, canceled and open positions exactly as the full-history read` (compara `adapter.account(w)` contra `adapter.account(w, todasLasFilas)` por `marketId`, campo por campo), `a position whose market is not in this namespace is ignored`, `PLOT account of a wallet without positions reads only its balance` (1 `getProgramAccounts`, 1 lote `[ATA]`, 0 SQL de mercados), y en el adapter: sin `markets` o sin `positions` → rechaza con `Account discovery unavailable`.
- **CA:** CA-1, CA-4, CA-12.
- **Verificación:** `bash scripts/with-postgres.sh npx tsx --test tests/account-read-bounded.test.ts tests/plot-solana.test.ts tests/measure-account-read.test.ts`
- **Depende de:** T-1, T-2. **Acoplada con** T-5 (usa el descubrimiento).

## T-5 · El router deja de leer el historial (grupo A)
- **Archivos:** `src/markets/provider.ts` (`account(wallet, only?)`); `src/markets/solana-provider.ts:122`; `src/cloud/provider-router.ts` (§2.4); `src/markets/byte-provider.ts` (`account(wallet, only?)`, `targets` sin `only`, consulta de mercados con ventana, §2.5 primer y segundo punto); `tests/byte-mixed.test.ts` (el spy registra `${input.broadcaster}:${input.prediction}` en `lifecycle.create` y su `account(wallet)` lista esos mercados; las aserciones del test no cambian); `tests/account-read-bounded.test.ts` (casos HTTP); `tests/byte-provider-account.test.ts` (caso nuevo).
- **Estado que escribe:** ninguno persistido. Cambia la interfaz `MarketProvider.account`.
- **Qué hacer:** §2.1, §2.4, §2.5 (`account`). Casos: `GET /account with 200 markets and 2 positions makes 1 getProgramAccounts, 1 batch of 3 keys and the same SQL as with 20` y `GET /account fails closed: discovery unavailable, RPC error or foreign position answer 503, and 401/403 stay` (§6.3); en Byte, `Byte account without a market list reads only the markets open when its bets were placed (200 markets, 2 bets)`: 198 mercados con `closes_at` anterior a las apuestas, 2 apuestas `confirmed`; `account(wallet)` → 1 consulta a intents, la consulta de mercados devuelve ≤ 2 filas, ≤ 2 lecturas HTTP de mercado (`wrapFetch`), 0 `getTransaction`, y resultado igual a `account(wallet, todas)`.
- **CA:** CA-2, CA-3, CA-5, CA-12.
- **Verificación:** `bash scripts/with-postgres.sh npx tsx --test tests/account-read-bounded.test.ts tests/byte-provider-account.test.ts tests/byte-mixed.test.ts tests/session-query.test.ts tests/plot-solana.test.ts`
- **Depende de:** T-4. **Acoplada con** T-6 (mismo archivo `byte-provider.ts` y misma interfaz `MarketProvider`).

## T-6 · Reconciliación Byte acotada y job del worker (grupo A)
- **Archivos:** `src/markets/byte-provider.ts` (`RECONCILE_PER_READ`, `RECONCILE_READ_MS`, `bets()`, `reconcileSubmitted`); `src/markets/provider.ts` (`reconcileSubmitted?`); `src/cloud/worker.ts` (loop `byte-intent-worker`, §2.6); `tests/byte-provider-account.test.ts` (dos casos nuevos).
- **Estado que escribe:** `plot_managed_intents.status` (`submitted` → `confirmed`, vía `ManagedIntents.reconcile`, igual que hoy).
- **Qué hacer:** §2.5 (`bets` y `reconcileSubmitted`), §2.6, §6.3 CA-9 y CA-10. Casos: `Byte account reconciles at most the 3 newest submitted bets and waits at most 1.5 s` y `reconcileSubmitted confirms bets nobody reconciled, keeps unfinalized ones and stops when the lease is lost`. El caso existente de `:184` tiene que seguir pasando sin tocarlo.
- **CA:** CA-9, CA-10, CA-12.
- **Verificación:** `bash scripts/with-postgres.sh npx tsx --test tests/byte-provider-account.test.ts tests/byte-bet-intents.test.ts tests/byte-incentive-intents.test.ts`; `npm run typecheck` (cubre el cableado de `worker.ts`).
- **Depende de:** T-5. Se beneficia del índice parcial de T-3, pero no lo necesita para pasar.

## T-7 · La lane Byte no espera al feed cuando el anterior ya tenía sus mercados (grupo C, independiente)
- **Archivos:** `src/plot/client-controller.ts` (`refresh`, §2.7); `tests/plot-client-extras.test.ts` (caso nuevo).
- **Estado que escribe:** ninguno nuevo (lee `marketsCache`; escribe `laneReads` como hoy).
- **Qué hacer:** §2.7 y §6.3 CA-11. Caso: `the Byte lane is read alongside the feed when the previous feed had Byte markets`. Los casos de `:101`–`:180` pasan sin cambios.
- **CA:** CA-11.
- **Verificación:** `npx tsx --test tests/plot-client-extras.test.ts tests/byte-client.test.ts tests/byte-incentive-client.test.ts tests/byte-phantom-client.test.ts`; `npm run typecheck && npm run lint`.
- **Depende de:** T-1 (solo orden). Sin acoplamiento.

## T-8 · E2E de demo: "My bets" con lo ganado y lo perdido, a 360 y 320 px (grupo A)
- **Archivos:** `tests/account-read.e2e.ts` (nuevo).
- **Estado que escribe:** ninguno de producción (filas en el namespace del test).
- **Qué hacer:** §6.3 CA-14, con el patrón de `tests/market-feed.e2e.ts:19-118` y `:124-180` (textos y aserciones de la tarjeta de resolución). Caso: `My bets shows won and lost positions read from the chain by the server, at 360 and 320 px`. Necesita `npm run build` antes (sirve `dist/web`).
- **CA:** CA-14, CA-1.
- **Verificación:** `npm run build && bash scripts/with-postgres.sh npx playwright test tests/account-read.e2e.ts tests/market-feed.e2e.ts`
- **Depende de:** T-5 (el servidor descubre las posiciones), T-1 (fixture).

## T-9 · Medir después y verificación completa (grupo A)
- **Archivos:** `.humanlayer/tasks/issue-132-account-read-scales-with-history/medicion-despues.md` (salida); `07-progreso.md`.
- **Estado que escribe:** ninguno.
- **Qué hacer:** correr el mismo comando de T-1 con `--out …/medicion-despues.md`. Comprobar que con N=200 las SQL por pedido y las llamadas RPC coinciden con §8. Dejar en `07-progreso.md` las dos tablas y el comando de plot.cash (§7) para el cuerpo de la PR.
- **CA:** CA-13 (y verificación final de todos).
- **Verificación:** `bash scripts/with-postgres.sh npx tsx scripts/measure-account-read.ts --markets 100,200 --positions 2 --rpc-ms 0,100 --runs 30 --out .humanlayer/tasks/issue-132-account-read-scales-with-history/medicion-despues.md`; `npm run typecheck && npm run lint && npm run build`; `bash scripts/with-postgres.sh npm test`; `bash scripts/with-postgres.sh npx playwright test`.
- **Depende de:** T-1 a T-8.

## Cobertura
| CA | Tareas |
|---|---|
| CA-1 | T-4, T-8 |
| CA-2 | T-5 |
| CA-3 | T-5 |
| CA-4 | T-4 |
| CA-5 | T-4 (adapter), T-5 (HTTP) |
| CA-6 | T-2 |
| CA-7 | T-3 |
| CA-8 | T-2, T-3 |
| CA-9, CA-10 | T-6 |
| CA-11 | T-7 |
| CA-12 | T-4, T-5, T-6 (tests protegidos verdes en cada una) |
| CA-13 | T-1, T-9 |
| CA-14 | T-8 |

Despliegue: sin pasos manuales. Las migraciones 026 y 027 solo agregan y corren en la transacción del runner; 026 llega a la base del sponsor por `initializeManagedIntents` al arrancar. La PR lleva las tablas de `medicion-antes.md`/`medicion-despues.md` y el E2E de T-8 como demo, y se encola con `gh pr merge <PR> --merge --auto`.
