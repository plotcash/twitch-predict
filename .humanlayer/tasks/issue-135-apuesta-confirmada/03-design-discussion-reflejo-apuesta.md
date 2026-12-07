---
task: issue-135-apuesta-confirmada
type: design-discussion
repo: plotcash/twitch-predict
branch: agent/issue-135-mostrar-la-apuesta-y-el-pozo-apenas-la-r-ofuo
sha: 5156f2c
---

# Design discussion · reflejar la apuesta y el pozo en `confirmed`

Fuentes: [ticket](ticket.md), [research](02-research-reflejo-apuesta.md) ([02a](02a-research-server-reads.md), [02b](02b-research-client.md), [02c](02c-research-tests.md)), `AGENTS.md`, `DESIGN.md`. Precedencia: este documento > research > ticket.

## Summary of change request

Que el viewer vea su apuesta y el pozo nuevo apenas la red confirma la transacción (≤ 2 s desde la firma), sin esperar `finalized` ni el poll de 10 s. Que los cambios de otros (mercado nuevo, cerrado, resuelto, pozo) lleguen en ≤ 3 s sin más requests por minuto que hoy. Lo previo a `finalized` se marca con texto, nunca habilita un cobro ni saldo gastable, y si no finaliza la UI vuelve al estado real y avisa que no se cobró. El submit deja de hacer dos lecturas RPC en serie. La sesión deja de pedirse cada 10 s.

## Current State

- Después de firmar, el viewer ve una línea "Confirming your bet: 50 PLOT on Yes…" con un spinner. La card no muestra la apuesta ni el pozo nuevo hasta que la transacción finaliza (≈ 13 s en devnet, valor no medido) y llega la siguiente lectura. Mientras tanto no puede apostar de nuevo.
- Los pozos de todos, los mercados nuevos, los cierres y las resoluciones se ven con hasta 10 s de atraso más la finalización: el feed se pide cada 10 s y el servidor lo arma con lecturas en `finalized`.
- La sesión (`/api/account/me`) se pide cada 10 s aunque casi nunca cambia.
- Si una transacción confirmada nunca finaliza (fork descartado), la apuesta queda "confirmando" para siempre.
- El overlay del streamer (OBS) relee el feed cada 10 s, también con la pestaña oculta.

## Desired End State

- Al volver `submit` con la transacción verificada en `confirmed`, la card muestra `you bet 50 PLOT` con el texto `Confirming`, y el pozo ya la incluye. Sin requests extra: lo arma el cliente a partir de la operación que el servidor acaba de verificar.
- El feed llega por un canal push (SSE) con el mismo JSON que `GET /markets`; un cambio de pozo o de estado se ve en ≤ 3 s. Si el canal falla, se vuelve al polling de 10 s de hoy. Con la pestaña oculta no hay canal ni polling.
- Saldo gastable, cobros, verificación de pagos y el `sequence` de la próxima apuesta siguen leyéndose en `finalized`, como hoy.
- Una transacción confirmada que no finaliza pasa a `failed` cuando es imposible que entre (blockhash vencido en `finalized` y firma ausente). La UI quita la apuesta y muestra el texto que ya existe: "Your last bet was not placed and your balance was not charged. You can try again."
- `submit` pide `finalized` y `confirmed` a la vez.
- `/api/account/me` cada 60 s, al volver a la pestaña y ante un 401 de cualquier request autenticado.

## What we're not doing

- No cambiamos cómo se arma la respuesta del feed (`readMarkets`, su SQL y sus campos). El stream reenvía esa misma respuesta.
- No cambiamos reglas de pago, `payOut`, `unclaimed`, la verificación de pagos USDC/SOL ni qué verifica `verifyManagedIntent`.
- No leemos la cuenta (posiciones y saldo) en `confirmed`. Sigue en `finalized`.
- No sacamos el `FOR UPDATE` del submit ni reestructuramos su transacción. Solo paralelizamos las dos lecturas.
- No agregamos un worker de reconcile para PLOT gestionado: el cliente sigue reconciliando su operación pendiente, como hoy.
- No hacemos push de la cuenta ni de la sesión, ni WebSocket.
- No tocamos el poller de la cuenta del header (5/10 s), el manager del streamer ni los poll de compras.
- Phantom: depende de la DQ2.

## Proposed End State Architecture

### Forma de los datos (primero)

Hay dos límites: servidor→cliente para el feed y operación→card para la apuesta propia. Para cada uno se esbozaron dos formas.

**Límite 1 · apuesta propia antes de `finalized`**

| | Forma A · overlay del cliente desde la operación (elegida) | Forma B · cuenta del servidor en `confirmed` |
|---|---|---|
| Tipos | `IntentState` gana `shown?: {stakeBefore: string; poolBefore: string}` (opcional; un estado persistido viejo sin el campo se comporta como hoy). Función pura `withPendingBet(markets, account, intent) → {markets, account}` que agrega `pending: true` a la posición sintética o sumada. | `PlotAccount.readStatus` pasa a `'confirming'` en PLOT, cada posición gana `commitment`, y la cuenta se lee en dos lotes: el token en `finalized`, mercados y posiciones en `confirmed`. |
| Dueño del estado | Uno: el `IntentState` persistido (ya existe, sobrevive al reload). El servidor ya verificó la transacción en `confirmed` (`stage: 'submitted'` en gestionadas). | Dos: la lectura on-chain y el intent dicen cosas distintas sobre la misma apuesta durante ~13 s. |
| Quien llama sabe | La card recibe `position.pending` y muestra `Confirming`. No sabe de commitments. | La card, `accountFinalized`, `preparePrediction` y la resolución tienen que distinguir commitment por campo. Hoy `accountFinalized` bloquea apuestas si `readStatus !== 'finalized'`. |
| Costo | Cero requests extra. Se ve apenas vuelve `submit`. | Dos lecturas RPC por cada lectura de cuenta, más el ciclo de poll/refresh: no llega a 2 s sin push. |

Se elige **A**: un solo dueño, cero requests, y no toca la cuenta que protege saldo gastable y cobros (CA-2). B se descarta.

Regla de piso (cubre las dos lecturas, `finalized` en PLOT y `confirming` en Byte, sin contar doble):

```
stake mostrado = max(stake de la cuenta, stakeBefore + amount)
pozo mostrado  = max(pozo del feed,     poolBefore  + amount)   // por opción; el total se recalcula
Confirming     = solo mientras stage === 'submitted'
piso activo    = stage ∈ {submitted, confirmed}; se quita con failed | expired_absent o con la operación siguiente
```

Prototipo descartable (`scratchpad/pool-floor.mjs`, 200 000 escenarios al azar): el feed incluye o no la apuesta propia, otros apuestan en el medio y la transacción a veces se cae. **0 sobreconteos**. Hay subconteo transitorio (como mucho `min(apuestas de otros, amount)`) solo cuando otros apostaron y el feed todavía no trae la propia. Se corrige en la siguiente vista `confirmed` (~1 s).

**Límite 2 · feed en push**

| | Forma A · stream con la respuesta completa (elegida) | Forma B · stream de "cambió" y el cliente vuelve a pedir |
|---|---|---|
| Interfaz | `GET /api/plot/v1/markets/stream?<misma query que /markets>` → `text/event-stream`, evento `markets` con `{markets}` idéntico a `GET /markets`, más heartbeat. | Evento `changed`; el cliente hace `GET /markets`. |
| Dueño | Un hub por clave de query en `provider-router`, que lee con el mismo `readMarkets`, compara un hash y escribe la caché existente de 1 s. | El mismo hub, más el cliente coordinando la recarga. |
| Requests | 1 conexión por pestaña visible, sin importar cuántos cambios haya. | 1 por cambio. Con un mercado activo, ~30–60/min: más que hoy. Viola CA-5. |

Se elige **A**. Cliente: un módulo `subscribeMarkets(query, onMarkets)` que oculta EventSource, la visibilidad y el fallback a `poll()`. Lo usan el panel y el overlay del streamer, que no saben si hay push o polling.

### Flujo

```mermaid
sequenceDiagram
  participant W as Wallet gestionada
  participant C as Cliente (controller)
  participant S as API submit
  participant R as RPC
  participant V as market-view-worker
  participant H as Hub SSE
  W->>C: firma (tx ya ejecutada)
  C->>S: POST submit {signature}
  par
    S->>R: getTransaction(finalized)
  and
    S->>R: getTransaction(confirmed)
  end
  S-->>C: {status: submitted} (verificada en confirmed)
  C->>C: withPendingBet → card "you bet 50 PLOT · Confirming" + pozo con piso
  V->>R: vistas no liquidadas en confirmed (cada ~1 s)
  V->>V: upsert plot_market_views (final solo desde lectura finalized)
  H->>H: tick 1 s: readMarkets → hash cambió
  H-->>C: event markets {markets}
  C->>S: POST reconcile (2 s ×15, luego 10 s)
  S->>R: getTransaction(finalized) / si falta: isBlockhashValid + getSignatureStatuses
  S-->>C: confirmed → refresh cuenta (finalized) · failed → quitar piso + aviso
```

### Cambios por módulo (resumen; el detalle va en la spec técnica)

- `src/cloud/plot/managed-intents.ts`:
  - `submit` hace `Promise.all` de las dos `getTransaction`: usa la de `finalized` si existe y, si no, la de `confirmed`. Misma verificación, mismos estados. Guarda `recent_blockhash` de la transacción verificada.
  - `reconcile` de un `submitted` sin transacción finalizada pasa a `failed` solo si el blockhash ya no es válido en `finalized` **y** `getSignatureStatuses(searchTransactionHistory)` devuelve `null`. Sin `recent_blockhash` (filas viejas), queda como hoy.
- Migración nueva `028-plot-managed-intents-blockhash.sql`: `ALTER TABLE plot_managed_intents ADD COLUMN IF NOT EXISTS recent_blockhash text`. Columna nullable: el código anterior la ignora y el rollback no la necesita. Se agrega a `initializeManagedIntents`.
- `src/cloud/plot/solana.ts` + `src/markets/views.ts`:
  - `marketViews` acepta `commitment`. El worker lee en `confirmed` los candidatos no liquidados (`chain_settled_at IS NULL`) y en `finalized` los liquidados.
  - Invariante: **una vista leída en `confirmed` nunca se marca `final`**. `chain_settled_at` lo escribe `reconcileTwitchMarket` solo tras observar el mercado liquidado con lecturas `finalized`, así que "liquidado ⇒ releído en `finalized`" mantiene lo que asumen `payOut` y el "nunca se relee una vista final".
  - Cuenta, `unclaimed`, `payOut`, `landed` y lifecycle siguen en `finalized`.
- `src/cloud/provider-router.ts`: ruta `/markets/stream` y hub por clave:
  - Tick de 1 s solo mientras hay suscriptores; el hub escribe la caché de 1 s que también usa `GET`.
  - Evento inicial inmediato y heartbeat cada 25 s (Cloudflare corta a los 100 s sin tráfico).
  - Tope de conexiones por IP y global; al pasarlo, 429. Pública, como `GET /markets`.
- `src/plot/client-controller.ts`:
  - `applyMarkets(markets)`: el stream alimenta `marketsCache` sin pedir nada.
  - El loop de 10 s lee solo la cuenta, reusando los mercados del stream.
  - `preparePrediction` guarda `shown`.
  - El snapshot expone mercados y cuenta ya pasados por `withPendingBet`.
- `src/plot/managed-wallet.ts` / `plot-intent-client.ts`: `start` acepta `shown`. Solo el cliente gestionado marca que `submitted` significa "verificada en `confirmed`" (ver DQ2).
- `src/ui/plot-market-panel.tsx`: feed por `subscribeMarkets`; cuenta con `poll` de 10 s; el `BusyNote` actual se mantiene.
- `src/ui/components/plot-market-card.tsx` y `plot-resolution-card.tsx`: con `position.pending`, `you bet 50 PLOT` + línea `Confirming`; en My bets, `Bet 50 PLOT` + `Status: Confirming your bet`. El texto se copia del vocabulario que ya existe (`Confirming`). Nada de color solo.
- `src/ui/streamer-app.tsx`: `subscribeMarkets` en lugar de `setInterval`.
- `src/ui/mobile-app.tsx`: `useSnapshot` cada 60 s; además `refresh` ante un 401 del controller/transport.
- `tests/perf.e2e.ts`: `trackInFlight` ignora `resourceType() === 'eventsource'`; baja `appSessionApiFirst30s` al valor medido.
- `scripts/measure-finality.ts` (solo lectura, lo corre el dueño): mide en devnet el delta `confirmed → finalized` de firmas del programa.
- `docs/account-sessions.md` y `docs/performance.md`: cota de detección de sesión y presupuesto nuevo.

### Requests por minuto por viewer (pestaña visible, sesión, feed "Active")

| | Hoy | Propuesto |
|---|---|---|
| Feed | 6 (`refresh` cada 10 s) | 0 + 1 conexión SSE (más reconexiones) |
| Cuenta (y lanes con posiciones) | 6 | 6 |
| `/api/account/me` | 6 | 1 |
| Total aprox. | ~18 | ~7 |

Hecho el cálculo, solo con polling no se cumple CA-5: para ≤ 3 s en el peor caso hay que pedir el feed cada ~1,5 s, o sea ~40 req/min solo de feed. Por eso hace falta el push.

## Decisiones tomadas

1. **La apuesta propia se muestra con un overlay del cliente (Forma A), no leyendo la cuenta en `confirmed`.** Motivo: un solo dueño, cero requests y la cuenta `finalized` que protege el saldo gastable y los cobros queda igual (CA-2). Evidencia: `accountFinalized` bloquea apuestas si `readStatus !== 'finalized'` (`plot-action-guards.ts:5`); `preparePrediction` exige saldo `finalized`.
2. **Regla de piso `max(lectura, antes + monto)` para stake y pozo.** Evidencia: el prototipo `pool-floor.mjs` da 0 sobreconteos en 200 000 escenarios y subconteo transitorio acotado. Sirve también para Byte, cuya cuenta ya incluye apuestas `submitted` con `readStatus:'confirming'` (02a §Q2), sin contar doble.
3. **El overlay arranca cuando el servidor verificó en `confirmed` (`submit` → `submitted` en gestionadas), no al firmar.** Motivo: el título pide "apenas la red confirma" y no se muestra dinero que dice solo el cliente. En gestionadas, `submitted` = "executed and verified at confirmed commitment" (`managed-intents.ts:24`).
4. **Se mantiene el bloqueo de una segunda apuesta mientras la primera no finaliza.** Motivo: deducido. El `sequence` de la próxima apuesta sale de la posición `finalized`; con la posición confirmada la transacción fallaría on-chain. Lo confirmado no habilita nada (CA-2).
5. **Saldo gastable, cobros, `payOut`, `unclaimed`, verificación de pagos y lifecycle siguen en `finalized`.** Motivo: CA-2 y alcance ("no toca reglas de pago").
6. **El feed se lee en `confirmed` para mercados no liquidados y en `finalized` para los liquidados; una vista `confirmed` nunca es `final`.** Motivo: CA-5 no se cumple con `finalized` (+13 s). `chain_settled_at` solo se escribe tras ver el mercado liquidado en `finalized` (`twitch.ts:80-84`, con lecturas del transport `finalized`), así que el invariante de `final` no cambia.
7. **Push por SSE con la respuesta completa del feed (Forma A del límite 2), con fallback a `poll()` de 10 s.** Motivo: el cálculo de requests (tabla de arriba). Evidencia de infraestructura: Caddy ya proxya `/api/*` con `flush_interval -1` (`deploy/Caddyfile`), corre 1 instancia de `plot-api` (`docs/deployment/plot-cash-20261129.md`) y la fuente de verdad es la base, así que N réplicas funcionan sin coordinarse. Cloudflare no se puede probar acá: el cliente cae a polling si no llega el primer evento en 5 s (buffering), tras 3 errores seguidos sin mensaje o con un 429.
8. **Pestaña oculta: el stream se cierra y al volver se reabre (el evento inicial trae el estado actual).** Motivo: mantiene la semántica de `poll.ts` (CA-5).
9. **Verificado con prototipo de Playwright (`scratchpad/sse-proto/proto.mjs`):** una conexión `EventSource` cuenta como 1 `request`, nunca emite `requestfinished`, no impide `networkidle`, funciona con `page.clock` pausado, y `page.route` puede abortarla o servirla. Consecuencia: `trackInFlight` de `perf.e2e.ts` tiene que ignorar `eventsource`, o `flight.quiet()` no termina nunca. Los harness con `page.route` abortan el stream para ejercitar el fallback.
10. **El hub escribe la caché de 1 s y hace tick cada 1 s solo con suscriptores.** Motivo: la latencia queda en worker (≤ ~1,5 s) + tick (≤ 1 s), dentro de 3 s; la carga de la base pasa a ser una consulta por clave y segundo, no por viewer.
11. **Topes de conexiones SSE por IP y global, con 429 y fallback.** Motivo: seguridad deducida del patrón de `request-limits.ts`. El stream expone los mismos datos públicos que `GET /markets`; no hay datos nuevos ni auth.
12. **`submit` paraleliza `getTransaction(finalized)` y `getTransaction(confirmed)` con `Promise.all`.** Usa `finalized` si existe y, si no, `confirmed`; misma verificación y mismos estados (CA-4). Se descartó `getSignatureStatuses` + una sola `getTransaction` porque cambia qué transacción se verifica.
13. **Una `submitted` que no finaliza pasa a `failed` solo con blockhash inválido en `finalized` y firma ausente; para eso se guarda `recent_blockhash` (migración aditiva y nullable).** Evidencia: el mismo criterio ya existe en `sol-broadcast.ts` (`expiredAbsent`: `isBlockhashValid(...,'finalized')` y `getSignatureStatuses(...).value[0]===null`) y en `sponsor.ts:reconcile` (altura `finalized` > `lastValidBlockHeight`). Se usa el estado `failed`, que ya existe: el código anterior lo entiende. Las filas viejas sin blockhash quedan como hoy.
14. **El aviso de "no se cobró" reusa el texto existente** ("Your last bet was not placed and your balance was not charged. You can try again.", `plot-market-panel.tsx:148-151`). El overlay se quita y vuelve el estado real.
15. **Sesión: `me()` cada 60 s, inmediato al volver a la pestaña (ya lo hace `poll`) y ante cualquier 401 autenticado.** Motivo: cada ruta autenticada valida el token en el servidor en cada request (`provider-router.ts:28`, `accounts.me`), así que tardar en detectarlo es solo un tema de UX. Cota documentada: ≤ 60 s con la app visible, o en la próxima acción. El cambio de rol llega en el mismo `me()`.
16. **La cuenta sigue cada 10 s.** Motivo: alcance mínimo. CA-5 solo pide no aumentar requests, y los pagos (`claimed`) se siguen viendo con la latencia de hoy.
17. **Overlay del streamer (`/overlay/twitch/<canal>` → `streamer-app.tsx`, en uso según `deploy/Caddyfile`) pasa a `subscribeMarkets`.** Motivo: alcance del ticket. Además, el `setInterval` de hoy no se pausa con la pestaña oculta.
18. **Medición en el harness: la red se modela, no se mide.** En el E2E de apuesta gestionada (patrón `plot-market-onchain.e2e.ts`), `submit` responde `submitted` tras 400 ms (latencia de confirmed modelada) y `/reconcile` queda retenido en `submitted` durante toda la medición, como si nunca finalizara. Se mide con `performance.now()` desde el hook de firma del harness hasta que la card muestra `you bet N PLOT`, `Confirming` y el pozo nuevo. Se exige ≤ 2000 ms y se registra el valor como anotación. Línea de base: el mismo test sobre el código actual, antes de implementar, muestra que con finalización retenida la card no refleja nada (bloqueada por `finalized`); se anota en `07-progreso.md`.
19. **El delta real `confirmed → finalized` lo mide el dueño con `scripts/measure-finality.ts`.** Es de solo lectura, sin claves y no envía transacciones (patrón `scripts/measure-account-read.ts` + test con conexión falsa). No lo corremos: no hay devnet en este entorno.
20. **CA-5 en E2E sobre el servidor E2E real:** se registra un mercado nuevo por API y se mide cuánto tarda en aparecer en un viewer con el stream abierto, más tests unitarios del hub con timers falsos. Motivo: el harness no tiene cadena ni worker de vistas (02c).
21. **UI a 360 y 320 px: `Confirming` va en su propia línea dentro del botón de opción** (con `overflow-wrap:anywhere`, sin truncar el monto). Se valida con el helper `fits` (sin scroll horizontal, botones ≥ 44 px) y capturas en `test-results/issue/`. Motivo: grilla de 2 columnas a 320 px (`DESIGN.md` §5).
22. **El `BusyNote` "Confirming your bet: …" se mantiene igual.** Motivo: es lo que explica por qué no se puede apostar otra vez (`DESIGN.md` §5, "En curso dentro de una pantalla usable").

## Design Questions

### DQ1 · Qué se ve como "Confirming" antes de `finalized`

Contexto: la apuesta propia ya verificada en `confirmed` se puede mostrar en ~0,5 s, y el pozo del feed pasa a `confirmed` para todos. CA-2 pide que lo previo a `finalized` se distinga con texto. Toca cómo se muestra dinero.

- **A · Solo la apuesta propia se marca; el pozo no; el saldo del header no cambia hasta `finalized`.** La card dice `you bet 50 PLOT` + `Confirming` (y My bets, `Status: Confirming your bet`). El pozo incluye la apuesta sin marca: es público, se lee en `confirmed` para todos y nunca es definitivo mientras el mercado está abierto. Trade-off: durante ~13 s el saldo del header todavía no descuenta la apuesta (pasa lo mismo hoy) y puede parecer que no se cobró, aunque la card diga `Confirming`.
- **B · A + saldo del header descontado y marcado** (`950 PLOT · 50 confirming`; para validar sigue valiendo el `finalized`). Trade-off: suma estado al header (otro poller en `mobile-app.tsx`) y ancho a 320 px. Pone dinero previo a `finalized` en un segundo lugar, aunque mostrar menos es lo conservador.
- **C · A + marcar el pozo como `Confirming` cuando incluye apuestas no finalizadas.** Trade-off: la vista tiene que informar su commitment, lo que cambia la forma del feed (fuera de alcance). Además, en mercados activos el pozo estaría marcado casi siempre, y la marca dejaría de decir algo.

**Recommendation: A.** Cumple CA-2 en lo único que es del viewer (su apuesta), sin tocar el feed ni el header. B se puede hacer después si el saldo sin descontar confunde.

### DQ2 · ¿El reflejo inmediato también para Phantom?

Contexto: en gestionadas, `submitted` significa "verificada en `confirmed`" por el servidor. En Phantom (`sponsor.ts`), `submitted` significa "enviada": el servidor la difunde y no la verifica en `confirmed`. Mostrar la apuesta ahí sería mostrar dinero que la red todavía no confirmó.

- **A · Solo wallets gestionadas en este issue; Phantom sigue como hoy** (correcto, pero espera a `finalized`). Trade-off: CA-1 se cumple en el flujo principal de móvil (`AGENTS.md`: sin wallet inyectada; Phantom por deep link) y no en Phantom.
- **B · También Phantom: el `reconcile` del sponsor consulta `getSignatureStatuses` y, con `confirmed` sin error, la respuesta lleva un marcador no persistido que habilita el overlay.** Trade-off: toca un segundo camino con dinero (`sponsor.ts`, `deps.outcome`) y su contrato con el cliente, con más tests y más superficie. La latencia queda atada al poll de reconcile (primer chequeo a 1 s, luego cada 2 s), al límite de los 2 s.

**Recommendation: A.** Es la solución más chica y segura para el flujo que usa móvil. Phantom puede ir a un issue aparte si hace falta.

## Resolved Design Questions

(vacío)

## Patterns to follow

**Submit: dos lecturas en paralelo, misma verificación** (`managed-intents.ts:118-119`)

Actual:
```ts
let tx=await this.connection.getTransaction(signature,{commitment:'finalized',maxSupportedTransactionVersion:0}),status:ManagedSubmission['status']='confirmed';
if(!tx){tx=await this.connection.getTransaction(signature,{commitment:'confirmed',maxSupportedTransactionVersion:0});status='submitted';}
```
Propuesto:
```ts
const [final,seen]=await Promise.all(['finalized','confirmed'].map(commitment=>this.connection.getTransaction(signature,{commitment,maxSupportedTransactionVersion:0})));
const tx=final??seen,status:ManagedSubmission['status']=final?'confirmed':'submitted';
verifyManagedIntent(tx,{...});   // sin cambios
await client.query('UPDATE plot_managed_intents SET status=$1,signature=$2,recent_blockhash=$3 WHERE id=$4',[status,signature,tx!.transaction.message.recentBlockhash,id]);
```

**"Nunca va a entrar": patrón existente** (`src/plot/sol-broadcast.ts`)
```ts
const valid=await connection.isBlockhashValid(blockhash,{commitment:'finalized'});if(valid.value)return false;
const status=await connection.getSignatureStatuses([signature],{searchTransactionHistory:true});return status.value[0]===null;
```
Propuesto en `ManagedIntents.reconcile` (rama `submitted` sin transacción `finalized`): si `row.recent_blockhash` existe y ese chequeo da `true`, `UPDATE ... SET status='failed' WHERE id=$1 AND status='submitted'`.

**Polling con pausa por visibilidad** (`src/ui/lib/poll.ts`): el fallback del stream lo reusa tal cual.
```ts
const stop=poll(load,()=>10000);
```
Propuesto (`subscribeMarkets`):
```ts
const stop=subscribeMarkets(query,markets=>{controller.applyMarkets(markets);setSnapshot(controller.snapshot());});
// adentro: EventSource mientras !document.hidden; sin evento en 5 s, 3 errores o 429 → poll(fetchMarkets,()=>10000)
```

**Medir requests sin colgarse con SSE** (`tests/perf.e2e.ts:33-38`)

Actual: `page.on('request',()=>{inFlight++;})`. Propuesto:
```ts
page.on('request',request=>{if(request.resourceType()!=='eventsource')inFlight++;});
```

**Harness E2E con respuestas retenidas** (`tests/plot-market-onchain.e2e.ts:25`, `/reconcile` con una promesa): el mismo recurso deja la finalización retenida mientras se mide CA-1.
