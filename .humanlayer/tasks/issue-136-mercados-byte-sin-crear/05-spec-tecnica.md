---
task: issue-136-mercados-byte-sin-crear
type: spec-tecnica
fuente: 04-spec-funcional.md, 03-design-discussion-mercados-sin-crear.md
---
# Spec técnica: mercados que nunca se crearon en su provider

## 1. Forma de los datos
No hay estado nuevo. Cada hecho tiene un solo escritor:

| Hecho | Dónde vive | Único escritor |
|---|---|---|
| vínculo con el provider | `plot_twitch_markets.provider_market_id` | `byteLifecycle.create`, `associateByteMarket` (sin cambios) |
| datos del provider que muestra el feed | `plot_market_views.view` | `marketViewRefresher` (sin cambios) |
| fin de vida "nunca creado" | `phase='canceled'` + `chain_settled_at` + `payouts_settled_at` | `settleMarket` en `src/cloud/plot/twitch.ts` (nuevo, extraído de `settle`) |
| falla de creación | línea de log `byte_create_failed` (no persiste) | `byteLifecycle.create` vía `d.alert` |
| contador para el operador | derivado al leer `/api/health` | nadie escribe |

**Forma A (descartada): columna `creation_state`** (`pending|failed|ambiguous|rejected|never_created`), escrita por `send`/`create`, que el feed y health filtran. Repite lo que ya dicen `plot_chain_commands.signature` y `provider_market_id`, así que habría dos dueños del mismo hecho. Exige una migración, y con un rollback la columna queda vieja. Además, cada consumidor tendría que conocer cinco valores.

**Forma B (elegida): `settleMarket` es el único dueño del fin de vida, y "listable" significa "tiene vista".** Quien llama no aprende nada nuevo: el worker y la API siguen pasando `id=>providers.get(id).lifecycle`. El feed no conoce Byte: aplica la regla que la UI del viewer ya usa (`chainStatus` no nulo, `plot-market-panel.tsx:285`). Health deriva su contador de las mismas tablas, sin estado propio.

## 2. Interfaces

### 2.1 `src/cloud/plot/twitch.ts`
```ts
type MarketRow = { …existentes; provider_market_id?: string | null };   // ya viene en SELECT *

/** Única escritura del fin de vida. Una UPDATE; onSettled una sola vez. */
async function settleMarket(pool: Pool, namespace: string, m: MarketRow,
  result: 'resolved'|'canceled'|'never_created', onSettled?: MarketSettled): Promise<void>
```
SQL según `result`:
- `resolved`/`canceled`: igual que hoy, `SET chain_settled_at=now() WHERE … AND chain_settled_at IS NULL`.
- `never_created`: `SET chain_settled_at=now(), payouts_settled_at=now(), phase=CASE WHEN phase IN ('open','locked') THEN 'canceled' ELSE phase END WHERE … AND chain_settled_at IS NULL`.
- `if(rowCount) onSettled?.(m, result)`.

`reconcileTwitchMarket` reemplaza su `settle` local por `settleMarket`. La firma pública no cambia.

`reconcileTwitchMarkets`: el lazo resuelve el lifecycle dentro del `try`, y el fallback va solo en el `catch` de esa resolución:
```ts
for (const m of rows) {
  if (!await canRun()) break;
  let lifecycle: ReconciledPlotMarketChain;
  try { lifecycle = lifecycleFor(chain, m); }
  catch (error) {
    if (error instanceof ProviderError && error.status === 503 && !m.provider_market_id
        && now >= new Date(m.closes_at).getTime() + 60_000) { await settleMarket(pool, namespace, m, 'never_created', onSettled); continue; }
    failure ??= error; continue;
  }
  try { await reconcileTwitchMarket(pool, namespace, lifecycle, m, now, onSettled); } catch (error) { failure ??= error; }
}
```
- El `60_000` es el mismo margen de `reconcileTwitchMarket`. Hay que extraerlo a una constante `NEVER_CREATED_GRACE_MS` y usarlo en los dos lugares.
- `ProviderError` se importa con `import {ProviderError} from '../../markets/provider.js'`. No genera un ciclo en tiempo de ejecución: `provider.ts` solo importa tipos de `twitch.ts` (`import type`, línea 4).
- `payFinishedMarkets` y `advanceTwitchMarket` no cambian. El pago no ve estos mercados porque `payouts_settled_at` ya quedó fijado.

### 2.2 `src/markets/read.ts`
Solo cambia el filtro del scope `feed`:
```
"AND views.view IS NOT NULL AND (market.chain_settled_at IS NULL OR market.closes_at>now()-interval '2 hours')"
```
El JOIN `views` ya existe en la misma consulta, y el filtro queda antes del `LIMIT 100`. Los scopes `broadcaster` e `ids` no cambian. Hay que actualizar el comentario de `MarketScope`: "feed: every live market *with a stored view* and …".

### 2.3 `src/markets/byte/lifecycle.ts`
```ts
export type ByteAlert = 'create_ambiguous'|'create_mismatch'|'resolve_conflict'|'create_failed';
export type ByteCreateFailure = 'rejected'|'invalid'|'window'|'config'|'unavailable';
alert: (event: ByteAlert, m: {broadcaster:string; prediction:string; detail?:string; reason?:ByteCreateFailure; status?:number}) => void;
```
- En `create`, todo lo que va desde la lectura de la fila hasta el `throw error` del bloque de envío queda envuelto en `try{…}catch(e){d.alert('create_failed',{...who,...createFailure(e,stage)});throw e;}`. Los `return` de `ambiguous:` y `rejected:` no pasan por ese `catch` y no alertan `create_failed`. La sección posterior a la creación en Byte, que ya no lanza, queda igual.
- `createFailure` es una función pura que nunca lee `message`. Toma `stage: 'precheck'|'config'|'send'`:
  - `stage==='config'` (lo que falla en `partner.config()`): `{reason:'config', status?}`.
  - `ProviderError` con status 409 o 404: `invalid`. Con 422: `window`. Con cualquier otro status: `invalid`. Siempre con `status`.
  - `ByteError` con kind `rejected` o `mismatch`: `{reason:'rejected', status?}`, y solo si `status` es un número.
  - Cualquier otro error: `{reason:'unavailable'}`.
- `status` se incluye solo si es `Number.isInteger`.

### 2.4 `src/markets/byte-provider.ts`
El `alert` acepta `reason` y `status` y los copia al JSON solo si están definidos:
```json
{"event":"byte_create_failed","broadcaster":"b1","prediction":"p","reason":"rejected","status":409}
```
Para las demás alertas, el filtrado de `detail` por regex `pm_…` sigue igual. No hay hecho de analytics nuevo.

### 2.5 `src/cloud/app.ts` (`/api/health`)
La segunda consulta se reemplaza por una que siempre devuelve una fila. Siguen siendo 2 consultas: `heartbeat()` y esta.
```sql
SELECT status.checked_at,status.source_error,
 (SELECT count(*)::int FROM plot_private.plot_twitch_markets market
   LEFT JOIN plot_private.plot_market_views views ON views.namespace=market.namespace AND views.broadcaster=market.broadcaster AND views.prediction=market.prediction
   WHERE market.namespace=$1 AND market.created_at>=now()-interval '24 hours' AND market.created_at<now()-interval '5 minutes' AND views.view IS NULL) AS unlinked
FROM (SELECT 1) one LEFT JOIN plot_private.worker_status status ON status.namespace=$1 AND status.worker='markets'
```
La respuesta suma `unlinkedMarkets: rows[0].unlinked`. `created_at` no tiene índice. El feed ya recorre la tabla del namespace en cada lectura sin caché, ordenando por `created_at`, así que el costo es del mismo orden. No se agrega índice, porque eso sería una migración.

### 2.6 `src/ui/plot-streamer-manager.tsx` (`marketStage`)
Va primero, antes de la regla actual de `chainStatus===null`:
```ts
if (m.chainStatus===null && (m.twitchStatus==='canceled' || Date.parse(m.closesAt)<=Date.now()))
  return {badge:'Not created', note:'This market was never created. No bets were taken.', pending:false};
```
`ManagedMarket` no cambia: con `pending:false` muestra la nota en `<p>`, y como `chainStatus` es nulo no muestra botones. Tampoco cambian los estilos: el badge usa `MarketHead status`, que ya renderiza texto.

## 3. Datos y migraciones
- No hay migraciones. `phase` es `text` sin CHECK (`migrations/002`). Las columnas usadas existen desde `013` y `020`.
- Rollback: el código anterior no lee estos mercados en el reconciliador (`chain_settled_at IS NULL`) ni en el pago (`payouts_settled_at IS NULL`). Su feed los muestra como `canceled` hasta 2 h después del cierre y después los deja de mostrar. `TwitchProjection.ingest` y `LolResolution.save` no pisan un `canceled` ni un mercado liquidado (`twitch.ts:40`, `lol-resolution.ts:113-118`).
- Datos de producción: al desplegar, el primer ciclo de `twitch-worker` pasa los 16 mercados al terminal, si la causa es un provider no registrado o `exists()=false` (D9). El feed los oculta desde el primer request, cualquiera sea la causa.

## 4. Seguridad
- El log `byte_create_failed` lleva solo ids de Plot (`broadcaster`, `prediction`), un `reason` de un conjunto cerrado y un entero. Nunca lleva `error.message`, el cuerpo de Byte ni la key (`partner-client.ts:24-33`, BYTE_MARKETS.md:12). Un test lo verifica sobre la línea exacta y además con `doesNotMatch` para la key `byte-test-only` y para el texto del error.
- `unlinkedMarkets` es un conteo agregado en un endpoint público. No expone ids. El feed público ya mostraba esos mercados uno por uno, así que el conteo no agrega exposición (D7).
- `settleMarket` usa parámetros posicionales, sin interpolar valores.
- No hay permisos nuevos ni endpoints nuevos.

## 5. Archivos a tocar
| Archivo | Cambio | Tarea |
|---|---|---|
| `tests/never-created.test.ts` (nuevo) | reproducción del bug: reconcile con provider no registrado, `exists()=false` → `canceled`, feed sin vínculo | T1 |
| `src/cloud/plot/twitch.ts` | `settleMarket`, `NEVER_CREATED_GRACE_MS`, fallback en `reconcileTwitchMarkets` | T2 |
| `tests/analytics.test.ts`, `tests/plot-postgres.test.ts`, `tests/plot-chain-create.test.ts` | ajustar si alguna aserción esperaba `phase='open'` después de `never_created` | T2 |
| `src/markets/read.ts` | filtro del scope feed | T3 |
| `tests/market-read.test.ts`, `tests/market-feed-http.test.ts` y cualquier test que lea el feed sin query sembrando sin vista | sembrar vista (`photo`/INSERT en `plot_market_views`) donde el test espera ver el mercado en el feed, más un caso nuevo de límite de 100 con sin vínculo | T3 |
| `src/markets/byte/lifecycle.ts` | `ByteAlert`, `ByteCreateFailure`, `createFailure`, alerta `create_failed` | T4 |
| `src/markets/byte-provider.ts` | `alert` copia `reason`/`status` | T4 |
| `tests/byte-lifecycle.test.ts` | alertas `create_failed` en 409/422/ventana; ciclo completo 409 → 120 s → vencimiento → `canceled`; `ambiguous`/`rejected` sin `create_failed` ni reenvío | T4 |
| `tests/byte-provider-account.test.ts` | línea exacta de log `byte_create_failed` sin key ni texto | T4 |
| `src/cloud/app.ts` | consulta y campo `unlinkedMarkets` | T5 |
| `tests/request-limits.test.ts` | lista de claves con `unlinkedMarkets` | T5 |
| `tests/health-unlinked.test.ts` (nuevo) | conteo por ventana 5 min - 24 h | T5 |
| `src/ui/plot-streamer-manager.tsx` | `marketStage` | T6 |
| `tests/plot-streamer-manager.test.ts` | casos de `marketStage` | T6 |
| `tests/market-feed.e2e.ts` | test nuevo: feed sin no vinculados y consola a 360/320 px | T7 |
| `BYTE_MARKETS.md` | documentar `byte_create_failed`, `unlinkedMarkets` y el terminal `canceled` | T7 |

Antes de cerrar T7, correr `bash scripts/with-postgres.sh npx tsx --test tests/byte-docs.test.ts`, porque ese test lee la documentación.

## 6. Tabla CA → test
| CA (04) | Criterio del ticket | Test | Tipo |
|---|---|---|---|
| CA-1 | 1, 3 | `tests/never-created.test.ts` › "the feed leaves out a market without a stored view"; `tests/market-feed.e2e.ts` › "a market never created on its provider…" (JSON del feed) | unit + E2E |
| CA-2 | 1 | `tests/market-read.test.ts` › "feed window…" (ajustado con vistas) y › "unlinked markets do not take feed slots" (nuevo) | unit |
| CA-3 | 1 | `tests/never-created.test.ts` › "broadcaster and ids scopes show the real status"; E2E (JSON de `?plotBroadcaster=`) | unit + E2E |
| CA-4 | 1 | `tests/plot-streamer-manager.test.ts` › "marketStage: Creating while it can still be created" | unit |
| CA-5 | 1 | `tests/plot-streamer-manager.test.ts` › "marketStage: Not created once canceled or past close"; E2E (consola a 360 y 320 px, sin scroll horizontal, sin botones, captura en `test-results/issue/never-created-<ancho>.png`) | unit + E2E |
| CA-6 | 2 | `tests/never-created.test.ts` › "exists()=false past close+60 s ends canceled, settled and paid, once" (incluye que no pisa `resolved` y que `payFinishedMarkets` no lo lee) | unit |
| CA-7 | 2 | `tests/never-created.test.ts` › "an unregistered provider without provider_market_id ends canceled past close+60 s" (más casos negativos: antes del margen, con `provider_market_id`) | unit |
| CA-8 | 2 | `tests/byte-lifecycle.test.ts` › "a 4xx create is retried after 120 s" (existente, sin cambios) | unit |
| CA-9 | 3 | `tests/byte-lifecycle.test.ts` › "a create still unconfirmed…ends never_created" (ampliado: `phase='canceled'`, sin `create_failed`) y › "rejected: is never resent and ends canceled" (nuevo) | unit |
| CA-10 | 4 | `tests/byte-lifecycle.test.ts` › "a failed create alerts create_failed with a closed reason"; `tests/byte-provider-account.test.ts` › "create_failed logs the exact line, never the key nor Byte's text" | unit |
| CA-11 | 4 | `tests/health-unlinked.test.ts` › "health counts unlinked markets created 5 min to 24 h ago"; `tests/request-limits.test.ts` › "health answers the same…" (2 consultas, claves) | unit |
| CA-12 | 6 | `tests/byte-lifecycle.test.ts` › "failed create, retry, expiry: canceled" (nuevo) | unit |
| CA-13 | 5 | `tests/never-created.test.ts` (reproduce el escenario de los 16); verificación `git diff --stat origin/main -- migrations` vacía; cuerpo de la PR con D9 (T8) | unit + revisión |
| ticket 6 (E2E) | 6 | `tests/market-feed.e2e.ts` (modificado: también cubre el check PR demo) | E2E |

## 7. Diseño de los tests clave

### `tests/never-created.test.ts` (T1)
- Siembra con INSERT directo como `byte-lifecycle.test.ts:30-36`: `provider_id='byte-usdc-devnet'`, `provider_market_id` NULL, `closes_at=now()-3h`, sin fila en `plot_market_views`.
- **Provider no registrado:** `reconcileTwitchMarkets(pool,ns,()=>{throw new ProviderError('Market provider unavailable',503)},Date.now(),undefined,onSettled)`. Se espera `phase='canceled'`, `chain_settled_at` y `payouts_settled_at` no nulos y `settled==['<p>:never_created']`. Un segundo ciclo no emite nada. Negativos: un mercado con `closes_at=now()-30s` y otro con `provider_market_id='pm_x'` no cambian, y el ciclo rechaza con el 503.
- **`exists()=false`:** se usa un `ReconciledPlotMarketChain` mínimo (`exists:async()=>false`, `create`, `read` que lanza) con `reconcileTwitchMarket`. Se esperan las mismas columnas. Variante: la fila con `phase='resolved'` conserva `resolved`. Después, `payFinishedMarkets` con un lifecycle cuyo `payOut` lanza: no lo llama.
- **Feed:** `readMarkets(database,new MarketProviders(fixtureProvider()))`. Un mercado con vista aparece y el no vinculado no. En los scopes `broadcaster` (prefijo `plot-`) e `ids`, el no vinculado sale con `chainStatus:null` y `twitchStatus` `open` antes del ciclo y `canceled` después.
- Hoy fallan: el caso del provider no registrado (no hay fallback), `phase`/`payouts_settled_at` en `exists()=false` y el filtro del feed.

### E2E `tests/market-feed.e2e.ts` (T7), test nuevo
"a market never created on its provider is not in the feed and the streamer console shows Not created":
1. Siembra con broadcaster `123`: `plot-live` (PLOT, vivo), `plot-byte-expired` (Byte, sin vínculo, cerró hace 3 h) y `plot-byte-fresh` (Byte, sin vínculo, cierra en 10 min).
2. `MarketProviders(plotFixture,[byteFixture])`, donde `byteFixture=fixtureProvider({config:{id:'byte-usdc-devnet',…asset USDC},marketViews:async refs=>refs.map(()=>({status:'absent'}))})`. Se corre `marketViewRefresher`. Para simular el provider no registrado se corre `reconcileTwitchMarkets(database.pool,database.namespace,()=>{throw new ProviderError('Market provider unavailable',503)})` y se espera el rechazo por `plot-byte-fresh`.
3. Servidor propio con `cloudApp`, igual que el primer test del archivo. `GET /api/plot/v1/markets` trae solo `plot-live`. `?plotBroadcaster=123` trae los tres: el vencido con `twitchStatus:"canceled"` y el reciente con `"open"`.
4. La consola usa `tests/fixtures/plot-manager-harness.tsx` (bundle con esbuild, igual que `plot-manager-layout.e2e.ts`). Se abre sobre el servidor propio (`base+'/manager-harness'`) y la ruta `?plotBroadcaster=123` se responde con el JSON real del paso 3. Con los anchos `[360,320]`:
   - el artículo del vencido tiene `aria-label` `…: Not created`, contiene `Not created` y `This market was never created. No bets were taken.`, y no tiene botones;
   - el reciente dice `Creating`;
   - `noHorizontalScroll` es verdadero;
   - el botón `Create market` mide al menos 44 px;
   - se guarda la captura `test-results/issue/never-created-<ancho>.png`.
5. `errors` (pageerror) vacío.

## 8. Comandos de verificación
- Un archivo: `bash scripts/with-postgres.sh npx tsx --test tests/<archivo>.test.ts`
- Unitarios completos: `bash scripts/with-postgres.sh npm test`
- E2E del feed: `npm run build && bash scripts/with-postgres.sh npx playwright test tests/market-feed.e2e.ts`
- E2E completos: `bash scripts/with-postgres.sh npx playwright test`
- Estático: `npm run typecheck && npm run lint && npm run build`
- Sin migraciones: `git diff --stat origin/main -- migrations` (salida vacía)
