---
task: issue-132-account-read-scales-with-history
type: spec-tecnica
issue: 132
functional: 04-spec-funcional.md
design: 03-design-discussion-account-read.md
---
# Spec técnica: lectura de cuenta acotada a las posiciones del viewer

## 1. Forma de los datos y dueño del estado

### 1.1 Las dos formas evaluadas
Lo que cruza el límite router → provider es "qué mercados mirar para esta wallet".

**A (elegida): el provider descubre.** El router pasa solo la wallet. Cada provider sabe en qué mercados participó la wallet con su propia fuente de verdad: PLOT, las cuentas `Position` del dueño en la cadena (`getProgramAccounts` por owner); Byte, sus intents. `only` queda opcional para que los tests de hoy sigan llamando `account(wallet, lista)` con el comportamiento de hoy.
```ts
account(wallet:string, only?:MarketReference[]):Promise<PlotAccount>;   // router: target.account(user.wallet)
```

**B (descartada): el router acota la lista.** Tabla nueva `plot_wallet_markets(namespace,wallet,broadcaster,prediction)` que escriben los providers al preparar o enviar, y el router filtra `phase IN ('open','locked') OR (…) IN (SELECT … FROM plot_wallet_markets WHERE wallet=$3)`. Dos dueños del mismo estado (los providers escriben, el router lee), backfill desde bytes de transacciones en otra base, y queda incompleta: `place_prediction` acepta cualquier `payer` (`programs/plot/onchain/src/lib.rs:422-425`), así que hay posiciones que el servidor nunca registró y que hoy sí se muestran. Además el router tendría que saber de fases y wallets.

Motivo de A: un solo dueño por estado (la cadena para PLOT, los intents para Byte), quien llama sabe menos (solo la wallet) y no hay estado nuevo que mantener sincronizado.

### 1.2 Dueños
| Estado | Único escritor | Lectores |
|---|---|---|
| Posiciones PLOT | programa PLOT (cadena) | `SolanaPlotAdapter.account` |
| `plot_twitch_markets.market_identity` | Postgres (columna generada) | `plotMarketQueries` (`markets`, `byIdentity`) |
| `plot_managed_intents.status` (`submitted`→`confirmed`) | `ManagedIntents.reconcile` (llamado por la cuenta Byte acotada, `intent.reconcile` y el job nuevo) | cuenta Byte, job |
| Consultas SQL de mercados PLOT | `src/cloud/plot/market-queries.ts` | runtime, tests, script de medición |

## 2. Interfaces

### 2.1 `src/markets/provider.ts`
```ts
export interface MarketProvider {
 /** The wallet's balance and positions. Without `only`, the provider finds the wallet's own markets; with it, it reads exactly those. */
 account(wallet:string, only?:MarketReference[]):Promise<PlotAccount>;
 /** Confirms submitted bets nobody reconciled. The worker calls it every 5 s under a lease. Absent: nothing to reconcile. */
 reconcileSubmitted?(canRun:()=>Promise<boolean>):Promise<void>;
 …
}
```
`src/markets/solana-provider.ts:122`: `account:(wallet,only)=>chain.account(wallet,only)`.
`tests/fixtures/provider.ts` no cambia (su `account` ignora el segundo argumento).

### 2.2 `src/cloud/plot/solana.ts`
```ts
export type PlotPositionAccount={pubkey:PublicKey;account:AccountInfo<Buffer>};
export interface PlotSolanaTransport {
 …;
 /** Every Position of an owner. Claimed and lost positions are never closed, so they are listed too. */
 positions?(program:PublicKey, owner:PublicKey):Promise<PlotPositionAccount[]>;
}
/** Markets of this namespace and provider by on-chain identity (hex), in display order. */
export type PlotMarketLookup=(identities:string[])=>Promise<{broadcaster:string;prediction:string;binding:MarketBinding}[]>;
constructor(transport, config:{program;mint;paymentAuthority;resolver;binding:(b,p)=>Promise<MarketBinding>; markets?:PlotMarketLookup})
async account(wallet:string, only?:MarketReference[]):Promise<PlotAccount>
```
`finalizedRpcTransport` agrega, junto a `unclaimed`:
```ts
// Anchor layout: owner at 41. Claimed and lost positions stay open, so this lists every position of the owner.
positions:async(program,owner)=>(await connection.getProgramAccounts(program,{commitment:'finalized',filters:[{dataSize:92},{memcmp:{offset:0,bytes:bs58.encode(hash('account:Position'))}},{memcmp:{offset:41,bytes:owner.toBase58()}}]})).map(({pubkey,account})=>({pubkey,account})),
```
`testRpcTransport` lo hereda (devuelve `{...finalizedRpcTransport(…),sendMany}`).

**`account(wallet, only)` con `only`**: el algoritmo de hoy sin cambios (bindings por mercado, `many([ATA, N mercados, N posiciones])`). Lo fijan `tests/plot-solana.test.ts` (`batches==[5]`, `singles==1`).

**`account(wallet)` sin `only` (descubrimiento)**:
1. `await this.assertConfigForRead()`. Si falta `transport.positions` o `config.markets` → `throw new Error('Account discovery unavailable')` (el router responde 503). Nunca cae a leer el historial.
2. `found=await transport.positions(program, owner)`. Por cada una: `data=checkedAccount(account, program, 'Position', 92)`; exige `data[8]===1`, `data.subarray(41,73)` = owner y `addresses.position(new PublicKey(data.subarray(9,41)), owner).equals(pubkey)`; si no → `throw new Error('Invalid position')`.
3. Mercados únicos en el orden en que aparecen. Si no hay ninguno: `[token]=await this.many([ata])` → saldo, `positions:[]`, sin SQL.
4. `[token,...marketInfos]=await this.many([ata, ...mercados])` (un lote si K ≤ 99).
5. Identidad de cada mercado presente: `checkedAccount(info, program, 'Market', 449)` y `data.subarray(41,73).toString('hex')`. Mercado `null` → se salta.
6. `rows=await config.markets(identidades)` (se salta si no hay identidades).
7. Por cada `row` en el orden de `rows`: exige `row.binding.identity===twitchMarketHash(row.broadcaster,row.prediction)`, que esa identidad sea la del mercado leído y `addresses.market(identity).equals(direcciónDelMercado)` (si no, `'Market identity mapping mismatch'`); `m=this.parseMarket(row.binding, info)` (`MarketNotInitializedError` → se salta); y la posición se arma con el helper del punto siguiente. Posiciones cuyo mercado no vino en `rows` se ignoran.
8. Saldo con la misma validación de hoy. Devuelve `{wallet, balance, positions, readStatus:'finalized'}`.

**Una sola fórmula de dinero**: se extrae el bloque actual de `solana.ts:163-169` (checks de la posición, `optionId`, `stake`, `sequence`, `claimed`, `payout()`, `chainStatus`) a un método privado que usan los dos caminos:
```ts
private positionOf(item:MarketReference, m:ParsedMarket, market:PublicKey, owner:PublicKey, data:Buffer):PlotAccount['positions'][number]
```
También se extrae la lectura del saldo (`token` → `balance`) a un helper privado. Los mensajes de error no cambian.

### 2.3 `src/cloud/plot/market-queries.ts` (nuevo)
Un módulo chico en vez de dentro de `runtime.ts` (cambio menor respecto del diseño: así el test y el script no importan el runtime entero).
```ts
export const PLOT_PROVIDER_ID='solana-devnet';
export function plotMarketQueries(pool:Pool, namespace:string){
 return {
  /** Same SQL and errors as runtime.ts:82 today. */
  binding(broadcaster:string, prediction:string):Promise<MarketBinding>,
  /** SELECT broadcaster,prediction,outcomes FROM plot_private.plot_twitch_markets
   *  WHERE namespace=$1 AND provider_id=$2 AND market_identity=ANY($3::text[])
   *  ORDER BY created_at DESC NULLS LAST, broadcaster, prediction */
  markets:PlotMarketLookup,
  /** SELECT broadcaster,prediction FROM plot_private.plot_twitch_markets WHERE namespace=$1 AND market_identity=$2 LIMIT 1
   *  Re-checks twitchMarketHash(b,p)===identity in JS; null if absent or mismatched. */
  byIdentity(identity:string):Promise<MarketReference|null>,
 };
}
/** authorizeMarket for the sponsor builder: one indexed row, then the on-chain check of today. */
export function authorizePlotMarket(queries:ReturnType<typeof plotMarketQueries>, marketView:(b:string,p:string)=>Promise<unknown>):(userId:string, identity:Buffer)=>Promise<boolean>;
```
`binding` y `markets` arman `optionHashes` igual que hoy (`twitchOutcomeHash(b,p,id)` por cada `outcomes`).

`src/cloud/plot/runtime.ts`:
- `createPlotRuntimeFromEnv`: `const queries=plotMarketQueries(documents.pool,documents.namespace)`; `new SolanaPlotAdapter(transport,{…,binding:queries.binding,markets:queries.markets})`. Se borra el `binding` inline.
- `createPlotRuntime`: se borran `allMarkets` y el `authorizeMarket` inline; `const authorizeMarket=authorizePlotMarket(plotMarketQueries(documents.pool,documents.namespace),(b,p)=>chain.marketView(b,p))`.

### 2.4 `src/cloud/provider-router.ts`
```ts
// Each provider finds the wallet's own markets; the history of markets is not read here.
res.json(await target.account(user.wallet));
```
Se borra la consulta de mercados. Errores sin cambios (401 / 400 / 503, cuerpo `{error:'Account unavailable'}`).

### 2.5 `src/markets/byte-provider.ts`
Constantes nuevas junto a las existentes:
```ts
/** Submitted bets an account read reconciles, newest first; the worker confirms the rest. */
const RECONCILE_PER_READ=3;
/** Time an account read waits for those reconciliations; below the 5 s poll and BYTE_VIEWS_MS. */
const RECONCILE_READ_MS=1_500;
```
**`bets(wallet)`**: misma consulta. Reconcilia solo `rows.filter(submitted && signature)` ordenadas por `created_at` desc, las primeras `RECONCILE_PER_READ`, con `Promise.race([Promise.all(…), deadline(RECONCILE_READ_MS)])` y `clearTimeout` al terminar. Los resultados se guardan en un `Map<id,status>` que se aplica solo con lo que llegó antes del plazo; un `reconcile` tardío sigue en segundo plano (escribe `confirmed` en la base) sin tocar esta respuesta. `.catch(()=>row)` igual que hoy.

**`account(wallet, only?)`**:
- La consulta de mercados se acota por la ventana de las apuestas (mismo filtro exacto `open` en memoria después):
  ```sql
  SELECT broadcaster,prediction,provider_market_id,created_at,closes_at FROM plot_private.plot_twitch_markets
  WHERE namespace=$1 AND provider_id=$2 AND provider_market_id IS NOT NULL
    AND closes_at >= $3 AND (created_at IS NULL OR created_at <= $4)
  -- $3 = new Date(min(at) - CLOCK_SKEW_MS), $4 = new Date(max(at) + CLOCK_SKEW_MS)
  ```
- `targets`: con `only`, igual que hoy (`only` ∩ candidatos, en el orden de `only`); sin `only`, todos los candidatos en el orden de la consulta.
- El resto (lecturas por mercado, `readStatus`) no cambia.

**`reconcileSubmitted(canRun)`** (nuevo, en el objeto que devuelve `createByteUsdcProvider`):
```ts
async reconcileSubmitted(canRun){
 const {rows}=await sponsorPool.query<{id:string;user_id:string}>(
  "SELECT id,user_id FROM plot_managed_intents WHERE program_id=$1 AND operation='place_prediction' AND status='submitted' AND signature IS NOT NULL ORDER BY created_at DESC LIMIT 100",[BYTE_PROGRAM]);
 for(let i=0;i<rows.length;i+=5){
  if(!await canRun())return;
  await Promise.all(rows.slice(i,i+5).map(row=>managed.reconcile(row.user_id,row.id).catch(()=>null)));
 }
}
```

### 2.6 `src/cloud/worker.ts`
Junto a `byte-incentive-worker`:
```ts
// Confirms Byte bets whose viewer never came back to reconcile them.
...(byte?.reconcileSubmitted?[loop('byte-intent-worker',canRun=>byte.reconcileSubmitted!(canRun))]:[]),
```

### 2.7 `src/plot/client-controller.ts` (`refresh`, `:236-240`)
```ts
const hasMarkets=()=>this.marketsCache.some(m=>m.providerId===id);
// The previous feed already had this lane's markets: read it alongside the new feed instead of after it.
if(!due&&!hasMarkets()&&!await markets.then(hasMarkets))return [];
```
Nada más cambia en el cliente.

Desvío aceptado (T-7): el refresh justo después de que el feed pierde sus mercados Byte todavía lee la lane una vez más (el feed anterior los tenía); se acepta esa lectura extra en esa transición a cambio de no esperar al feed en cada poll. Por eso el caso `the Byte lane is read on every refresh while the feed has Byte markets` de `tests/plot-client-extras.test.ts` espera 4 lecturas al final en vez de 3 (excepción a "casos existentes sin cambios" de §6.2).

## 3. Migraciones
Las dos solo agregan; corren dentro de la transacción del runner (`database.ts:39-53`, `lock_timeout` 20 s, `statement_timeout` 60 s); sin `CONCURRENTLY`; idempotentes (`IF NOT EXISTS` / `CREATE OR REPLACE`, verificado re-aplicando la función con la columna generada ya creada). Si otro PR toma el mismo prefijo antes del merge, se renumeran al siguiente libre (la identidad es el nombre del archivo).

### 3.1 `migrations/026-plot-managed-intents-wallet.sql`
```sql
-- Wallet lookups of managed intents (account reads, recovery, bet building) and the worker's pending scan use an index (#132).
-- Additive: the previous code neither reads nor writes anything new. Also applied to the sponsor database by initializeManagedIntents.
CREATE INDEX IF NOT EXISTS plot_managed_intents_wallet ON plot_managed_intents (wallet);
CREATE INDEX IF NOT EXISTS plot_managed_intents_submitted ON plot_managed_intents (created_at) WHERE status = 'submitted';
```
- `migrate()` la aplica a la base de la app (donde 007 creó la tabla). `initializeManagedIntents` (`managed-intents.ts:27-39`) agrega `readFileSync('migrations/026-plot-managed-intents-wallet.sql')` después de 023, dentro de su transacción con advisory lock: así llega a la base del sponsor, donde vive la tabla en producción.
- Tabla de miles de filas: el `CREATE INDEX` bloquea escrituras milisegundos. Al rearrancar, con el índice ya creado, no hace nada.

### 3.2 `plot_sponsor_intents` (no está en `migrations/`)
`PlotSponsor.initialize()` (`src/plot/sponsor.ts:40-48`) agrega, después del `ALTER`:
```ts
// Wallet lookups (recoverIntentOwner) use an index. Under the sponsor lock so the server and the worker starting together do not race.
await this.locked(c=>c.query('CREATE INDEX IF NOT EXISTS plot_sponsor_intents_wallet ON plot_sponsor_intents (wallet)'));
```

### 3.3 `migrations/027-plot-market-identity.sql`
```sql
-- The on-chain identity of each market (twitchMarketHash in src/cloud/plot/identity.ts), stored so account reads and bet
-- preparation find a market by index instead of hashing the whole table (#132).
-- Compatible with the previous code: a generated column is filled on INSERT/UPDATE without being named, and the previous
-- code never selects it. A rollback leaves it, the functions and the index unused.
-- convert_to is STABLE; with a fixed UTF8 target it is immutable, so it is wrapped in IMMUTABLE SQL functions.
CREATE OR REPLACE FUNCTION plot_private.plot_identity_part(value text) RETURNS bytea LANGUAGE sql IMMUTABLE STRICT PARALLEL SAFE AS $$
  SELECT set_byte(set_byte(set_byte(set_byte('\x00000000'::bytea,0,octet_length(convert_to(value,'UTF8'))&255),1,(octet_length(convert_to(value,'UTF8'))>>8)&255),2,(octet_length(convert_to(value,'UTF8'))>>16)&255),3,(octet_length(convert_to(value,'UTF8'))>>24)&255)||convert_to(value,'UTF8')
$$;
CREATE OR REPLACE FUNCTION plot_private.twitch_market_hash(broadcaster text, prediction text) RETURNS text LANGUAGE sql IMMUTABLE STRICT PARALLEL SAFE AS $$
  SELECT encode(sha256(convert_to('plot:market:v1','UTF8')||plot_private.plot_identity_part('twitch')||plot_private.plot_identity_part(broadcaster)||plot_private.plot_identity_part(prediction)),'hex')
$$;
REVOKE ALL ON FUNCTION plot_private.plot_identity_part(text) FROM PUBLIC;
REVOKE ALL ON FUNCTION plot_private.twitch_market_hash(text,text) FROM PUBLIC;
ALTER TABLE plot_private.plot_twitch_markets ADD COLUMN IF NOT EXISTS market_identity text
  GENERATED ALWAYS AS (plot_private.twitch_market_hash(broadcaster, prediction)) STORED;
CREATE INDEX IF NOT EXISTS plot_twitch_markets_identity ON plot_private.plot_twitch_markets (namespace, market_identity);
```
- El `ADD COLUMN … STORED` reescribe la tabla (cientos de filas: milisegundos bajo `ACCESS EXCLUSIVE`).
- Compatibilidad comprobada por test (§6, `tests/market-identity-migration.test.ts`): `INSERT` de `twitch.ts:25` con su lista de columnas, `ON CONFLICT … DO UPDATE`, la consulta vieja del router, la de `binding` y la de `allMarkets`.

**Pasos manuales de despliegue: ninguno.**

## 4. Seguridad
- `market_identity` es un hash de identificadores públicos (Twitch broadcaster y prediction): no expone nada nuevo.
- Las funciones quedan sin `EXECUTE` para `PUBLIC` (patrón de `006`). El rol que migra es el dueño de `plot_private` (ninguna migración tiene `GRANT`; 006 le quita todo a `PUBLIC`), y el mismo rol inserta mercados; el test de migración inserta con ese rol después de migrar.
- `getProgramAccounts` filtra por `dataSize`, discriminador y owner; cada cuenta devuelta se valida (programa dueño, discriminador, `initialized`, owner y PDA esperada) antes de usarla: un RPC que devuelva cuentas ajenas hace fallar el pedido (503), no mezcla posiciones.
- La identidad leída del `Market` se re-verifica contra `twitchMarketHash` de la fila y contra la PDA del mercado. `byIdentity` re-verifica el hash en JS.
- El descubrimiento sin transporte configurado falla cerrado; no hay vuelta al historial completo.
- El job usa `canRun()` (lease) y no cambia estados que no cambia hoy el pedido de cuenta.

## 5. Archivos a tocar
| Archivo | Cambio | Tarea |
|---|---|---|
| `tests/fixtures/plot-chain.ts` (nuevo) | cadena PLOT en memoria con contadores y siembra de mercados | T-1 (T-4 la ajusta) |
| `scripts/measure-account-read.ts` (nuevo) | medición antes/después | T-1, T-4 |
| `tests/measure-account-read.test.ts` (nuevo) | humo del script | T-1 |
| `migrations/027-plot-market-identity.sql` (nuevo) | columna generada, funciones, índice | T-2 |
| `src/cloud/plot/market-queries.ts` (nuevo) | `plotMarketQueries`, `authorizePlotMarket` | T-2 |
| `src/cloud/plot/runtime.ts` | usa `market-queries.ts` | T-2, T-4 |
| `tests/market-identity-migration.test.ts` (nuevo) | migración + autorización por índice | T-2 |
| `migrations/026-plot-managed-intents-wallet.sql` (nuevo) | índices de intents | T-3 |
| `src/cloud/plot/managed-intents.ts` | aplica 026 en la base del sponsor | T-3 |
| `src/plot/sponsor.ts` | índice de `plot_sponsor_intents` | T-3 |
| `tests/intent-wallet-index.test.ts` (nuevo), `tests/plot-managed-actions.test.ts` | índices usados; sentencia nueva esperada | T-3 |
| `src/cloud/plot/solana.ts` | `positions` en el transporte, descubrimiento, helpers | T-4 |
| `tests/account-read-bounded.test.ts` (nuevo) | 200 mercados / 2 posiciones, equivalencia, vacíos, errores | T-4, T-5 |
| `src/markets/provider.ts`, `src/markets/solana-provider.ts`, `src/cloud/provider-router.ts` | `only?`, router sin consulta | T-5 |
| `src/markets/byte-provider.ts` | `only?`, ventana SQL (T-5); reconcile acotado y `reconcileSubmitted` (T-6) | T-5, T-6 |
| `tests/byte-mixed.test.ts` | el spy lista los mercados que creó, no los que le pasa el router | T-5 |
| `tests/byte-provider-account.test.ts` | solo casos nuevos; los de hoy no se tocan | T-5, T-6 |
| `src/cloud/worker.ts` | loop `byte-intent-worker` | T-6 |
| `src/plot/client-controller.ts`, `tests/plot-client-extras.test.ts` | lane con el feed anterior; caso nuevo | T-7 |
| `tests/account-read.e2e.ts` (nuevo) | demo "My bets" 360/320 | T-8 |
| `.humanlayer/tasks/issue-132-account-read-scales-with-history/medicion-{antes,despues}.md` | salida del script | T-1, T-9 |

No se tocan `tests/plot-solana.test.ts`, los casos existentes de `tests/byte-provider-account.test.ts`, `.github/workflows/` ni el feed.

## 6. Tests

### 6.1 Patrones
- Contar SQL: `countQueries(db)` de `tests/session-query.test.ts:11-17` (copiarlo al archivo nuevo).
- Servidor con sesión: `cloudApp(db,{AUTH_ORIGIN,DATABASE_URL},providers)` + `withServer` (`tests/fixtures/http.ts`) + `accounts.walletLogin(wallet)`.
- Cadena en memoria (T-1, `tests/fixtures/plot-chain.ts`): `plotChain()` devuelve `{program, mint, payment, resolver, addMarket({broadcaster,prediction,outcomes,state,winner,totals,net}), addPosition({broadcaster,prediction,owner,option,stake,claimed}), setBalance(owner,amount), transport, calls, reset()}`. `transport` implementa `account` (cuenta `getAccountInfo`), `accounts` (lotes de 100 en serie, cuenta `getMultipleAccounts` y guarda `batches:string[][]`), `positions` (filtra `Position` por owner en offset 41, cuenta `getProgramAccounts`) y espera `rpcMs` por llamada. Los buffers siguen los layouts de `tests/plot-solana.test.ts:24-31`. `seedPlotMarkets(db,{count,phases})` inserta filas con `provider_id='solana-devnet'` y devuelve las referencias.
- Byte: `harness()` y `byteFixture` de `tests/byte-provider-account.test.ts`; `wrapFetch` para contar lecturas `GET /api/partner/markets/<pm>`, `wrapConnection` para contar o demorar `getTransaction`.
- Plan de Postgres: `SET LOCAL enable_seqscan=off` en una transacción y `EXPLAIN` debe contener `Index Scan` o `Bitmap Index Scan` con el nombre del índice.

### 6.2 CA → test
| CA | Tipo | Archivo | Caso |
|---|---|---|---|
| CA-1 | unit | `tests/account-read-bounded.test.ts` | `PLOT account lists claimed, lost, canceled and open positions exactly as the full-history read` |
| CA-1 | unit | `tests/account-read-bounded.test.ts` | `a position whose market is not in this namespace is ignored` |
| CA-1 | E2E | `tests/account-read.e2e.ts` | `My bets shows won and lost positions read from the chain by the server, at 360 and 320 px` |
| CA-2 | unit (HTTP) | `tests/account-read-bounded.test.ts` | `GET /account with 200 markets and 2 positions makes 1 getProgramAccounts, 1 batch of 3 keys and the same SQL as with 20` |
| CA-3 | unit | `tests/byte-provider-account.test.ts` | `Byte account without a market list reads only the markets open when its bets were placed (200 markets, 2 bets)` |
| CA-4 | unit | `tests/account-read-bounded.test.ts` | `PLOT account of a wallet without positions reads only its balance` |
| CA-5 | unit (HTTP) | `tests/account-read-bounded.test.ts` | `GET /account fails closed: discovery unavailable, RPC error or foreign position answer 503, and 401/403 stay` |
| CA-6 | unit | `tests/market-identity-migration.test.ts` | `authorizePlotMarket finds one market of 200 by index and rejects an unknown identity` |
| CA-7 | unit | `tests/intent-wallet-index.test.ts` | `wallet and pending lookups of managed and sponsor intents use an index` |
| CA-7 | unit | `tests/plot-managed-actions.test.ts` | `managed intent schema is installed transactionally in the sponsor pool` (modificado: espera la sentencia de 026 antes de `COMMIT`) |
| CA-8 | unit | `tests/market-identity-migration.test.ts` | `market_identity matches twitchMarketHash, survives re-applying 027 and is filled by the previous INSERT and upsert` |
| CA-8 | unit | `tests/market-identity-migration.test.ts` | `the previous router, binding and authorizeMarket queries run on the new schema` |
| CA-8 | unit | `tests/intent-wallet-index.test.ts` | `026 re-applies cleanly and the previous intent queries still run` |
| CA-9 | unit | `tests/byte-provider-account.test.ts` | `Byte account reconciles at most the 3 newest submitted bets and waits at most 1.5 s` |
| CA-9 | unit | `tests/byte-provider-account.test.ts` | caso existente de `:184` (un `submitted` pasa a `confirmed`), sin cambios |
| CA-10 | unit | `tests/byte-provider-account.test.ts` | `reconcileSubmitted confirms bets nobody reconciled, keeps unfinalized ones and stops when the lease is lost` |
| CA-11 | unit | `tests/plot-client-extras.test.ts` | `the Byte lane is read alongside the feed when the previous feed had Byte markets` (+ casos existentes de `:111`–`:170` sin cambios) |
| CA-12 | unit | `tests/plot-solana.test.ts`, `tests/byte-provider-account.test.ts` | todos los casos existentes, sin editar |
| CA-12 | unit | `tests/account-read-bounded.test.ts` | el caso de CA-1 compara campo por campo contra `adapter.account(wallet, todas)` |
| CA-12 | unit | `tests/byte-provider-account.test.ts` | el caso de CA-3 compara `account(wallet)` contra `account(wallet, todas)` |
| CA-13 | unit | `tests/measure-account-read.test.ts` | `the account read measurement reports latency, SQL and RPC per request` |
| CA-13 | artefacto | `medicion-antes.md`, `medicion-despues.md` | salida del script (T-1 y T-9), pegada en la PR |
| CA-14 | E2E | `tests/account-read.e2e.ts` | el mismo caso de CA-1 |

Regresión que debe seguir verde: `tests/session-query.test.ts` (`/account` ≤ 2 queries), `tests/byte-mixed.test.ts` (con el spy ajustado), `tests/market-feed.e2e.ts`, `tests/plot-sponsor.test.ts`, `tests/analytics.test.ts`.

### 6.3 Detalle de los casos clave
- **CA-2**: un `fixtureProvider({config:{id:'solana-devnet',…},account:(w,o)=>adapter.account(w,o)})` con el adapter real sobre `plotChain()` y `plotMarketQueries` reales. 200 filas (mezcla de fases), `Market` en la cadena para todas, 300 posiciones de otras wallets, 2 del viewer. Tras un pedido de calentamiento (config cacheada): `calls.getProgramAccounts===1`, `batches` = `[[ATA, m1, m2]]`, ningún `getAccountInfo` de `Position`, y `countQueries` del pedido igual con 20 y con 200 filas (sesión + 1 de mercados).
- **CA-5**: (a) adapter sin `markets` → 503; (b) `positions` que rechaza → 503; (c) una posición con owner ajeno o PDA distinta en la respuesta de `positions` → 503; (d) sin token → 401; (e) sesión de cuenta sin wallet → 403.
- **CA-9**: 5 intents `submitted` con transacción finalizada en el fixture → tras `account()`, exactamente las 3 más nuevas `confirmed` en la base y `readStatus:'confirming'`. Con `wrapConnection` que demora `getTransaction` 5 s → `account()` resuelve en < 2 000 ms con `confirming`.
- **CA-10**: 7 intents `submitted` (5 finalizados, 2 no) → `reconcileSubmitted(async()=>true)` deja 5 `confirmed` y 2 `submitted`; con `canRun` que devuelve `false` después de la primera llamada, solo se procesa el primer lote de 5.
- **CA-11**: `fetch` falso cuyo feed queda pendiente (promesa diferida) en el segundo `refresh`; el primer `refresh` devuelve un feed con un mercado Byte y la lane sin posiciones. Se afirma que la petición `/account?providerId=byte-usdc-devnet` del segundo `refresh` sale antes de resolver el feed.
- **CA-14**: patrón de `tests/market-feed.e2e.ts:19-118` (servidor en el proceso del test con `withDatabase` y `cloudApp`). Provider `fixtureProvider` con `account`, `marketView` y `marketViews` del adapter real sobre `plotChain()`; `marketViewRefresher(database,providers)()` antes de abrir la página. Mercado ganado: totales `[600,400]`, `net=960`, ganador `yes`, viewer 100 en `yes`, `claimed=1` → cobro 160, "Net +60 PLOT". Mercado perdido: mismos totales, viewer 100 en `no`, `claimed=1` → "Your net loss", "Net −100 PLOT" (signo `−` U+2212). Sesión real: `accounts.walletLogin(viewer)` y `localStorage.pointsToken` por `addInitScript`; solo se stubea `/api/managed-wallet/config` (503). No se stubea `/api/plot/v1/account`. Capturas en `test-results/issue/account-read-{360,320}.png`.

## 7. Medición (script)
`scripts/measure-account-read.ts`, exporta `measure(options):Promise<string>` (tabla markdown) y corre como CLI:
```
bash scripts/with-postgres.sh npx tsx scripts/measure-account-read.ts --markets 100,200 --positions 2 --rpc-ms 0,100 --runs 30 --out <archivo>
```
- `Database(PLOT_TEST_DATABASE_URL, 'measure-<uuid>')` + `migrate()`; borra sus filas por namespace al terminar.
- Siembra N mercados (`seedPlotMarkets`) y `plotChain()` con `rpcMs`; posiciones del viewer en 2 mercados (una resuelta cobrada, una abierta) y 300 de otras wallets.
- `fixtureProvider({config:{id:'solana-devnet',…},account:(w,o)=>adapter.account(w,o)})` en `cloudApp(...).listen(0)`, sesión con `accounts.walletLogin`, 3 pedidos de calentamiento y `runs` secuenciales a `GET /api/plot/v1/account`.
- Mide por (N, rpc-ms): p50/p95/max en ms, consultas SQL y ms SQL por pedido (envolviendo `pool.query`), llamadas por método (`getMultipleAccounts`, `getProgramAccounts`, `getAccountInfo`), claves leídas por pedido. Encabezado con `git rev-parse --short HEAD`.
- T-1 lo escribe con `binding` copiado de `runtime.ts:82` (el código de hoy, sin `markets`); T-4 lo pasa a `plotMarketQueries` (`binding` + `markets`).
- En plot.cash (opcional, el dueño): `for i in $(seq 20); do curl -s -o /dev/null -w '%{time_total}\n' -H "Authorization: Bearer $TOKEN" https://plot.cash/api/plot/v1/account; done`, antes y después del deploy.

## 8. Costos esperados (N mercados, K posiciones)
| | Hoy | Después |
|---|---|---|
| SQL de mercados por `/account` PLOT | 1 + N | 1 (0 si K = 0) |
| Cuentas leídas | 1 + 2N, lotes de 100 en serie | K por `getProgramAccounts` + 1 + K en un lote |
| Llamadas RPC con N=200, K=2 | 5 `getMultipleAccounts` | 1 `getProgramAccounts` + 1 `getMultipleAccounts` |
| Byte, reconcile en el pedido | todas las `submitted`, sin tope | ≤ 3, ≤ 1,5 s |
| `authorizeMarket` | N filas + N sha256 | 1 fila por índice |
