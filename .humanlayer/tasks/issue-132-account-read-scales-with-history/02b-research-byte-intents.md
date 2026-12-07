# 02b Research: Byte provider, managed intents, background processes (Q4-Q6)
Estado actual solamente. Rutas relativas a la raiz del repo.

## Q4. byte-provider.ts: respuesta de cuenta
`account(wallet, markets)` en `src/markets/byte-provider.ts:268-299`:
1. En paralelo: `bets(wallet)` y `usdcBalanceUnits(connection, wallet)` (`:269`).
2. `bets()` (`:64-81`) corre UNA query sobre `sponsorPool`:
   `SELECT id,user_id,status,signature,program_id,instruction,accounts,created_at FROM plot_managed_intents WHERE wallet=$1 AND program_id=$2 AND operation='place_prediction' AND status IN ('submitted','confirmed')`
   Sin LIMIT ni rango de fechas: trae todo el historial de apuestas de la wallet, y decodifica cada fila (`decodePlaceBetToken`, `:77`).
3. Reconciliacion dentro del request (`:72-74`): `Promise.all` sobre TODAS las filas con `status==='submitted' && signature`, llama `managed.reconcile(user_id,id).catch(()=>row)`. Sin limite de concurrencia ni timeout propio. `reconcile` (`src/cloud/plot/managed-intents.ts:150-168`) hace 1 SELECT (`getIntent`) + `connection.getTransaction(sig,{commitment:'finalized'})`; si hay tx, `UPDATE plot_managed_intents SET status=$1 WHERE id=$2` (`:165`). Si la tx aun no existe devuelve la fila y sigue `submitted`.
4. Si no hay apuestas: retorna `readStatus:'finalized'`, positions `[]` (`:271`).
5. Agrupa apuestas por `bet.market` (cuenta on-chain) (`:272-273`). Query de mercados: `SELECT broadcaster,prediction,provider_market_id,created_at,closes_at FROM plot_private.plot_twitch_markets WHERE namespace=$1 AND provider_id=$2 AND provider_market_id IS NOT NULL` (`:274-276`), sin filtro de fase/fecha. Filtro en memoria `open` (`:278`, `CLOCK_SKEW_MS=60_000`, `:35`): el mercado debia estar abierto cuando se preparo alguna apuesta (`created_at <= at+skew && closes_at >= at-skew`).
6. `targets` = los `markets` recibidos (del router) que coinciden con `candidates` (`:279-280`).
7. Por cada target, `Promise.allSettled` (`:282-285`, sin tope de concurrencia): `chainOf(pm)` (cache en memoria `chainMarkets`, `:108-115`; si falta -> `partner.market(pm)` HTTP a Byte) y, si la wallet tiene apuestas en esa cuenta, `fromByte(pm, position(...))` (`:100-107`; si un mercado fallo hay backoff `FAILED_READ_MS=30_000` en memoria, `:31`).
8. `position()` (`:117-137`): `lifecycle.binding()` = 1 SELECT a `plot_twitch_markets` por (namespace,broadcaster,prediction,provider_id) + `partner.market(pm)` (`src/markets/byte/lifecycle.ts:53-69`), luego `lifecycle.read()` (otra `binding`, `:113-114`). Si cancelado o ganado, `delivery()` por cada apuesta (`:83-98`): `getAccountInfo(bet,'confirmed')`, y si cerrada `getSignaturesForAddress(limit:1)` + `getTransaction`; resultado cacheado en `received` (Map en memoria, `:82`, solo para cerradas con pago). Perdedor: `payout='0'` sin RPC (`:126`).
9. `readStatus`: `'confirming'` si hay alguna `submitted` o algun mercado con apuestas no leido; si no `'finalized'` (`:289-293`).
- Timeouts: no hay timeout en `account()`. Constantes: `BYTE_VIEWS_MS=3_000` (`:33`, solo `marketViews`), `ABANDONED_AFTER='3 minutes'` (`:37`).
- "Vuelve a traer mercados": no re-lee la lista; usa los `markets` que le pasa el router + la query `plot_twitch_markets` del paso 5 + `partner.market` por mercado (cache 3 s segun comentario `:238`, `partner` en `src/markets/byte/`).
- Tests: `tests/byte-provider-account.test.ts` (Postgres real via `withDatabase`, fixture RPC/HTTP de Byte `tests/fixtures/byte-transport.js`; `fixture.state.calls` registra llamadas, `:80`; contador de `fetch` `:76`; `wrapConnection`/`wrapFetch` opcionales en `harness`, `:25`).

## Q5. plot_managed_intents
### Esquema e indices (unica migracion que la crea/toca: `migrations/007-plot-managed-intents.sql:1-21`)
Columnas: id uuid PK, user_id, idempotency_key, request_hash, wallet, operation, program_id, instruction, accounts jsonb, created_at default now(), expires_at, status default 'prepared', signature. 
Indices: PK(id); UNIQUE `plot_managed_intents_idempotency (user_id, idempotency_key)` (`:15`); UNIQUE parcial `plot_managed_intents_signature (signature) WHERE signature IS NOT NULL` (`:18-20`). `REVOKE ALL ... FROM PUBLIC` (`:21`).
NO hay indice por `wallet`, `status`, `program_id` ni `operation`. Otras migraciones solo la mencionan en comentarios: `022-plot-byte-incentives.sql:2,5` (tabla hija `plot_byte_incentives.intent_id`, sin FK declarada segun comentario). Ninguna otra migracion hace ALTER sobre ella.
Se crea tambien fuera del runner: `initializeManagedIntents(pool)` (`src/cloud/plot/managed-intents.ts:27-39`) lee y ejecuta 007, 012-plot-managed-rent-grants, 022, 023 en una transaccion con `pg_advisory_xact_lock(173918,2)` sobre el `sponsorPool` (llamado desde `src/cloud/plot/runtime.ts:47`; en tests `tests/byte-provider-account.test.ts:26`). Test del contrato: `tests/plot-managed-actions.test.ts:~277-283`.

### Queries (WHERE)
Lecturas:
- `src/markets/byte-provider.ts:68` `WHERE wallet=$1 AND program_id=$2 AND operation='place_prediction' AND status IN ('submitted','confirmed')` (cuenta).
- `byte-provider.ts:146` `WHERE id=$1 AND wallet=$2 AND program_id=$3` (ownIntent).
- `byte-provider.ts:180` `WHERE id=$1`; `:326` `WHERE id=$1 AND wallet=$2` (fundingTarget).
- `src/markets/byte/bet-builder.ts:54` `WHERE wallet=$1 AND program_id=$2 AND operation='place_prediction' AND status IN ('submitted','confirmed') AND accounts->0->>'pubkey'=$3`.
- `src/markets/byte/payout.ts:27` `WHERE program_id=$1 AND operation='place_prediction' AND status IN ('submitted','confirmed') AND accounts->0->>'pubkey'=$2` (por mercado; fallback de cobro).
- `src/markets/byte/incentives.ts:110` JOIN `plot_byte_incentives b ON b.intent_id=i.id WHERE i.id=$1 AND i.program_id=$2 AND i.operation='add_incentive'`; `:151` `WHERE id=$1`; `:309` JOIN en `registerPending` (`b.status`/`i.status IN ('submitted','confirmed') AND i.signature IS NOT NULL`, ORDER BY b.created_at LIMIT BATCH).
- `src/markets/solana-provider.ts:24-28` (`recoverIntentOwner`) `WHERE wallet=$1 AND (id|idempotency_key)=$2 ORDER BY created_at LIMIT 2` (tabla parametrizada; llamado con `plot_managed_intents` en `byte-provider.ts:308` e `incentives.ts:275`).
- `src/cloud/plot/managed-intents.ts:87` `WHERE user_id=$1 AND idempotency_key=$2`; `:106` `WHERE id=$1 AND user_id=$2 FOR UPDATE`; `:113` `WHERE signature=$1 AND id<>$2`; `:145`, `:153` `WHERE id=$1 AND user_id=$2`.
- `src/cloud/plot/operation-analytics.ts:44` `WHERE id=$1 AND wallet=$2 AND status<>'failed'`.
Escrituras:
- INSERT `managed-intents.ts:98-99` (prepare, status 'prepared').
- UPDATE `managed-intents.ts:124` (`SET status,signature WHERE id=$3`), `:157` (`SET status='failed' WHERE id=$1 AND user_id=$2 AND status='prepared' AND signature IS NULL`), `:165` (`SET status=$1 WHERE id=$2`).
- UPDATE `byte-provider.ts:159`, `incentives.ts:139` (`SET status='failed' WHERE id=$1 AND status='prepared' AND signature IS NULL`); `byte-provider.ts:178`, `incentives.ts:149` (`SET status='failed',signature=$2 WHERE id=$1 AND status='prepared' AND signature IS NULL AND NOT EXISTS(SELECT 1 ... WHERE signature=$2)`).
Tests que escriben/leen directo: `tests/analytics.test.ts:123`, `byte-payout.test.ts:44`, `byte-provider-account.test.ts:54,194`, `byte-funding.test.ts:138,142`, `byte-incentive-intents.test.ts`, `byte-bet-intents.test.ts`, `plot-managed-actions.test.ts:224-229` (stub por `sql.includes`).

### Runner de migraciones (`src/cloud/database.ts:39-53`)
- `Database.migrate()` usa `directPool` (DIRECT_DATABASE_URL si existe, si no el pool normal, `:30-31`).
- UNA sola transaccion para todo: `BEGIN`, `SET LOCAL lock_timeout='20s'`, `SET LOCAL statement_timeout='60s'`, `pg_advisory_xact_lock(173918,1)`, crea `plot_private.schema_migrations(name PK, applied_at)`, lee los nombres aplicados, y por cada archivo pendiente ejecuta el SQL completo (`client.query(readFileSync(...))`) + INSERT del nombre; al final `COMMIT`; error -> `ROLLBACK`.
- Numeracion: archivos `migrations/NNN-*.sql` (regex `/^\d+.*\.sql$/`), ordenados con `.sort()` lexicografico por nombre completo; la identidad es el nombre, no el numero. Hay prefijos repetidos (`012-identity`, `012-plot-managed-rent-grants`; `014-lol-market-creation`, `014-market-provider`). Ultima: `025-plot-market-views.sql`. Cada archivo es idempotente por convencion (`IF NOT EXISTS`).
- `CREATE INDEX CONCURRENTLY`: no funciona hoy. Postgres lo rechaza dentro de un bloque de transaccion y el runner envuelve todo en BEGIN/COMMIT. No hay ningun `CONCURRENTLY` en `migrations/` ni `src/` (grep vacio). Tambien aplica el `statement_timeout` de 60 s a todo el lote.
- `migrate()` se llama al arrancar: `src/cloud/server.ts:7` (via `documents.migrate()`), `src/cloud/worker.ts:16`, `scripts/e2e-server.ts:13`, `tests/fixtures/database.ts:13`. Cuando sponsorPool es otra base, el esquema lo crea `initializeManagedIntents`, no `migrate()` (comentario `022:2`: `migrate()` tambien lo aplica a la base de la app, donde queda sin uso).

## Q6. Procesos de fondo
Un solo proceso worker: `src/cloud/worker.ts`. Patron de registro:
```ts
async function loop(name,work:(canRun)=>Promise<void>,pauseMs=5000){ while(!stopping){ if(await database.lease(name,owner,30)){ /* renueva lease cada 8s */ await work(canRun) } ... await delay(pauseMs) } }   // :22-32
await Promise.all([
 ...(lol?[loop('lol-creation-worker',canRun=>lol.tick(canRun))]:[]),
 loop('payout-worker',canRun=>payFinishedMarkets(...)),
 loop('lol-resolution-worker',canRun=>lolResolution.tick(canRun)),
 loop('market-view-worker',canRun=>refreshViews(canRun),1000),
 ...(byte?.incentives?[loop('byte-incentive-worker',canRun=>byte.incentives!.registerPending(canRun))]:[]),
 loop('twitch-chat-worker',canRun=>bot.sync(...)),
 loop('twitch-worker',async canRun=>{...}),
]);   // :39-58
```
Un job nuevo = otra entrada `loop('<nombre>', canRun=>...)` en ese `Promise.all`; la exclusion entre instancias es un lease por nombre en `plot_private.leases` (`database.ts:lease/ownsLease/release`), `canRun()` revalida el lease. Objetos compartidos creados antes (`providers` `:18`, `refreshViews` `:38`).
Que hace cada uno respecto a intents/mercados/posiciones:
- `market-view-worker` (`src/markets/views.ts:15-`): llama `provider.marketViews(refs,{timeoutMs})` por provider y escribe `plot_market_views` (migracion 025); es el unico escritor. Solo vistas de mercado (pools/fase), no posiciones ni intents.
- `payout-worker` (`payFinishedMarkets`, `src/cloud/plot/twitch.ts`) y `twitch-worker` (`reconcileTwitchMarkets`): cierran/resuelven/pagan mercados; el pago de Byte lee intents `submitted|confirmed` por mercado (`byte/payout.ts:27`).
- `byte-incentive-worker` (solo si `PLOT_BYTE_INCENTIVES=1`, `byte-provider.ts:~338`): `registerPending` procesa intents `add_incentive` (bounties), no `place_prediction`.
- Reconciliar intents `place_prediction` `submitted` -> `confirmed`: NO encontrado en ningun worker. Solo ocurre dentro del request de cuenta (`byte-provider.ts:72-74`) o por la accion `intent.reconcile` del cliente (`byte-provider.ts:~315`).
- Actualizar posiciones/cobros: NO encontrado (no hay tabla de posiciones; se recalculan en cada request, ver Q4).

## Testing patterns
- Con DB real: `bash scripts/with-postgres.sh npm test` (Postgres descartable; `PLOT_TEST_DATABASE_URL`, `tests/fixtures/database.ts:7-22`, `withDatabase` migra por namespace aleatorio y limpia tablas `plot_private.*` con `namespace`; las tablas de intents (esquema public) no llevan namespace).
- Byte: `tests/byte-provider-account.test.ts` usa `byteFixture` (`tests/fixtures/byte-transport.js`) con `connection` y `fetch` falsos, inserta intents con INSERT directo y avanza el reloj (`clock.now`). Para contar: `fixture.state.calls`, un `fetch` envuelto que incrementa, `wrapConnection`.
- Sin DB: `tests/plot-managed-actions.test.ts` stubea `pool.query` matcheando `sql.includes(...)` y verifica las sentencias de `initializeManagedIntents` (BEGIN, advisory lock, CREATE TABLE..., COMMIT).
- No encontrado: contador generico de queries SQL; ningun test de migraciones que cubra indices de `plot_managed_intents`.
