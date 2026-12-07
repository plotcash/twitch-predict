---
task: issue-129-feed-mercados-lento
type: spec-tecnica
fuentes: 03-design-discussion-feed-mercados.md (forma A, Q1 = 2 h, Q2 = sin límite), 04-spec-funcional.md
---

# Spec técnica: el feed de mercados sin RPC ni Byte en el request

## 1. Forma de los datos y por qué
Se consideraron dos formas (detalle en el design, "Dos formas consideradas"):
- **A. Foto persistida.** Una tabla `plot_market_views` que escribe solo el refresher con lease del worker. El API y el chat la leen con una query. **Es la elegida.**
- **B. Caché en memoria por proceso**, con stale-while-revalidate.

Se elige A porque deja un solo dueño del estado de red (el refresher), y porque el API y el worker de chat no saben nada de la red, de timeouts ni de providers. Además, lo final no se relee ni entre reinicios ni entre deploys. B deja una copia por proceso, y cada reinicio relee los terminales.

Dueños de cada estado:
| Estado | Único escritor | Lectores |
|---|---|---|
| `plot_private.plot_market_views` (foto) | `marketViewRefresher` (`src/markets/views.ts`), dentro del loop `market-view-worker` | `readMarkets` |
| `plot_private.plot_twitch_markets` | lifecycle (sin cambios) | refresher (solo lectura de `provider_id`, `chain_settled_at`, `closes_at`) y `readMarkets` |
| Caché HTTP de mercados | `providerRouter` | — |
| `extraMarkets` (mercados de "My bets" fuera del feed) | `PlotClientController` | `snapshot()` |

## 2. Migración: `migrations/025-plot-market-views.sql`
```sql
-- #129: last chain view of each market, written only by the market-view worker.
-- A new table: older code never reads it, so a rollback leaves it inert.
CREATE TABLE IF NOT EXISTS plot_private.plot_market_views (
  namespace text NOT NULL,
  broadcaster text NOT NULL,
  prediction text NOT NULL,
  view jsonb,                            -- MarketView; NULL = the chain answered without a valid view (absent/invalid)
  final boolean NOT NULL DEFAULT false,  -- resolved/canceled on chain, or absent and settled: never read again
  observed_at timestamptz NOT NULL DEFAULT now(), -- last write; schedules re-reads, never read by the feed (Q2)
  PRIMARY KEY (namespace, broadcaster, prediction)
);
REVOKE ALL ON plot_private.plot_market_views FROM PUBLIC;
```
- No tiene FK a `plot_twitch_markets`, para no bloquear las filas del lifecycle. No toca ninguna tabla existente.
- El código anterior no la conoce. El rollback no la deshace, y al volver a desplegar el primer ciclo pisa las fotos no finales.
- `scripts/e2e-server.ts` borra por namespace todas las tablas con columna `namespace`, así que la limpieza ya la cubre.

## 3. Interfaces

### 3.1 Providers (`src/markets/provider.ts`, aditivo)
```ts
/** The result of reading one market from its source. Only 'unavailable' keeps the previous view. */
export type MarketViewRead =
  | {status:'view'; view:MarketView}   // answered and valid
  | {status:'absent'}                  // answered: the market does not exist (not created)
  | {status:'invalid'}                 // answered something that does not validate
  | {status:'unavailable'};            // did not answer: timeout, transport, 5xx, ambiguous
export interface MarketProvider {
  // …igual que hoy…
  /** One batched read, same order as `markets`. Never rejects because of one market. A provider that reads market by
    * market answers within `timeoutMs`: what it could not read by then is 'unavailable'. */
  marketViews(markets:MarketReference[], o?:{timeoutMs?:number}):Promise<MarketViewRead[]>;
}
```
PLOT lee en un lote y no usa `timeoutMs`; Byte sí (§3.3).
El `marketView(broadcaster,prediction)` individual se mantiene igual: lo usa `runtime.ts:34`.

### 3.2 PLOT (`src/cloud/plot/solana.ts`, `src/markets/solana-provider.ts`)
- Se extrae `private viewOf(m:ReturnType<SolanaPlotAdapter['parseMarket']>):MarketView` con el cuerpo actual de `marketView` después de `this.market(...)`. `marketView` pasa a ser `viewOf(await this.market(b,p,true))`, sin cambio de comportamiento.
- `async marketViews(refs)`:
  1. Con `refs` vacío devuelve `[]` sin hacer red.
  2. Llama a `assertConfigForRead()`. Si lanza `Plot config mismatch` o `Invalid Config account`, todos los mercados son `invalid`. Cualquier otro error los deja a todos `unavailable`.
  3. Pide el binding de cada mercado con `this.config.binding(...)` en paralelo. Un binding que rechaza deja ese mercado `unavailable`, porque es un error transitorio de base y no se pisa la foto. Si `binding.identity !== twitchMarketHash(b,p)`, el mercado es `invalid`.
  4. Lee las cuentas con `this.many(refs.map(r=>a.market(twitchMarketHash(r.broadcaster,r.prediction))))`: una sola llamada a `transport.accounts`, que ya parte en tandas de 100. Si `many` lanza, todos los mercados son `unavailable`.
  5. Por cada mercado, en este orden:
     - el caso de binding (`unavailable` o `invalid`) del paso 3;
     - cuenta `null`: `absent`;
     - si `viewOf(parseMarket(binding,account))` funciona: `view`;
     - si lanza (owner, layout, mapping, fees): `invalid`.
- `solana-provider.ts:122` agrega `marketViews:refs=>chain.marketViews(refs)`.

### 3.3 Byte (`src/markets/byte/lifecycle.ts`, `src/markets/byte-provider.ts`)
- `lifecycle.ts` exporta una función pura, `export function bytePhase(market:ByteMarket, nowMs:number):'open'|'locked'|'resolved'|'canceled'`:
  - `resolved`, si `market.status==='resolved'`;
  - `canceled`, si es `invalid`;
  - `open`, si `nowMs<market.closeMs`;
  - `locked`, en cualquier otro caso.

  `lifecycle.read` la usa con su `now()`, sin cambio de comportamiento.
- `marketView` de Byte:
  - Hace un solo `lifecycle.binding(...)`, que es una lectura de fila y un `partner.market`.
  - Sin binding, lanza `ProviderError('Market not created',409)`.
  - Si `pools.length !== outcomes.length`, lanza `new ByteError('mismatch',null,'Option mapping mismatch')`.
  - Después pide `partner.config()` y calcula `chainStatus` con `bytePhase(market, now())`, con el mismo `d.now ?? Date.now` que recibe `byteLifecycle`.
  - Ya no llama a `lifecycle.read`.
- `marketViews(refs,{timeoutMs})` llama a `marketView` por mercado, con a lo sumo 10 lecturas en vuelo (una cola: cuando termina una, empieza la siguiente), para no disparar ráfagas contra Byte en el backfill. Un mercado lento ocupa un solo lugar y no frena a los demás.
- Límite de tiempo: devuelve a los `timeoutMs` (3000 ms si no viene) con lo que haya leído. Cada mercado que no terminó o no empezó para entonces es `unavailable` y se relee en el ciclo siguiente; no empieza lecturas nuevas después del límite. Así un mercado colgado (el GET a Byte puede tardar hasta 20 s) o un backlog grande nunca dejan sin escribir a los sanos.
- Lecturas pendientes entre llamadas: el provider guarda un `Map<ref,Promise<MarketViewRead>>` con las lecturas que siguen en vuelo (también las que quedaron de una llamada anterior que ya devolvió). El límite de 10 es global: una lectura pendiente ocupa su lugar hasta que termina, y un mercado con lectura pendiente es `unavailable` en la llamada nueva, sin pedirse otra vez. Así los ciclos seguidos con Byte colgado nunca superan 10 lecturas en vuelo (CA-10).
- Orden dentro de una llamada: los mercados que Byte dejó sin responder en su última lectura (`unavailable`) o que respondieron después del límite de tiempo de su llamada van después de los demás, así diez mercados lentos no le quitan los lugares a los sanos ciclo tras ciclo (review 3). Límite conocido: si después de leer los sanos queda tiempo, los lentos se vuelven a lanzar y pueden ocupar los 10 lugares hasta 20 s; los sanos se refrescan entonces cada ~20 s mientras Byte siga lento con ≥ 10 mercados.
- El error de cada mercado se clasifica así:
  - `ProviderError` con status 409: `absent`;
  - `ByteError` `ambiguous`: `unavailable`;
  - `ByteError` `rejected` (salvo 408 y 429, que son `unavailable`: Byte no respondió) o `mismatch` (incluye la config pausada): `invalid`;
  - cualquier otro error: `unavailable`.

### 3.4 Fixture (`tests/fixtures/provider.ts`)
Si el override no trae `marketViews`, la fixture lo deriva del `marketView` final (override o default):
```ts
marketViews:refs=>Promise.all(refs.map(r=>p.marketView(r.broadcaster,r.prediction).then(view=>({status:'view' as const,view}),()=>({status:'unavailable' as const}))))
```
El default de `marketView` lanza, así que el resultado es `unavailable` y el mercado queda sin red, como hoy.

### 3.5 Refresher (`src/markets/views.ts`, nuevo)
```ts
export function marketViewRefresher(database:Database, providers:MarketProviders, o?:{timeoutMs?:number /* 5000 */; inFlightMs?:number /* 60000 */}):(canRun?:()=>Promise<boolean>)=>Promise<void>;
```
- La instancia guarda `inFlight:Map<providerId,Promise<MarketViewRead[]>>` y `down:Set<providerId>` entre ciclos. El worker crea una sola instancia, y un test puede crear varias.
- **Candidatos** (una query por ciclo):
  ```sql
  SELECT market.broadcaster, market.prediction, market.provider_id, market.chain_settled_at IS NOT NULL AS settled
  FROM plot_private.plot_twitch_markets market
  LEFT JOIN plot_private.plot_market_views views
    ON views.namespace=market.namespace AND views.broadcaster=market.broadcaster AND views.prediction=market.prediction
  WHERE market.namespace=$1 AND views.final IS NOT TRUE
    AND (market.chain_settled_at IS NULL OR views.observed_at IS NULL OR views.observed_at < now() - interval '60 seconds')
  ORDER BY views.observed_at ASC NULLS FIRST
  ```
  El orden pone primero los mercados sin foto y después la foto más vieja: si el provider solo alcanza a leer parte del lote, no quedan siempre los mismos sin leer (un mercado nuevo sin foto no es apostable). Un mercado liquidado y no final (Byte rechazado, PLOT ausente sin liquidar) se relee como mucho cada 60 s. Así el costo no crece con el historial. La lectura del feed no mira `observed_at`.
- **Por provider**, agrupando por `provider_id`, con los providers en paralelo:
  1. Si `providers.get(id)` lanza (provider retirado), se saltea ese provider.
  2. Si `inFlight.has(id)`, se saltea, para no apilar lecturas colgadas.
  3. Se llama a `p=provider.marketViews(refs,{timeoutMs:floor(0.6·timeoutMs)})` (3000 ms con el default), para que el provider vuelva antes del timeout del refresher con lo que pudo leer. Si rechaza entero, todos sus mercados quedan `unavailable`. Se guarda en `inFlight` y se borra en `finally`, y su rechazo nunca queda sin manejar.
     - Tope de lectura en vuelo: si `p` no termina en `inFlightMs` (una lectura PLOT de web3.js no tiene timeout), la entrada se libera igual y el ciclo siguiente lanza una lectura nueva. Cuando la vieja termina, solo borra la entrada si sigue siendo la suya, y su respuesta no se escribe. No se toca la `Connection`.
  4. Se hace `Promise.race` contra `timeoutMs`. Si vence el tiempo, no se escribe nada y el provider pasa a `down`.
  5. Antes de escribir, si `canRun` existe y devuelve `false`, el ciclo termina sin escribir.
  6. Se escribe con un solo upsert por provider (con `unnest` de arrays), y solo para los resultados que no son `unavailable`:

     | Resultado | `view` | `final` |
     |---|---|---|
     | `view` | el `MarketView` | `chainStatus ∈ {resolved, canceled}` |
     | `absent` | `NULL` | `settled` |
     | `invalid` | `NULL` | `false` |
     | `unavailable` | no se escribe | no se escribe |

     ```sql
     INSERT INTO plot_private.plot_market_views(namespace,broadcaster,prediction,view,final,observed_at)
     SELECT $1, b, p, v::jsonb, f, now() FROM unnest($2::text[],$3::text[],$4::text[],$5::boolean[]) AS t(b,p,v,f)
     ON CONFLICT (namespace,broadcaster,prediction) DO UPDATE
       SET view=EXCLUDED.view, final=EXCLUDED.final, observed_at=EXCLUDED.observed_at
       WHERE plot_market_views.final IS NOT TRUE
     ```
  7. Log: `console.error('market-view-worker: <id> unavailable')` una vez al entrar en `down` (timeout o todos `unavailable`), y `console.info('market-view-worker: <id> recovered')` al salir. No se loguea en cada ciclo.
- No hay más reglas: el refresher nunca escribe un estado que el provider no haya devuelto.

### 3.6 Lectura (`src/markets/read.ts`)
```ts
export type MarketScope = {kind:'feed'} | {kind:'broadcaster'; id:string} | {kind:'ids'; ids:{broadcaster:string; prediction:string}[]};
export function readMarkets(database:Database, providers:MarketProviders, scope:MarketScope={kind:'feed'}):Promise<PlotReadMarket[]>;
/** The worker's chat list: open on chain and not yet closed. Same rule as before #129. */
export function chatMarkets(database:Database, providers:MarketProviders, channel:string, now=Date.now()):Promise<{id:string; title:string}[]>;
```
- La query es la de hoy más:
  - `LEFT JOIN plot_private.plot_market_views views ON views.namespace=market.namespace AND views.broadcaster=market.broadcaster AND views.prediction=market.prediction` (con `ON` explícito, porque ya hay un join `USING`);
  - `views.view AS chain_view` en el `SELECT`.
- El tope de 100 prioriza los vivos: una subquery ordena por `market.chain_settled_at IS NULL DESC` y después por el `ORDER BY` de hoy, con `LIMIT 100`; la query de afuera ordena esas filas con el `ORDER BY` de hoy (`created_at DESC NULLS LAST, closes_at DESC, broadcaster, prediction`). Así un mercado sin liquidar no queda afuera por más de 100 liquidados más nuevos, y el orden visible es el de siempre (el más nuevo primero).
- El filtro depende del scope, y todos usan ese orden y ese tope:
  - `feed`: `AND (market.chain_settled_at IS NULL OR market.closes_at > now() - interval '2 hours')`.
  - `broadcaster`: `AND market.broadcaster=$2 AND market.prediction LIKE 'plot-%'`, igual que hoy.
  - `ids`: `AND (market.broadcaster, market.prediction) IN (SELECT * FROM unnest($2::text[], $3::text[]))`.
- El mapeo fila→item no cambia, salvo de dónde sale `chain`:
  - `provider` se busca con `providers.get(row.provider_id)` dentro de un try. Si el provider está retirado, queda `null`.
  - Se usa `chain = row.chain_view` solo si `provider` existe y si las opciones de la foto coinciden con `row.outcomes`, con la misma validación de hoy (mismo largo, sin duplicados, mismos ids). En cualquier otro caso, `chain = null`.
  - No se mira `observed_at` (Q2).
- Ninguna llamada a `marketView` ni a `marketViews`: la función es síncrona respecto de la red.
- `chatMarkets` = `readMarkets(…,{kind:'broadcaster',id:channel})`, filtrado por `chainStatus==='open' && Date.parse(closesAt)>now`, y mapeado a `{id,title:title??'Prediction'}`.

### 3.7 HTTP (`src/cloud/provider-router.ts`)
Contrato de `GET /api/plot/v1/markets` (la forma de la respuesta no cambia):
| Query | Scope | Error |
|---|---|---|
| (nada) | `feed` | — |
| `plotBroadcaster=<\d{1,40}>` | `broadcaster` | otro valor: 400 |
| `ids=<id>,<id>…` | `ids` | vacío, más de 100, id inválido, repetido como array (`?ids=a&ids=b`) o combinado con `plotBroadcaster`: 400 |

- Cada id cumple `^[^:,\s]{1,128}:[^,\s]{1,128}$` y se parte en el primer `:`. Los repetidos se deduplican.
- La validación se hace con zod. 400 → `{error:'Markets unavailable'}`. Un error de base → 503 con el mismo cuerpo, como hoy.
- Caché: la clave es `feed`, `b:<id>` o `ids:<ids únicos ordenados, unidos por ,>`. El TTL pasa de 3000 a **1000 ms**. Se mantienen el dedupe de la `Promise`, el borrado ante error y el tope de 100 claves.
- No se tocan `/account` ni el middleware de `app.ts`.

### 3.8 Cliente (`src/plot/plot-read-client.ts`, `src/plot/client-controller.ts`)
- `PlotReadPort.markets(ids?:readonly string[])` y `PlotHttpReadClient.markets(ids?)`:
  - Sin ids, o con la lista vacía, pide `/api/plot/v1/markets` como hoy.
  - Con ids, pide `/api/plot/v1/markets?ids=${ids.map(encodeURIComponent).join(',')}`.
  - `parsePlotMarkets` no cambia.
- `PlotClientController`:
  - `private extraMarkets=new Map<string,PlotReadMarket>()`. Se vacía al cambiar de wallet: en `loginWithSession` con otra wallet y en logout.
  - En `refresh`, después de leer las cuentas (la PLOT y las de los lanes) y antes de aplicar el snapshot:
    1. Calcula `missing`: los `marketId` de todas las posiciones que no están en `marketsCache` y que no están en `extraMarkets` como finales (`chainStatus` `resolved` o `canceled`). Descarta los ids que contengan `,`.
    2. Los pide en tandas de 100 con `markets(ids)` y guarda cada mercado devuelto en `extraMarkets`. Los no finales se vuelven a pedir en el próximo refresh.
    3. Cualquier error se ignora (CA-8).
  - `snapshot().markets` = `marketsCache` más los `extraMarkets` cuyo id no está en `marketsCache`. `predictionAvailable`, `route` y `byteMarket` siguen usando solo `marketsCache`.
  - Lanes (`private laneReads:{wallet;lanes:Map<laneId,{positions:boolean}|{failedAt:number}>}|null`: por lane, si su última lectura tenía posiciones o cuándo falló). En `refresh`, con el mapa de la wallet actual (uno vacío si cambió la wallet):
    - Lane sin entrada en el mapa (primer refresh de la wallet), cuya última lectura tenía posiciones, o que falló hace 60 s o más (`LANE_RETRY_MS`): lee su cuenta en paralelo con el resto, sin esperar al feed, con el mismo `.catch(()=>null)`.
    - Lane cuya última lectura no tenía posiciones o falló hace menos de 60 s: espera el feed y lee solo si `this.marketsCache.some(m=>m.providerId===id)`; si no, no pide nada y conserva la cuenta anterior en `laneAccounts`.
    - Al aplicar el snapshot, una lectura buena guarda `{positions:positions.length>0}`; una fallida (null) guarda `{failedAt:Date.now()}`. El reintento a los 60 s (y no en cada refresh) evita sumar una lectura por poll cuando el provider no está, como en el servidor E2E sin provider Byte. Así el polling sin nada Byte no suma `GET /account?providerId=` (presupuesto `appSessionApiFirst30s` de `tests/perf-budget.ts`).
  - Sin sesión (`loadPublic`) no se piden extras.
- `streamer-app.tsx` y `plot-streamer-manager.tsx` no cambian: siguen usando `markets()` y `?plotBroadcaster=`.

### 3.9 Worker (`src/cloud/worker.ts`)
- `loop(name, work, pauseMs=5000)`: el `delay` usa `pauseMs`.
- `const refreshViews=marketViewRefresher(database,providers);` y `loop('market-view-worker',canRun=>refreshViews(canRun),1000)`, que corre siempre, sin depender de una variable de entorno.
- `twitch-chat-worker` pasa a `bot.sync(channel=>chatMarkets(database,providers,channel),canRun)`.
- El resto de los loops no cambia.
- `docs/crossmint-integration.md`, sección "Probar en local contra devnet", gana esta línea: "Para ver pozos y estado de red en el feed corré también `npx tsx src/cloud/worker.ts`: el API ya no lee la red."

## 4. Seguridad y datos
- `?ids=` devuelve solo datos públicos que hoy ya salen en el feed. No requiere sesión y no expone nada nuevo. El tope de 100 ids, el largo máximo por id y la query parametrizada evitan abuso e inyección.
- La tabla nueva está en `plot_private` con `REVOKE ALL FROM PUBLIC`. Solo la escribe el worker.
- No cambian dinero, permisos ni firmas. Un mercado sin foto o con foto inválida no es apostable (igual que hoy). Una foto vieja, si el worker cae, puede mostrar pozos desactualizados (Q2, aceptado). La red sigue rechazando apuestas en mercados bloqueados.

## 5. Archivos a tocar
| Archivo | Cambio |
|---|---|
| `migrations/025-plot-market-views.sql` | nuevo (§2) |
| `src/markets/provider.ts` | `MarketViewRead`, `marketViews` |
| `src/cloud/plot/solana.ts` | `viewOf`, `marketViews` |
| `src/markets/solana-provider.ts` | expone `marketViews` |
| `src/markets/byte/lifecycle.ts` | `bytePhase`, y `read` la usa |
| `src/markets/byte-provider.ts` | `marketView` con una sola lectura, `marketViews` |
| `src/markets/views.ts` | nuevo: `marketViewRefresher` |
| `src/markets/read.ts` | `MarketScope`, SQL puro, `chatMarkets` |
| `src/cloud/provider-router.ts` | scope, `?ids=`, TTL de 1 s |
| `src/cloud/worker.ts` | `pauseMs`, `market-view-worker`, chat |
| `src/plot/plot-read-client.ts` | `markets(ids?)` |
| `src/plot/client-controller.ts` | `extraMarkets`, lanes en el primer refresh y luego con posiciones o mercados |
| `tests/fixtures/provider.ts` | `marketViews` derivado |
| `docs/crossmint-integration.md` | nota del worker en dev |
| tests (§7) | nuevos y adaptados |

No se tocan: `src/cloud/app.ts`, `/account`, `src/cloud/plot/twitch.ts`, `src/cloud/plot/router.ts`, `src/cloud/plot/runtime.ts`, `.github/workflows/`, ni la UI (`src/ui/**`).

## 6. Medición de la meta de 300 ms (CA-1)
1. **Perfil antes del arreglo** (en el cuerpo de la PR, sección "Perfil"): copiar los números de la decisión 1 del design:
   - producción: TTFB de 2,98 s y outliers de 23 a 168 s;
   - RPC devnet: lote de 82 cuentas en 365–373 ms, contra 9,8 s y 429 con 82 lecturas individuales;
   - SQL local: 1,5 / 3,9 / 13,4 ms con 100 / 1.000 / 10.000 filas.

   Dejar escrito que Byte y la espera de pool no se pudieron medir desde afuera, y que salen del request de todas formas.
2. **CI (sustituto):** `tests/market-feed.e2e.ts` mide 20 GET al feed contra el server local, con 100 mercados sembrados y 1100 ms entre pedidos para tener la caché fría. Afirma que el p95 es menor a 300 ms. El número va a la PR.
3. **Producción, después del deploy de la merge queue:** esperar unos 10 s a que el worker haga su primer ciclo, y correr:
   ```bash
   for i in $(seq 20); do curl -s -o /dev/null -w '%{time_starttransfer}\n' https://plot.cash/api/plot/v1/markets; sleep 1.5; done \
     | sort -n | awk '{a[NR]=$1} END{printf "min %s  p50 %s  p95 %s  max %s\n",a[1],a[10],a[19],a[20]}'
   ```
   Pegar el resultado como comentario en la PR y en el issue #129, junto con el tamaño de la respuesta (`curl -s https://plot.cash/api/plot/v1/markets | wc -c`).
   - Si el p95 da ≥ 300 ms, se reporta así, sin revertir (sigue siendo mucho mejor que hoy). El issue queda abierto con ese CA sin cumplir y se propone un seguimiento.

## 7. Tests: CA → test → tarea
| CA | Test | Tipo | Tarea |
|---|---|---|---|
| CA-1 | `tests/market-feed.e2e.ts` › "feed sale de la foto…" (p95 local < 300 ms) y la medición de §6.3 | E2E y manual | T-10 |
| CA-2 | `tests/market-read.test.ts` › "readMarkets no llama a providers"; `tests/market-feed-http.test.ts` › "GET no llama a la red" | unit | T-5, T-6 |
| CA-3 | `tests/market-views.test.ts` › "lo final no se relee, tampoco con una instancia nueva" | unit | T-4 |
| CA-4 | `tests/plot-solana.test.ts` › "marketViews lee N mercados en un lote" | unit | T-2 |
| CA-5 | `tests/market-read.test.ts` › "ventana del feed: vivos + liquidados de 2 h" y "un vivo sigue en el feed detrás de más de 100 liquidados más nuevos"; E2E (el viejo no viene) | unit y E2E | T-5, T-10 |
| CA-6 | `tests/market-feed-http.test.ts` › "feed vacío" | unit | T-6 |
| CA-7 | `tests/plot-client-extras.test.ts` › "pide una vez el mercado final de una posición fuera del feed"; `tests/market-feed.e2e.ts` › "My bets…" | unit y E2E | T-8, T-9, T-10 |
| CA-8 | `tests/plot-client-extras.test.ts` › "si ?ids= falla, el resto se muestra y se reintenta" | unit | T-9 |
| CA-9 | `tests/market-feed-http.test.ts` › "caché de 1 s"; `tests/market-views.test.ts` › "un cambio de red se escribe en el próximo ciclo" | unit | T-4, T-6, T-7 |
| CA-10 | `tests/market-views.test.ts` › "unavailable y timeout conservan la foto; no se apila una lectura en vuelo" y "una lectura que no termina libera el provider tras el tope"; `tests/byte-market-views.test.ts` › "ambiguous → unavailable", "un mercado colgado es unavailable y el resto se lee" y "el refresher escribe los Byte sanos mientras uno cuelga"; E2E (fuente caída) | unit y E2E | T-2, T-3, T-4, T-10 |
| CA-11 | `tests/plot-solana.test.ts` › "config, layout y mapping → invalid"; `tests/byte-market-views.test.ts` › "rejected/mismatch → invalid"; `tests/market-views.test.ts` › "invalid borra la foto"; `tests/market-read.test.ts` › "opciones distintas → sin red" | unit | T-2, T-3, T-4, T-5 |
| CA-12 | `tests/market-read.test.ts` › "sin foto o provider retirado → sin red" | unit | T-5 |
| CA-13 | `tests/market-feed-http.test.ts` › "contrato y validación de ?ids="; `tests/plot-read-client.test.ts` › "markets(ids) arma la URL" | unit | T-6, T-8 |
| CA-14 | `tests/market-read.test.ts` › "chatMarkets: abiertos y no cerrados, sin red" | unit | T-5, T-7 |
| CA-15 | `tests/plot-client-extras.test.ts` › "el lane de Byte se lee sin mercados Byte en el feed", "sin mercados ni posiciones solo en el primer refresh y otra vez con otra wallet", "se vuelve a leer mientras tenga posiciones", "se lee en cada refresh mientras el feed traiga mercados Byte", "una lectura fallida se reintenta a los 60 s, o enseguida con mercados Byte en el feed"; `tests/byte-client.test.ts` (aserción actualizada: segunda lectura con posiciones) | unit | T-9 |
| CA-16 | `tests/plot-market-views-migration.test.ts` › "idempotente; el SQL anterior de readMarkets corre igual" | unit | T-1 |
| CA-17 | `tests/market-feed.e2e.ts` (los dos tests a 360 y 320 px: sin scroll horizontal, tarjetas visibles) | E2E | T-10 |

Tests existentes que hay que adaptar, porque hoy esperan campos de red desde `readMarkets` o `GET /markets`: `tests/byte-factory.test.ts`, `tests/byte-incentive-read.test.ts`, `tests/byte-provider-account.test.ts` (el test de la línea 98) y `tests/byte-client.test.ts` ("skip the Byte account", CA-15). La adaptación es correr `await marketViewRefresher(database,providers)()` antes de leer. Nunca se debilita la aserción del dato de red.

Comandos:
- unitarios: `bash scripts/with-postgres.sh npm test`;
- un archivo: `bash scripts/with-postgres.sh npx tsx --test <archivo>`;
- E2E: `bash scripts/with-postgres.sh npx playwright test tests/market-feed.e2e.ts`;
- además: `npm run typecheck && npm run lint && npm run build`.
