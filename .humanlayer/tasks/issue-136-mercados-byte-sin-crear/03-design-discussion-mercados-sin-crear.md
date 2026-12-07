---
task: issue-136-mercados-byte-sin-crear
type: design-discussion
repo: plotcash/twitch-predict
branch: agent/issue-136-mercados-byte-que-nunca-se-crearon-queda-bknk
sha: 89ab0378cf765beb2e21a0cd3b7de7aa9aae27bf
---
# Design discussion: mercados que nunca se crearon en su provider

## Summary of change request
Un mercado sin vínculo con su provider (Byte sin `provider_market_id`: creación pendiente, `ambiguous:` o `rejected:`) no tiene que aparecer en el feed público como abierto. Si vence sin crearse, tiene que terminar solo en un estado terminal sin apuestas, aunque el provider de la fila no esté registrado en el worker. `ambiguous:` sigue sin reenviarse. El operador tiene que enterarse cuando la creación falla de forma repetida, sin exponer la key ni la respuesta de Byte. Hay que explicar qué les pasa a los 16 mercados de producción al desplegar.

## Current State (UX)
- **Viewer**: la UI del catálogo ya los oculta, porque filtra por `chainStatus` `open|locked`. El JSON público del feed, en cambio, los devuelve con `twitchStatus: "open"`, `chainStatus: null`, `venue: null`, y los sigue devolviendo para siempre mientras no queden liquidados. Ocupan lugares del límite de 100 y cualquier consumidor del JSON los toma como abiertos.
- **Streamer**: la consola muestra "Creating / Creating the market on Solana…" con refresco rápido (3 s), sin importar si el cierre ya pasó hace horas. El texto dice Solana aunque sea Byte.
- **Operador**: no tiene ninguna señal. Un create rechazado solo deja `sourceError: "Market reconciliation unavailable"` en `/api/health`, el mismo texto que cualquier otra falla, y no queda ningún log por mercado.
- **Vencimiento**: el reconciliador ya tiene un camino "never_created". A los close+60 s marca el mercado como liquidado (`chain_settled_at`), pero deja `phase='open'`. Durante 2 h más el feed lo sigue mostrando como `open`. Y si el provider de la fila no está registrado, ese camino nunca corre: el error queda atrapado por mercado y el mercado sigue sin liquidar para siempre. Es lo que se ve en producción: más de 13 h después del cierre, siguen sin liquidar.

## Desired End State
1. El feed público (sin query) solo lista mercados que tienen datos guardados de su provider. Uno sin vínculo no aparece, esté pendiente, ambiguo, rechazado o vencido.
2. Los scopes `?plotBroadcaster=` (consola del streamer) e `?ids=` siguen devolviéndolo con su estado real. Un vencido sin crear se lee como `twitchStatus: "canceled"` y `chainStatus: null`, y la consola lo muestra como "Not created", sin spinner ni refresco rápido.
3. A los close+60 s, un mercado sin vínculo queda terminal: `phase='canceled'` y `chain_settled_at` fijado, en una sola UPDATE. Pasa tanto si el provider responde `exists()=false` como si el provider de la fila no está registrado y la fila no tiene `provider_market_id`. Después no lo lee ni el reconciliador ni el pago (`payouts_settled_at` se fija en la misma UPDATE).
4. Cada create de Byte que falla sin ambigüedad deja un log estructurado `byte_create_failed` con un motivo de un conjunto cerrado. `/api/health` suma `unlinkedMarkets`: cuántos mercados de las últimas 24 h siguen sin datos del provider 5 min después de creados.
5. Los `ambiguous:` y `rejected:` siguen sin reenviarse. Lo único que cambia es su visibilidad y su estado terminal.

## What we're not doing
- No agregamos reintento automático para `ambiguous:` ni `rejected:`. Tampoco un camino de resolución de `rejected:` en `scripts/byte-ambiguous.ts`.
- No agregamos endpoint ni pantalla de operador que liste mercados, ni botón para anular a mano.
- No agregamos un valor nuevo de `phase`/`twitchStatus` (por ejemplo `voided`): ver D2.
- No agregamos evento de analytics nuevo: `market_settled{never_created}` ya existe y el ticket acepta log + campo de health.
- No invalidamos en Byte un mercado ambiguo que quizás exista allá: sin vínculo no recibió apuestas de Plot, y el comportamiento actual tampoco lo hace.
- No cambiamos `ok` de `/api/health` (lo usa el chequeo de despliegue).
- No tocamos el `market-view-worker` (sigue seleccionando, sin red, mercados de providers retirados) ni corregimos el texto "Solana" del estado "Creating".
- No hay migraciones.

## Proposed End State Architecture

### Forma de los datos
No hay estado nuevo. "Sin vínculo" y "nunca creado" se derivan de columnas que ya existen y tienen un solo dueño:

| Estado | Dónde vive | Único escritor |
|---|---|---|
| vínculo con el provider | `plot_twitch_markets.provider_market_id` | `byteLifecycle.create` / `associateByteMarket` (sin cambios) |
| fin de vida en el provider | `chain_settled_at` + `phase='canceled'` (nunca creado) | `settle` dentro de `reconcileTwitchMarket(s)` (`src/cloud/plot/twitch.ts`) |
| datos que muestra el feed | `plot_market_views.view` | `marketViewRefresher` (sin cambios) |
| falla de creación | log `byte_create_failed` (no persiste) | `byteLifecycle.create` vía `d.alert` |
| señal agregada | consulta derivada en `/api/health` | nadie escribe: se calcula al leer |

**Forma A (descartada): columna nueva `creation_state`** (`pending|failed|ambiguous|rejected|never_created`, migración aditiva), escrita por `send`/`create`, que el feed y el health filtran.
- Duplica lo que ya dicen `plot_chain_commands.signature` y `provider_market_id`. Habría dos dueños del mismo hecho y se pueden desincronizar.
- El código anterior no la escribe. En un rollback la columna queda vieja y el feed nuevo filtraría mal.
- Cada consumidor tendría que conocer los cinco valores.

**Forma B (elegida): reusar `phase` + `chain_settled_at`, escritos solo por `settle`. El feed usa "tiene vista guardada" como criterio de listable.**
- `settle(result)` es el único lugar que marca el fin de vida, y gana una variante: para `never_created` escribe también `phase='canceled'` y `payouts_settled_at`.
- `reconcileTwitchMarkets` resuelve el provider por mercado. Si no lo puede construir (`ProviderError` 503) y la fila no tiene `provider_market_id`, aplica el mismo `settle('never_created')` a los close+60 s, sin llamar al provider.
- Quien llama no sabe nada nuevo: el worker y la API siguen pasando `id=>providers.get(id).lifecycle`.
- El feed no conoce Byte: lista solo filas con `views.view IS NOT NULL`, que es la misma regla que ya usa la UI del viewer (`chainStatus` no nulo).

```ts
// src/cloud/plot/twitch.ts (forma, no código final)
type MarketRow = { …; provider_market_id: string | null };          // ya viene en SELECT *
// settle: un solo UPDATE; never_created también cancela y da por pagado
settle('never_created') ⇒
  UPDATE plot_twitch_markets SET chain_settled_at=now(), payouts_settled_at=now(),
         phase = CASE WHEN phase IN ('open','locked') THEN 'canceled' ELSE phase END
  WHERE … AND chain_settled_at IS NULL
// reconcileTwitchMarkets: por mercado
let lifecycle; try { lifecycle = lifecycleFor(chain, m) }
catch (e) { if (unavailableProvider(e) && m.provider_market_id === null && now >= close+60s) await settleNeverCreated(pool, ns, m, onSettled); else failure ??= e; continue }
```

```ts
// src/markets/read.ts, scope feed
"AND market.chain_settled_at IS NULL … " → "AND views.view IS NOT NULL AND (market.chain_settled_at IS NULL OR market.closes_at > now()-interval '2 hours')"
```

```ts
// src/markets/byte/lifecycle.ts
type ByteAlert = 'create_ambiguous'|'create_mismatch'|'resolve_conflict'|'create_failed';
type CreateFailure = 'rejected'|'invalid'|'window'|'config'|'unavailable';   // conjunto cerrado
alert('create_failed', {broadcaster, prediction, reason, status?: number})   // status = código HTTP, nunca el cuerpo
// log: {"event":"byte_create_failed","broadcaster":"…","prediction":"…","reason":"rejected","status":400}
```

```ts
// /api/health: misma 2.ª consulta (el test exige 2), un campo más
{ …, unlinkedMarkets: number }   // created_at entre now()-24h y now()-5min, sin vista no nula
```

```mermaid
flowchart LR
  C[create falla] -->|alert create_failed| L[log JSON]
  C -->|signature vacía, reintento 120 s| R[reconciliador]
  R -->|exists=false y now>=close+60s| S[settle never_created: phase=canceled, chain_settled_at, payouts_settled_at]
  P[provider no registrado y sin provider_market_id] -->|now>=close+60s| S
  S --> F1[feed público: no aparece, sin vista]
  S --> F2[consola streamer: Not created]
  V[sin vista] --> F1
  V --> H[/api/health unlinkedMarkets/]
```
(El diagrama es mermaid porque en esta sesión no hay mecanismo visual.)

### UI
- `marketStage` (`src/ui/plot-streamer-manager.tsx`): con `chainStatus===null`, si `twitchStatus==='canceled'` o `closesAt` ya pasó, devuelve `{badge:'Not created', note:'This market was never created. No bets were taken.', pending:false}`. Si no, mantiene "Creating".
- El texto lleva badge, no solo color. Se valida a 360 y 320 px.

## Decisiones tomadas
- **D1. El feed público lista solo mercados con vista guardada.** Hoy el viewer ya descarta en el cliente todo lo que tiene `chainStatus` nulo (`plot-market-panel.tsx:285`, `plot-market-card.tsx:35`, `plot-action-guards.ts:11`), así que el cambio no oculta nada que hoy se vea. Filtrar en SQL antes del `LIMIT 100` evita que los no vinculados le quiten lugar a mercados reales. Queda fuera solo un mercado PLOT en su primer segundo, antes de su primera vista, y ese tampoco se mostraba. Los scopes `broadcaster` e `ids` no cambian, así el streamer y las posiciones siguen viendo el estado real.
- **D2. El terminal es `phase='canceled'`, no un valor nuevo.** El parser del cliente rechaza la respuesta si `twitchStatus` no está en `open|locked|resolved|canceled` (`src/plot/plot-read-client.ts:56`). Un bundle viejo en caché rompería el feed entero con un valor nuevo. `canceled` + `chainStatus:null` ya significa "anulado, sin apuestas posibles". Además, `TwitchProjection.ingest` y `LolResolution.save` no pisan un `canceled` ni un mercado liquidado (`twitch.ts:40`, `lol-resolution.ts:113-118`).
- **D3. `settle('never_created')` fija también `payouts_settled_at`.** No hay nada que pagar: `bytePayout` ya devuelve 0 sin vínculo (`payout.ts:48`). Si el provider no está registrado, `payFinishedMarkets` lanzaría 503 en cada intento, con backoff de hasta 6 h para siempre. El hecho `market_paid_out` no se emite para estos mercados, cosa correcta porque no hubo pago.
- **D4. Fallback para provider no registrado, limitado a filas sin `provider_market_id` y pasadas close+60 s.** La causa más probable que permite el código para los 16 mercados es `providers.get` → 503 (`registry.ts:17-20`), atrapado por mercado (`twitch.ts:133`). PLOT siempre está registrado (`factory.ts`, comentario), así que el fallback no alcanza a mercados PLOT. Un `ambiguous:` que exista en Byte ya hoy termina en `never_created` cuando el provider responde (`byte-lifecycle.test.ts:82-97`), así que no se cambia esa regla.
- **D5. `ambiguous:` y `rejected:` no se tocan.** `landed()` sigue devolviendo `true` (`lifecycle.ts:112`) y `claim` nunca los reenvía. El operador sigue usando `scripts/byte-ambiguous.ts`, pero solo antes de close+60 s, porque después el mercado ya es terminal (igual que hoy).
- **D6. La señal al operador es un log por falla más un contador derivado en health, sin estado nuevo ni analytics.** El ticket acepta "log + campo en `/api/health`". El log reusa el canal `alert` de Byte, que ya filtra `detail` por regex `pm_…` y nunca loguea la key ni el cuerpo (`byte-provider.ts:52-58`). `reason` se toma de la clase del error y del status HTTP, nunca de `error.message`. El contador se calcula al leer, así no hay un segundo dueño. Se suma como subconsulta en la consulta que ya existe: `tests/request-limits.test.ts:97` exige exactamente 2 consultas y en ese test se actualiza solo la lista de claves.
- **D7. El campo de health es un entero agregado, sin ids ni textos.** `/api/health` es público, pero el ticket pide ahí el campo, y el feed público ya expone esos mercados uno por uno. Un conteo no agrega datos. `ok` no cambia.
- **D8. Sin migraciones.** Todo usa columnas existentes (`phase` es texto sin CHECK, `migrations/002`). Si el código anterior encuentra un mercado `canceled` + liquidado, lo ignora: no lo lee ni el reconciliador (`chain_settled_at IS NULL`) ni el pago (`payouts_settled_at` fijado). El rollback es seguro.
- **D9. Los 16 mercados de producción se resuelven solos al desplegar, si la causa es el provider no registrado o `exists()=false`.** En el primer ciclo de `twitch-worker` pasan a `canceled` + liquidados y salen del feed (sin vista). Se emiten 16 `market_settled{never_created}`, con dedupe por `operation`. Si la causa es que el worker no corre o no tiene el lease, el código no los mueve: `/api/health` ya muestra `worker:"idle"` y ahora `unlinkedMarkets>0`, y el feed igual los oculta por D1. La PR explica la causa con esta consulta, que corre el dueño (no un agente, porque es producción):
  ```sql
  SELECT m.prediction,m.provider_id,m.provider_market_id,m.phase,m.chain_settled_at,c.signature,c.sent_at
  FROM plot_private.plot_twitch_markets m LEFT JOIN plot_private.plot_chain_commands c
   ON (c.namespace,c.broadcaster,c.prediction,c.operation)=(m.namespace,m.broadcaster,m.prediction,'create')
  WHERE m.provider_market_id IS NULL AND m.closes_at < now() AND m.chain_settled_at IS NULL;
  ```
  más `SELECT * FROM plot_private.leases WHERE name='twitch-worker'` y los logs `byte_create_*` y `Byte provider disabled` del worker. La PR no tiene pasos manuales de despliegue.
- **D10. Visibilidad para el operador.** No hay listado de operador (`lol-operator-router.ts`), y el catálogo que enlaza (`/app?channel=…#markets`) ya oculta estos mercados en la UI. El operador los ve por `unlinkedMarkets`, por el log con `broadcaster`/`prediction`, y por `?ids=` o `?plotBroadcaster=` (los LoL también usan el prefijo `plot-`, `create-market.ts:32`). Un listado propio queda fuera.
- **D11. Tests: la primera tarea es un test que falla.** En `tests/plot-postgres.test.ts` o en un archivo nuevo `tests/never-created.test.ts`: se siembra un Byte vencido sin vínculo y se corre `reconcileTwitchMarkets` con `id=>{throw new ProviderError('Market provider unavailable',503)}`. Se espera `chain_settled_at` no nulo y `phase='canceled'`. Hoy falla: el test reproduce los 16. Además:
  - Ciclo de vida en `tests/byte-lifecycle.test.ts`: `failNext.create=409` → log exacto `byte_create_failed` sin key ni texto de Byte, reintento a 120 s, vencimiento → `canceled`.
  - `tests/market-read.test.ts`: sin vista, no aparece en el scope feed y sí en broadcaster/ids con `twitchStatus` real.
  - `marketStage` en `tests/plot-streamer-manager.test.ts`.
  - Health en `tests/request-limits.test.ts`.
  - E2E: se extiende `tests/market-feed.e2e.ts` con un `fixtureProvider` `byte-usdc-devnet` cuyo `marketViews` responde `absent`. Siembra un vencido y uno reciente sin vínculo, verifica que el JSON del feed no los trae y que la consola del streamer a 360 px muestra "Not created" y "Creating". También cubre el check PR demo.

## Design Questions
Ninguna. Todo se dedujo del ticket, de `AGENTS.md` y del código (ver Decisiones tomadas). Lo único que falta es un dato de producción que consulta el dueño (D9), y no cambia el diseño.

## Resolved Design Questions
(vacío)

## Patterns to follow

**settle, actual** (`src/cloud/plot/twitch.ts:82-85`):
```ts
const settle=async(result)=>{
 const {rowCount}=await pool.query('UPDATE … SET chain_settled_at=now() WHERE … AND chain_settled_at IS NULL',[…]);
 if(rowCount)onSettled?.(m,result);
};
```
**Propuesto**: la misma función, extraída a nivel de módulo (`settleMarket(pool,ns,m,result,onSettled)`) para que la usen `reconcileTwitchMarket` y el fallback de `reconcileTwitchMarkets`. Con `never_created` agrega `phase=CASE WHEN phase IN ('open','locked') THEN 'canceled' ELSE phase END, payouts_settled_at=now()`. Sigue siendo una sola UPDATE condicionada a `chain_settled_at IS NULL`, así `onSettled` se avisa una vez.

**Alerta, actual** (`src/markets/byte-provider.ts:53-57`):
```ts
const alert=(event,m)=>{const pm=…regex…;console.error(JSON.stringify({event:`byte_${event}`,broadcaster:m.broadcaster,prediction:m.prediction,...(pm?{pm}:{})}));…};
```
**Propuesto**: el mismo `alert`, que además acepta `reason` (del tipo cerrado) y `status` (entero) y los copia tal cual. En `byteLifecycle.create`, todo el cuerpo previo al envío y el `throw error` de la línea 95 quedan envueltos así: `catch(e){d.alert('create_failed',{...who,...failure(e)});throw e;}`. `failure` mapea `ByteError.kind/status` y `ProviderError.status` (409 → `invalid`, 422 → `window`) y nunca lee `message`.

**Scope del feed, actual** (`src/markets/read.ts:10`): `"AND (market.chain_settled_at IS NULL OR market.closes_at>now()-interval '2 hours')"`.
**Propuesto**: anteponer `views.view IS NOT NULL AND`. El JOIN a `plot_market_views` ya existe en la misma consulta.
