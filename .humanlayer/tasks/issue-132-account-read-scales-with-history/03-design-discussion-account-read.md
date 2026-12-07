---
task: issue-132-account-read-scales-with-history
type: design-discussion
repo: plotcash/twitch-predict
branch: agent/issue-132-la-lectura-de-cuenta-crece-con-todo-el-h-54ck
sha: 8ed2107
---

# Design discussion: la lectura de cuenta crece con todo el historial (#132)

## Summary of change request
`GET /api/plot/v1/account` se pide cada 5–10 s por viewer y por provider, y hoy cuesta en proporción a **todos los mercados que existieron**, no a los que el viewer usó. Hay que: medir antes y después (local, 200 mercados), leer solo los mercados donde la wallet tiene posición, sacar la reconciliación sin tope del camino de lectura de Byte (y garantizar que un intent `submitted` termine `confirmed` aunque nadie lo pida), indexar las búsquedas por wallet de intents, hacer que preparar una apuesta encuentre su mercado sin traer la tabla, y que la lane extra del cliente no espere al feed cuando no hace falta. Montos, saldo y estados idénticos a hoy.

## Current State
- El viewer ve su saldo y sus apuestas (abiertas, ganadas, perdidas, reembolsadas) en el panel de mercados y en la billetera; se refresca solo cada 5–10 s.
- Cada refresco hace que el servidor revise cada mercado que el provider tuvo alguna vez, para averiguar si el viewer apostó: con 200 mercados son 201 consultas a la base y 401 cuentas de la red en 5 lecturas en serie (PLOT). Para Byte, además, se confirman en el mismo pedido todas las apuestas pendientes de la wallet, sin tope de tiempo.
- Al preparar una apuesta PLOT el servidor recorre toda la tabla de mercados calculando un hash por fila para encontrar uno.
- En el cliente, la cuenta por defecto ya se pide en paralelo con el feed; la cuenta de Byte, cuando no le toca por sí sola, espera a que llegue el feed para decidir si pedirla.

## Desired End State
- El costo de un refresco de cuenta depende de las posiciones del viewer (y de las apuestas Byte que tenga), no del historial: PLOT hace 1 consulta de mercados y 2 llamadas a la red (posiciones del dueño + un lote con saldo y sus mercados), sin importar si hay 20 o 2 000 mercados.
- Las posiciones cobradas, perdidas o reembolsadas siguen apareciendo con su resultado; saldo, apuesta, cobro y estado salen de la misma cuenta on-chain y la misma fórmula que hoy.
- Ninguna apuesta Byte confirmada queda `submitted` para siempre porque el viewer no volvió: un job del worker la confirma. El pedido de cuenta reconcilia como mucho unas pocas, con un tope de tiempo.
- Preparar una apuesta busca su mercado por índice.
- Un script reproducible deja en la PR la latencia local antes/después y su desglose.

## What we're not doing
- No tocamos `marketView`, el feed ni `plot_market_views` (#129), ni el middleware de sesión.
- No agregamos una tabla de "participación" por wallet ni guardamos posiciones en la base: la fuente de verdad sigue siendo la cadena.
- No cambiamos el formato de la respuesta (`PlotAccount`) ni el cálculo de cobro/ganancia neta del cliente.
- No indexamos `byte/payout.ts:27` (busca por mercado, no por wallet; corre en el worker).
- No cambiamos `readExtraMarkets` ni el intervalo de polling.
- No marcamos como `failed` intents `submitted` viejos que nunca finalizan: el job los reintenta, igual que hoy el pedido de cuenta (cambiar ese estado sería una decisión de datos/dinero fuera del alcance).
- Nada en producción: la medición en plot.cash queda para el dueño (comando provisto).

## Proposed End State Architecture

### Forma de los datos (primero)

Lo que cruza el límite router → provider es "qué mercados mirar para esta wallet". Dos formas:

**Forma A — el provider descubre (elegida).**
```ts
// src/markets/provider.ts
account(wallet:string, only?:MarketReference[]):Promise<PlotAccount>;   // `only` restringe; sin él, el provider descubre
// src/cloud/plot/solana.ts
interface PlotSolanaTransport { …; positions?(program:PublicKey, owner:PublicKey):Promise<{pubkey:PublicKey;account:AccountInfo<Buffer>}[]>; }
type PlotMarketLookup=(identities:string[])=>Promise<{broadcaster:string;prediction:string;binding:MarketBinding}[]>;
new SolanaPlotAdapter(transport,{…, binding, markets?:PlotMarketLookup});
// router
res.json(await target.account(user.wallet));
```
- Un solo dueño de "en qué mercados participó la wallet": cada provider, con su propia fuente de verdad (PLOT: cuentas `Position` del dueño en la cadena; Byte: sus intents). El router no sabe nada de mercados.
- `only` se mantiene opcional para que `tests/plot-solana.test.ts` y `tests/byte-provider-account.test.ts` sigan llamando `account(wallet, lista)` sin cambiar expectativas; con lista, el comportamiento es exactamente el de hoy.

**Forma B — el router acota la lista (descartada).**
```ts
// nueva tabla plot_wallet_markets(namespace,wallet,broadcaster,prediction) escrita al preparar/enviar
SELECT … FROM plot_twitch_markets WHERE namespace=$1 AND provider_id=$2
  AND (phase IN ('open','locked') OR (broadcaster,prediction) IN (SELECT … FROM plot_wallet_markets WHERE wallet=$3))
target.account(wallet, rows)
```
- Dos dueños del mismo estado (los providers escriben la participación, el router la lee), migración con backfill desde bytes de transacciones en otra base (sponsor), y queda incompleta: `place_prediction` acepta cualquier `payer` (`programs/plot/onchain/src/lib.rs:422-425`), así que puede haber posiciones que el servidor nunca registró y que hoy sí se muestran. Además el router tendría que saber de fases y wallets.

Se elige A: un dueño por estado, quien llama sabe menos (solo la wallet) y no hay estado nuevo que mantener en sincronía.

### Flujo PLOT (nuevo, sin `only`)

```mermaid
sequenceDiagram
  participant R as router /account
  participant A as SolanaPlotAdapter.account(wallet)
  participant RPC as RPC (finalized)
  participant DB as app DB
  R->>A: account(wallet)
  A->>RPC: getProgramAccounts(program, dataSize 92, disc Position, owner@41)  [1 llamada]
  RPC-->>A: K posiciones (pubkey + datos)
  A->>RPC: getMultipleAccounts([ATA, K mercados únicos])  [ceil((K+1)/100), normalmente 1]
  A->>A: identity = market.data[41..73] (tras checkedAccount 'Market')
  A->>DB: markets(identities): SELECT broadcaster,prediction,outcomes … WHERE namespace AND provider_id='solana-devnet' AND market_identity=ANY($3)  [1 query]
  A->>A: por posición: binding.identity==twitchMarketHash(b,p), PDA(position,market,owner)==pubkey, parseMarket, mismos checks y payout() de hoy
  A-->>R: {wallet,balance,positions,readStatus:'finalized'}
```
- Posiciones cuyo mercado no está en la base de este namespace/provider se ignoran (hoy tampoco se leen). Mercado sin inicializar → se salta (igual que hoy).
- El parseo de posición (checks, `optionId`, `stake`, `sequence`, `claimed`, `payout`, `chainStatus`) se extrae a un helper privado que usan **los dos caminos** (`only` y descubrimiento): una sola fórmula de dinero.
- Orden de `positions`: el de la consulta (`ORDER BY created_at DESC NULLS LAST, broadcaster, prediction`). El cliente busca por `marketId` (`client-controller.ts:296`, `plot-market-panel.tsx:311,332`), el orden no importa.

### Columna de identidad del mercado (migración `027-plot-market-identity.sql`, app DB)
```sql
CREATE OR REPLACE FUNCTION plot_private.plot_identity_part(value text) RETURNS bytea LANGUAGE sql IMMUTABLE STRICT PARALLEL SAFE AS $$ … u32LE(octet_length) || convert_to(value,'UTF8') $$;
CREATE OR REPLACE FUNCTION plot_private.twitch_market_hash(broadcaster text, prediction text) RETURNS text LANGUAGE sql IMMUTABLE STRICT PARALLEL SAFE AS $$
  SELECT encode(sha256(convert_to('plot:market:v1','UTF8')||plot_private.plot_identity_part('twitch')||plot_private.plot_identity_part(broadcaster)||plot_private.plot_identity_part(prediction)),'hex') $$;
REVOKE ALL ON FUNCTION … FROM PUBLIC;
ALTER TABLE plot_private.plot_twitch_markets ADD COLUMN IF NOT EXISTS market_identity text
  GENERATED ALWAYS AS (plot_private.twitch_market_hash(broadcaster, prediction)) STORED;
CREATE INDEX IF NOT EXISTS plot_twitch_markets_identity ON plot_private.plot_twitch_markets (namespace, market_identity);
```
Sirve a la cuenta PLOT y a `authorizeMarket`. Generada: el código anterior (que inserta con lista de columnas, `twitch.ts:25`) la llena sin saber que existe.

### Byte
- `account(wallet, only?)`: sin `only`, `targets` = candidatos (hoy el router pasaba todas las filas del provider; la intersección con los candidatos, que ya filtran `namespace`+`provider_id`, da lo mismo).
- La query de mercados se acota en SQL con la ventana de las apuestas (`closes_at >= min(at)-skew AND (created_at IS NULL OR created_at <= max(at)+skew)`); el filtro exacto `open` en memoria se mantiene igual.
- Reconciliación en el pedido: solo las `RECONCILE_PER_READ=3` `submitted` más nuevas, con `RECONCILE_READ_MS=1_500` de tope total (`Promise.race`); lo que no llega sigue `submitted` y la cuenta sale `confirming` (la escritura de un reconcile tardío igual termina en segundo plano).
- Job nuevo en el worker: `loop('byte-intent-worker', canRun=>byte.reconcileSubmitted!(canRun))`, cada 5 s: `SELECT id,user_id FROM plot_managed_intents WHERE program_id=$1 AND operation='place_prediction' AND status='submitted' AND signature IS NOT NULL ORDER BY created_at DESC LIMIT 100`, y `managed.reconcile` de a uno (concurrencia 5), revisando `canRun()` entre lotes.

### Índices de intents
- `026-plot-managed-intents-wallet.sql` (lo aplican `migrate()` en la app DB **y** `initializeManagedIntents` en la sponsor DB, agregándolo a su lista después de 023):
  ```sql
  CREATE INDEX IF NOT EXISTS plot_managed_intents_wallet ON plot_managed_intents (wallet);
  CREATE INDEX IF NOT EXISTS plot_managed_intents_submitted ON plot_managed_intents (created_at) WHERE status = 'submitted';
  ```
- `plot_sponsor_intents` (la crea `PlotSponsor.initialize()`, no el runner): `CREATE INDEX IF NOT EXISTS plot_sponsor_intents_wallet ON plot_sponsor_intents (wallet)` dentro de `this.locked(...)` (advisory lock `plot_sponsor_v1`), para que server y worker arrancando a la vez no choquen.

### `authorizeMarket`
`SELECT broadcaster,prediction FROM plot_private.plot_twitch_markets WHERE namespace=$1 AND market_identity=$2` (1 fila por índice), se re-verifica `twitchMarketHash(b,p)===identity` en JS y sigue `chain.marketView` como hoy. Las tres consultas de mercados de PLOT (`binding`, `markets`, `byIdentity`) viven en un helper exportado `plotMarketQueries(pool, namespace)` en `runtime.ts`, que usan el runtime, el test y el script de medición.

### Cliente
En `refresh` (`client-controller.ts:236-240`), una lane que no está "due" decide con el feed **anterior** (`this.marketsCache`) si ya tiene mercados de su provider; solo si el anterior no los tiene espera al feed nuevo, como hoy. Nunca lee menos que hoy; si el feed anterior tenía mercados de la lane, la lee en paralelo con el feed en vez de después.

### Medición (antes y después)
`scripts/measure-account-read.ts`, corre con `bash scripts/with-postgres.sh npx tsx scripts/measure-account-read.ts --markets 100,200 --positions 2 --rpc-ms 0,100 --runs 30`:
- Base temporal con namespace propio y `migrate()`; inserta N mercados PLOT (`provider_id='solana-devnet'`, mezcla de fases), y un transporte en memoria con Config, N `Market`, posiciones de la wallet medida en 2 mercados (una resuelta cobrada, una abierta), 300 posiciones de otras wallets y el ATA. El transporte implementa `account`, `accounts` (lotes de 100 en serie, como `finalizedRpcTransport`) y `positions` (filtro por owner sobre el mapa), y espera `rpc-ms` por llamada para simular la red.
- Provider mínimo (`fixtureProvider({config:{id:'solana-devnet',…}, account:(w,o)=>adapter.account(w,o)})`) dentro de `cloudApp(...).listen(0)`, sesión con `accounts.walletLogin(wallet)`, 3 de calentamiento y `runs` pedidos HTTP secuenciales a `GET /api/plot/v1/account`.
- Reporta por (N, rpc-ms): latencia p50/p95/max (ms), queries SQL por pedido y ms SQL por pedido (envolviendo `pool.query`), llamadas RPC por método (`getMultipleAccounts`, `getProgramAccounts`, `getAccountInfo`) y claves leídas por pedido, ms RPC simulados. Sale como tabla markdown para pegar en la PR.
- "Antes": la tarea 1 agrega el script sobre el código actual (con las queries copiadas de `runtime.ts:82`) y se corre antes de cualquier otro cambio; "después": la misma invocación al final. El transporte ya trae `positions`, que el código viejo ignora.
- En plot.cash (si el dueño quiere): `curl -s -o /dev/null -w '%{time_total}\n' -H "Authorization: Bearer $TOKEN" https://plot.cash/api/plot/v1/account` repetido 20 veces, antes y después del deploy.

### Costos esperados (N mercados, K posiciones de la wallet)
| | Hoy | Después |
|---|---|---|
| SQL de mercados por `/account` PLOT | 1 + N | 1 |
| Cuentas leídas | 1 + 2N (lotes de 100 en serie) | K posiciones (1 gPA) + 1 + K (1 lote si K ≤ 99) |
| Llamadas RPC con N=200, K=2 | 5 `getMultipleAccounts` | 1 `getProgramAccounts` + 1 `getMultipleAccounts` |
| Byte, reconcile en el pedido | todas las `submitted`, sin tope | ≤ 3, ≤ 1,5 s |
| `authorizeMarket` | N filas + N sha256 | 1 fila por índice |

## Decisiones tomadas
1. **PLOT descubre posiciones con `getProgramAccounts` por owner (offset 41), no con una tabla local ni filtrando por fase.** Evidencia: la cuenta `Position` no se cierra al cobrar/perder (`lib.rs:331,340`; 02a §3), así que el gPA devuelve también las cobradas y perdidas y el resultado sigue apareciendo; el layout (owner 41–72) está en `lib.rs:539-548`; el mismo transporte ya usa `getProgramAccounts` con `dataSize`+`memcmp` en producción para pagar (`solana.ts` `unclaimed`, usado por `payout-worker`), así que el RPC lo admite. Filtrar por fase en la base no sirve: la base no sabe si la wallet tiene algo en un mercado terminal. Una tabla local queda incompleta porque cualquier `payer` puede crear la posición (`lib.rs:424-425`). Mismo número de llamadas RPC por poll que hoy con ~83 mercados (2), menos con más historial.
2. **El mapeo mercado on-chain → fila usa la identidad que el `Market` ya guarda (offset 41–73) y una columna generada `market_identity`.** Prototipo en Postgres 18 (scratchpad `proto/identity.sql`): el hash SQL coincide con `twitchMarketHash` para `channel-123/prediction-456` (`6927e138…`, mismo vector que `tests/plot-solana.test.ts`), `b/p` y `ñandú/prédiction ✓`; idempotente al re-correr (`IF NOT EXISTS`); un `INSERT` con lista de columnas como el del código anterior la llena, y `ON CONFLICT … DO UPDATE` la recalcula; `ALTER … ADD COLUMN … GENERATED … STORED` corre dentro de `BEGIN` con `lock_timeout`/`statement_timeout` como el runner; el `EXPLAIN` usa el índice `(namespace, market_identity)`. `convert_to` es STABLE (`provolatile='s'`), por eso va dentro de funciones SQL IMMUTABLE (destino fijo UTF8); todas las referencias calificadas con esquema. Las funciones quedan sin `EXECUTE` para `PUBLIC` (patrón de 006); el rol de la app es el dueño de las tablas (no hay `GRANT` en ninguna migración), así que puede evaluarlas.
3. **Forma A en el límite router→provider** (ver arriba): `account(wallet, only?)`, el router deja de consultar mercados.
4. **Dos caminos PLOT, una fórmula.** Con `only` se mantiene el algoritmo de hoy (lo fijan los tests protegidos, incluido `batches==[5]`); sin `only` se descubre. Ambos usan el mismo helper de parseo de posición. Sin `transport.positions` o sin `config.markets`, el descubrimiento lanza error (→ 503), no cae a leer todo el historial.
5. **Byte reconcilia acotado en el pedido + job del worker**, en vez de sacar la reconciliación del pedido: `tests/byte-provider-account.test.ts:184-196` espera que `account()` deje el intent `confirmed`, y el ticket prohíbe cambiar esas expectativas; el criterio admite "o queda acotada en tiempo". El job garantiza el `confirmed` cuando nadie vuelve (hoy ningún job lo hace, 02b Q6). Topes 3 / 1,5 s: debajo del poll de 5 s y del `BYTE_VIEWS_MS` de 3 s.
6. **Índice de intents por `(wallet)` simple** (no compuesto): cubre las cuatro búsquedas por wallet (`byte-provider.ts:68,146,326`, `bet-builder.ts:54`, `recoverIntentOwner`) con pocas filas por wallet; más un parcial por `status='submitted'` para que el job no recorra la tabla. Sin `CONCURRENTLY` (el runner usa una transacción; tablas de miles de filas, el lock de escritura dura ms).
7. **El índice vive en un archivo de migración nuevo que también lista `initializeManagedIntents`**, porque en producción `plot_managed_intents` está en la sponsor DB y solo ese inicializador la toca (02b Q5). El de `plot_sponsor_intents` va en `PlotSponsor.initialize()` bajo su advisory lock, porque esa tabla no está en `migrations/`.
8. **Compatibilidad con el código anterior**: columna generada + funciones + índices solo agregan; el código viejo no los lee y sus `SELECT *` mapean campos explícitos (`read.ts`, `twitch.ts`). Un test de migración (patrón `tests/plot-market-views-migration.test.ts`) corre la SQL vieja del router, de `authorizeMarket` y el `INSERT` de `twitch.ts` contra el esquema nuevo.
9. **Cliente: solo la lane extra cambia**; la cuenta por defecto ya va en paralelo con el feed (`client-controller.ts:241-246`). `readExtraMarkets` necesita las posiciones y el feed para saber qué falta: se deja.
10. **Byte acota la query de mercados por la ventana de sus apuestas en SQL** y mantiene el filtro exacto en memoria; `chainOf` ya cachea por proceso, así que en régimen no hay red extra por mercados que no son de la wallet.
11. **Medir primero**: el script es la tarea 1 y su salida "antes" se registra en `07-progreso.md` antes de tocar el camino de lectura.
12. **Test que fija 200 mercados y 2 posiciones** (archivo nuevo `tests/account-read-bounded.test.ts`, Postgres real): PLOT por HTTP con el adapter real, transporte que cuenta y `plotMarketQueries` reales; afirma 1 `getProgramAccounts`, `batches==[[3]]` (ATA + 2 mercados), 0 lecturas de `Position` por PDA, queries SQL por pedido iguales con 20 y con 200 mercados, y que las posiciones son las mismas que `adapter.account(wallet, todos)` (el camino de hoy como oráculo, comparadas por `marketId`). Byte: 200 mercados (198 cerrados antes de las apuestas), 2 apuestas confirmadas, `account(wallet)` sin lista → 1 query a la sponsor DB, queries de app acotadas, ≤ 2 lecturas HTTP de mercado, 0 `getTransaction`, y mismo resultado que con la lista completa.

## Design Questions
Ninguna. Todo lo que quedaba se resolvió con el prototipo o se deduce del repo (ver "Decisiones tomadas").

## Resolved Design Questions
(vacío)

## Patterns to follow

**Transporte con filtros `memcmp`** — actual (`src/cloud/plot/solana.ts`, `finalizedRpcTransport`):
```ts
unclaimed:async(program,market)=>(await connection.getProgramAccounts(program,{commitment:'finalized',filters:[{dataSize:92},{memcmp:{offset:0,bytes:bs58.encode(hash('account:Position'))}},{memcmp:{offset:9,bytes:market.toBase58()}},{memcmp:{offset:90,bytes:bs58.encode(Buffer.from([0]))}}]})).map(({account})=>account),
```
propuesto:
```ts
// Anchor layout: owner at 41. Claimed and lost positions stay open, so this lists every position of the owner.
positions:async(program,owner)=>(await connection.getProgramAccounts(program,{commitment:'finalized',filters:[{dataSize:92},{memcmp:{offset:0,bytes:bs58.encode(hash('account:Position'))}},{memcmp:{offset:41,bytes:owner.toBase58()}}]})).map(({pubkey,account})=>({pubkey,account})),
```

**Router** — actual (`src/cloud/provider-router.ts:37-41`):
```ts
const {rows}=await database.query('SELECT broadcaster,prediction FROM plot_private.plot_twitch_markets WHERE namespace=$1 AND provider_id=$2',[database.namespace,target.config.id]);
res.json(await target.account(user.wallet,rows));
```
propuesto:
```ts
// Each provider finds the wallet's own markets; the history of markets is not read here.
res.json(await target.account(user.wallet));
```

**`authorizeMarket`** — actual (`src/cloud/plot/runtime.ts:30-35`): `(await allMarkets()).find(m=>twitchMarketHash(m.broadcaster,m.prediction)===identity.toString('hex'))`. Propuesto:
```ts
const market=await queries.byIdentity(identity.toString('hex'));if(!market)return false; // 1 row via (namespace, market_identity)
```

**Job del worker** — actual (`src/cloud/worker.ts:39-58`):
```ts
...(byte?.incentives?[loop('byte-incentive-worker',canRun=>byte.incentives!.registerPending(canRun))]:[]),
```
propuesto (al lado):
```ts
...(byte?.reconcileSubmitted?[loop('byte-intent-worker',canRun=>byte.reconcileSubmitted!(canRun))]:[]),
```

**Inicializador de la sponsor DB** — actual (`src/cloud/plot/managed-intents.ts:27-39`) lee 007, 012, 022, 023; propuesto: agrega `migrations/026-plot-managed-intents-wallet.sql` al final de la lista, y `tests/plot-managed-actions.test.ts` (no protegido) suma la sentencia esperada.

**Migración compatible + test** — seguir `migrations/025-plot-market-views.sql` (comentario de por qué el rollback la deja inerte, `IF NOT EXISTS`, `REVOKE … FROM PUBLIC`) y `tests/plot-market-views-migration.test.ts` (re-aplicar el archivo, revisar columnas/índices en el catálogo, correr la SQL previa).

**Contar queries** — `countQueries(db)` de `tests/session-query.test.ts:11-17`; **contar RPC** — transporte con `batches`/`singles` de `tests/plot-solana.test.ts:42-47`; **servidor HTTP con sesión** — `cloudApp(...).listen(0)` + `accounts.walletLogin` de `tests/market-feed-http.test.ts:27-33`.
