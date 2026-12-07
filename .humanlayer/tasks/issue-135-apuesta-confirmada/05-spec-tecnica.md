---
task: issue-135-apuesta-confirmada
type: spec-tecnica
fuentes: 04-spec-funcional.md, 03-design-discussion-reflejo-apuesta.md, 02a/02b/02c
---

# Spec técnica · reflejar la apuesta y el pozo en `confirmed`

Las referencias `archivo:línea` son al commit `d0d443a`. Si una línea se movió, buscá el símbolo citado.

## 1. Forma de los datos

Dos límites cruzan módulos. Para cada uno se esbozaron dos formas (detalle en `03`, "Forma de los datos"):

| Límite | Forma elegida | Forma descartada | Motivo |
|---|---|---|---|
| Apuesta propia antes de `finalized` (operación → card) | **Overlay del cliente**: `IntentState.shown` + función pura `withPendingBet` aplicada solo en `PlotClientController.snapshot()` | Cuenta del servidor leída en `confirmed` (`readStatus:'confirming'` en PLOT, `commitment` por posición) | Un solo dueño del estado (el `IntentState` persistido), cero requests extra, y la cuenta `finalized` que protege saldo y cobros no cambia. La card solo recibe `pending`, no sabe de commitments. |
| Feed servidor → cliente | **Stream con la respuesta completa** (`event: markets` con el mismo JSON que `GET /markets`) | Stream de "cambió" + `GET /markets` | Una conexión por pestaña sin importar cuántos cambios haya; la forma B hace 1 request por cambio y sube los requests por minuto (viola CA-14). |

Cliente del feed: `subscribeMarkets` oculta EventSource, visibilidad y fallback; el panel y el overlay no saben si hay push o polling.

## 2. Interfaces

### 2.1 Tipos de la operación (`src/plot/plot-intent-client.ts`)

```ts
/** Lo que la card mostraba al preparar la apuesta; solo lo guarda el cliente gestionado. */
export type ShownBet = { marketId: string; optionId: string; stakeBefore: string; poolBefore: string };
export type IntentState = { /* campos de hoy */ ...; shown?: ShownBet };
```

- `stakeBefore`: `stake` de la posición del viewer en ese mercado en la cuenta usada para validar (`'0'` si no hay).
- `poolBefore`: `stake` de la opción elegida en el feed al preparar (`'0'` si es `null`).
- Opcional: un `IntentState` guardado por la versión anterior no lo tiene y se comporta como hoy (CA-8).
- `start(key, request, shown?: ShownBet)` en las tres clases del union `Intents` (`client-controller.ts:45`):
  - `ManagedIntentClient.start` (`src/plot/managed-wallet.ts:135`) guarda `shown` en el estado inicial: `{key,request,stage:'preparing',...(shown?{shown}:{})}`. Todo `save` posterior conserva el campo (hoy se muta y se guarda el mismo objeto).
  - `PlotIntentController.start` (Phantom, `plot-intent-client.ts:54`) y `ServiceIntentClient.start` (`src/markets/client.ts:11`) aceptan el parámetro y lo ignoran (DQ2 → A). Así quien llama no pregunta qué clase es.

### 2.2 Overlay (`src/plot/pending-bet.ts`, nuevo)

```ts
import type { PlotAccount } from './plot-account-client.js';
import type { IntentState, ShownBet } from './plot-intent-client.js';
import type { PlotReadMarket } from './plot-read-client.js';
export type ShownPosition = PlotAccount['positions'][number] & { pending?: true };
export type ShownAccount = Omit<PlotAccount, 'positions'> & { positions: ShownPosition[] };
export function shownBet(market: PlotReadMarket, account: PlotAccount, optionId: string): ShownBet;
export function withPendingBet(markets: PlotReadMarket[], account: PlotAccount | null, intent: IntentState | null): { markets: PlotReadMarket[]; account: ShownAccount | null };
```

Reglas de `withPendingBet` (función pura, sin I/O):

1. Activa solo si `intent?.shown` existe, `intent.request.operation === 'place_prediction'` y `intent.stage ∈ {'submitted','confirmed'}`. Si no, devuelve `markets` y `account` sin cambios (mismas referencias).
2. `amount = BigInt(intent.request.parameters.amount)`. Si el mercado `shown.marketId` no está en `markets`, no aplica nada.
3. Pozo, solo en la opción `shown.optionId` y solo si su `stake !== null`: `stake = max(stake, poolBefore + amount)`. El total lo recalcula la card a partir de las opciones, como hoy.
4. Cuenta, si `account !== null`:
   - Con una posición en `shown.marketId`: `stake = max(stake, stakeBefore + amount)`.
   - Sin posición: se agrega `{marketId, optionId, optionIndex: parameters.option, sequence: parameters.sequence ?? '0', stake: stakeBefore + amount, payout: null, claimed: false, chainStatus: market.chainStatus ?? 'open'}`.
   - `pending: true` solo si `stage === 'submitted'`.
5. **Nunca** cambia `wallet`, `balance` ni `readStatus` (DQ1 → A, CA-3).
6. Devuelve objetos nuevos; no muta las entradas.

### 2.3 Controller (`src/plot/client-controller.ts`)

- `preparePrediction` (`:289`): calcula `shownBet(market, account, option.id)` con la misma `account` que valida, y lo pasa a `startIntent(lane, intents, request, shown)` → `intents.start(key, request, shown)`.
- `snapshot()` (`:113`): arma `markets`, `account` y `accounts` como hoy y les aplica `withPendingBet` con la cuenta de la lane de la operación (`this.intentLane ?? this.provider?.id`). Se reemplaza `accounts[laneKey]`, y también `account` si `intentLane === null`. El tipo `PlotControllerSnapshot` pasa a `account: ShownAccount | null` y `accounts: Record<string, ShownAccount | null>`; es compatible porque `pending` es opcional.
- **Invariante:** las validaciones (`preparePrediction`, `predictionAvailable`, `route().account`, `sequence`) leen siempre `accountCache` / `laneAccounts` crudos, nunca el snapshot.
- Nuevo `applyMarkets(markets: PlotReadMarket[]): PlotControllerSnapshot`: hace `marketsCache = markets`, `marketsLoaded = true` y `marketsRead = {at: Date.now(), done: Promise.resolve()}`, y devuelve `snapshot()`. Una lectura GET que empezó antes no lo pisa (regla de `readMarkets`, `:135`).
- `refresh(marketsMaxAge, onMarkets)` no cambia de firma. Con `marketsMaxAge = Infinity` reusa `marketsRead.done` si existe y solo lee la cuenta. Es lo que usa el loop de 10 s cuando los mercados llegan por `subscribeMarkets`.

### 2.4 Card y My bets

- `PlotMarketCard` (`src/ui/components/plot-market-card.tsx`): prop nueva `chosenPending?: boolean`. Si es `true` y se muestra `you bet …`, agrega debajo, dentro de `.phone-outcome-name`, `<small className="phone-outcome-pending">Confirming</small>` (en su propia línea).
- CSS en `public/mobile-app.css`, junto a `.phone-outcome-stake` (`:202`): `.phone-outcome-stake,.phone-outcome-pending{display:block;overflow-wrap:anywhere}`. Mismo tamaño que `.phone-outcome-stake`, sin color nuevo y sin animación.
- `PlotResolutionCard` (`plot-resolution-card.tsx:61`): si `position.pending`, el `dd` de `Status` dice `Confirming your bet`. La rama `ended` (resuelto o cancelado) no cambia.
- `plot-market-panel.tsx:311-313`: pasa `chosenPending={!!position?.pending}`. La tarjeta de `:324` recibe la posición tal cual, que ya trae `pending`.

### 2.5 Submit y reconcile (`src/cloud/plot/managed-intents.ts`)

`submit` (`:104-128`), dentro del mismo `locked` / `FOR UPDATE`:

```ts
const [final,seen]=await Promise.all((['finalized','confirmed'] as const).map(commitment=>this.connection.getTransaction(signature,{commitment,maxSupportedTransactionVersion:0})));
const tx=final??seen,status:ManagedSubmission['status']=final?'confirmed':'submitted';
verifyManagedIntent(tx,{...});   // sin cambios
await client.query('UPDATE plot_managed_intents SET status=$1,signature=$2,recent_blockhash=$3 WHERE id=$4',[status,signature,tx!.transaction.message.recentBlockhash,id]);
```

- Se descartó `getSignatureStatuses` + una sola `getTransaction` porque cambia qué transacción se verifica (CA-6).
- `this.connection` ya es un `Connection` completo (`managed-intents.ts:83`): tiene `isBlockhashValid` y `getSignatureStatuses`. Los fakes de los tests tienen que implementarlos.

`reconcile` (`:151-168`), rama `submitted` con firma, cuando `getTransaction(finalized)` devuelve `null`:

```ts
if(!tx){
  const blockhash=await this.blockhashOf(id);           // SELECT recent_blockhash ... WHERE id=$1 AND user_id=$2
  if(blockhash&&await this.expiredAbsent(row.signature,blockhash)){
    await this.pool.query("UPDATE plot_managed_intents SET status='failed' WHERE id=$1 AND status='submitted'",[id]);
    return this.getIntent(userId,id);
  }
  return row;
}
// expiredAbsent: igual que src/plot/sol-broadcast.ts
//   (await connection.isBlockhashValid(blockhash,{commitment:'finalized'})).value===false
//   && (await connection.getSignatureStatuses([signature],{searchTransactionHistory:true})).value[0]===null
```

- El `UPDATE` condicionado a `status='submitted'` evita pisar un `confirmed` que llegó en paralelo.
- `failed` es un estado que el código anterior ya entiende.
- Byte usa el mismo `ManagedIntents.reconcile` (`byte-provider.ts:74,348`): la regla aplica igual y solo agrega el camino a `failed` cuando la transacción ya no puede entrar.

### 2.6 Lecturas del feed en `confirmed` (`src/cloud/plot/solana.ts`, `src/markets/*`)

- `PlotSolanaTransport.accounts?(addresses, commitment?: 'confirmed'|'finalized')`. `finalizedRpcTransport` (`solana.ts:285`) usa `commitment ?? 'finalized'`. `account`, `positions`, `unclaimed` y `landed` no cambian.
- `many(addresses, commitment = 'finalized')` (`:100`). Con `commitment` y sin `transport.accounts`, el fallback de una por una sigue en finalized; solo lo usan los fixtures.
- `marketViews(refs, commitment = 'finalized')` (`:127`). `assertConfigForRead` sigue en finalized.
- `MarketProvider.marketViews(markets, o?: {timeoutMs?: number; commitment?: 'confirmed'|'finalized'})` (`src/markets/provider.ts:49`). `solana-provider.ts:122` pasa `o?.commitment`; `byte-provider.ts:271` lo ignora (ya lee en `confirmed` y sus pozos vienen de la API de Byte).
- `marketViewRefresher` (`src/markets/views.ts`):
  - Agrupa los candidatos por proveedor y por `settled`. La clave de `inFlight` pasa a `${id}:${settled ? 'finalized' : 'confirmed'}`.
  - Llama `marketViews(refs, {timeoutMs, commitment: settled ? 'finalized' : 'confirmed'})`.
  - `final` solo puede ser `true` si `commitment === 'finalized'`: `finals.push(commitment==='finalized' && (result.status==='view' ? ['resolved','canceled'].includes(result.view.chainStatus) : result.status==='absent' && market.settled))`.
- **Invariante:** una vista leída en `confirmed` nunca se guarda con `final = true`. `chain_settled_at` solo lo escribe `reconcileTwitchMarket` tras lecturas `finalized` (`twitch.ts:80-84`), así que liquidado ⇒ releído en `finalized` (≤ 60 s después, por la condición de candidatos de `views.ts`).
- `payOut`, `unclaimed`, la cuenta, el lifecycle y la verificación de pagos no cambian (siguen en `finalized`).

### 2.7 Stream del feed (servidor)

`src/cloud/market-stream.ts` (nuevo):

```ts
/** `end` la cierra en el shutdown; `buffered` es lo que la respuesta todavía no mandó; `destroy` corta a un cliente que dejó de leer. */
export type MarketStreamClient = { write(chunk: string): void; end?(): void; buffered?(): number; destroy?(): void };
export type MarketStreamHub = {
  /** null si se llegó al tope global o después de closeAll; si no, la función que cierra la suscripción (se puede llamar dos veces). */
  open(key: string, read: () => Promise<unknown[]>, client: MarketStreamClient): (() => void) | null;
  size(): number;
  /** Shutdown: termina cada stream y para todos los timers, para que `server.close()` no los espere. */
  closeAll(): void;
};
export const MAX_MARKET_STREAMS = 2000;
export const MAX_STREAM_BUFFERED = 1 << 20; // 1 MiB
export function marketStreamHub(o?: { tickMs?: number; heartbeatMs?: number; max?: number; maxBuffered?: number }): MarketStreamHub; // 1000, 25000, MAX_MARKET_STREAMS, MAX_STREAM_BUFFERED
```

Comportamiento:

- Estado por `key`: `{clients: Map<cliente, close>, waiting: Set, last: string | null, reading: boolean, read, timer}`.
- `open`:
  - Si ya corrió `closeAll` o `size() >= max`, devuelve `null`.
  - Agrega el cliente. Nunca escribe en forma sincrónica: si hay `last`, se lo manda en un microtask (salvo que a ese cliente ya le haya llegado uno más nuevo); si no, dispara una lectura inmediata.
  - Arranca el tick de la clave si no estaba.
- Tick cada `tickMs`, solo con clientes:
  - Si `reading`, saltea el tick.
  - Si no, `read()` → `body = JSON.stringify({markets})`. Si la clave sigue abierta y `body !== last`, guarda `last` y escribe el evento a todos los clientes de la clave.
  - Un error de `read()` no escribe nada y conserva `last`.
- Heartbeat cada `heartbeatMs`: escribe `: ping\n\n` a todos los clientes. Un solo intervalo por hub, activo solo si `size() > 0`.
- Cada escritura: si `write` tira, se ignora (el `close` de la respuesta quita al cliente). Si después quedan más de `maxBuffered` bytes sin mandar (`buffered()`), el cliente dejó de leer: se lo quita y se llama `destroy` (o `end`).
- Cerrar la suscripción quita el cliente una sola vez. Con 0 clientes en la clave, para su timer y borra su estado.
- `closeAll`: marca el hub cerrado, para el heartbeat y los ticks, vacía el estado y llama `end` en cada cliente. El navegador reconecta a otra instancia o cae al polling.
- Todos los timers con `unref()`.

`src/cloud/provider-router.ts` (junto a `router.get('/markets'…)`, `:43`):

```ts
const streams=o.marketStreams??marketStreamHub(); // server.ts crea el hub y lo pasa, para cerrarlo en el SIGTERM
router.get('/markets/stream',(req,res)=>{
  let key:string,scope:MarketScope;
  try{[key,scope]=marketScope(req.query);if(scope.kind!=='feed')throw new Error('Only the feed streams');}catch{res.status(400).json({error:'Markets unavailable'});return;}
  const close=streams.open(key,()=>cachedMarkets(key,scope),{write:chunk=>{res.write(chunk);},end:()=>{res.end();},buffered:()=>res.writableLength,destroy:()=>{res.destroy();}});
  if(!close){res.status(429).set('Retry-After','30').json({error:'Too many streams'});return;}
  res.status(200).set({'Content-Type':'text/event-stream','Cache-Control':'no-cache, no-transform','X-Accel-Buffering':'no'});
  res.flushHeaders();
  res.on('close',close); // la respuesta, no el request, se cierra cuando el cliente se va
});
```

- Solo el feed: cualquier otro scope (`plotBroadcaster`, `broadcaster`, …) responde 400. Cada scope distinto sería una lectura más por segundo en la base, y las apps filtran el feed ellas mismas.
- `server.ts`: `process.on('SIGTERM',()=>{marketStreams.closeAll();server.close(…);})`.
- Orden de la implementación: el hub no escribe nada antes del `flushHeaders`. El primer evento sale en el microtask siguiente o tras la lectura.
- La lectura usa `cachedMarkets`, así que el hub escribe la misma caché de 1 s que `GET /markets`.
- El cuerpo del evento es exactamente `{markets}`, la misma forma que `GET /markets`.

### 2.8 Stream del feed (cliente) (`src/ui/lib/subscribe-markets.ts`, nuevo)

```ts
export type EventSourceLike = { readyState: number; addEventListener(type: 'markets' | 'error', listener: (event: MessageEvent) => void): void; close(): void };
export function subscribeMarkets(
  onMarkets: (markets: PlotReadMarket[]) => void,
  o?: { base?: string; fetchMarkets?: () => Promise<PlotReadMarket[]>; eventSource?: (url: string) => EventSourceLike; firstEventMs?: number; onError?: () => void },
): () => void;
// valores por defecto: base location.origin, fetchMarkets new PlotHttpReadClient(base).markets(), eventSource url=>new EventSource(url), firstEventMs 5000
```

- **Pestaña visible:** abre `${base}/api/plot/v1/markets/stream`, siempre el feed (el servidor rechaza otros scopes con 400).
  - Evento `markets`: `parsePlotMarkets(JSON.parse(data))` → `onMarkets`. Un evento inválido se ignora. Cada evento válido pone en 0 el contador de errores, cancela la espera del primer evento y para el polling si estaba.
- **Caída a polling (fallback):** se cierra el EventSource y, si no estaba ya, corre `poll(…,()=>10000)` de `src/ui/lib/poll.ts`, que llama `onMarkets(await fetchMarkets())` o, si falla la lectura, `onError`. Pasa cuando:
  - no llega un `markets` válido en `firstEventMs`;
  - hay un `error` con `readyState === 2` (CLOSED: respuesta no-200 como el 429 o el 400, o content-type distinto);
  - hay 3 `error` seguidos sin un evento válido en el medio.
- **Reintento del stream:** cada fallback programa otro intento del stream a los 30 s (el `Retry-After` del 429, que EventSource no expone). El polling sigue mientras tanto, sin lecturas extra; el primer evento válido del reintento para el polling, y un reintento fallido deja el polling como estaba y programa el siguiente.
- **Poll vigente:** cada polling tiene un número; cerrar el polling (evento del stream, pestaña oculta, `stop()`) lo cambia. Un `fetchMarkets` que termina después no llama `onMarkets` ni `onError`, así no pisa con un dato viejo lo que trajo el stream.
- **Pestaña oculta:** cierra el EventSource y el polling, y limpia timers (incluido el reintento). Al volver a visible arranca de cero con el stream; si vuelve a fallar, cae otra vez al polling.
- `stop()` cierra todo y saca el listener de `visibilitychange`.
- Nunca muestra errores del stream: el que llama solo recibe mercados, y `onError` solo se entera de un poll fallido.

Uso:

- `plot-market-panel.tsx` (`:121-134`):
  - La primera carga queda igual: `controller.refresh(5000, onMarkets)` o `controller.loadPublic()`, con el prefetch de `markets-prefetch.ts`.
  - Un `useEffect` aparte hace `subscribeMarkets(markets=>{if(active)setSnapshot(controller.applyMarkets(markets));})`.
  - El loop de 10 s solo corre con wallet y llama `controller.refresh(first ? 5000 : Infinity, …)`. Sin wallet no hay loop: el stream (o su polling) trae los mercados.
- `streamer-app.tsx:13`: reemplaza el `setInterval` por `subscribeMarkets(markets=>setMarkets(markets.filter(m=>plotChannelMatches(m,channel.login))))`. El manejo de `error` y `loaded` sigue igual: `loaded` pasa a `true` con el primer `onMarkets`.

### 2.9 Sesión

`src/plot/unauthorized.ts` (nuevo, sin DOM):

```ts
export function onUnauthorized(listener: () => void): () => void;
export function reportUnauthorized(): void; // llama a cada listener; un listener que tira no corta a los demás
```

- `plotTransport` (`src/plot/plot-account-client.ts:14`): si `response.status === 401`, llama `reportUnauthorized()` antes de tirar el error de hoy.
- `mobile-app.tsx` `useSnapshot` (`:37-52`):
  - `poll(refresh, () => 60_000)`, que sigue corriendo inmediato al volver a la pestaña.
  - Agrega `useEffect(()=>onUnauthorized(()=>void refresh()),[refresh])`.
  - El `busy` / `queued` de hoy junta varios 401 seguidos en una sola relectura extra.
- `docs/account-sessions.md`: sección "Cómo se entera el cliente". `me()` cada 60 s con la app visible, al volver a la pestaña y ante cualquier 401 de `/api/plot/v1/**`. Cota: ≤ 60 s con la app visible, o en la próxima acción. El servidor valida el token en cada request (`provider-router.ts:28`), así que la cota es de UX, no de seguridad.

### 2.10 Script de finalidad (`scripts/measure-finality.ts`, nuevo)

```ts
export type FinalityConnection = Pick<Connection, 'getSignaturesForAddress' | 'getSignatureStatuses'>;
export async function measureFinality(connection: FinalityConnection, program: PublicKey, o: { samples: number; pollMs: number; timeoutMs: number; now?: () => number; sleep?: (ms: number) => Promise<void> }): Promise<{ deltas: number[]; median: number | null; p95: number | null; max: number | null }>;
```

- Bucle cada `pollMs`:
  - `getSignaturesForAddress(program, {limit: 50}, 'confirmed')`. Cada firma nueva con `confirmationStatus === 'confirmed'` y sin `err` se anota con `seenAt = now()`. Las que ya llegan `finalized` se descartan, porque no se vio su paso por `confirmed`.
  - Después, `getSignatureStatuses(pendientes)`. Las que pasaron a `finalized` dan `delta = now() - seenAt`.
- Termina con `samples` deltas o al pasar `timeoutMs`.
- Percentil nearest-rank, igual que `scripts/measure-account-read.ts:21`.
- CLI con `parseArgs`: `--rpc` (obligatorio), `--program` (por defecto el `program` de la config devnet que ya usan los tests: `6sj6Mq8obPN8yBbsU2fd68aNoVpjjXF8UPhsT3QQxr3C`), `--samples 20`, `--poll-ms 200`, `--timeout-ms 120000`. Sin `--rpc`, imprime el uso y sale con `process.exitCode = 1`.
- Se protege con `if (import.meta.url === pathToFileURL(process.argv[1]).href)`, como el script de `#132`.
- Solo lee: nada de claves ni de `send`.

## 3. Migración

`migrations/028-plot-managed-intents-blockhash.sql`:

```sql
-- Blockhash of the verified transaction, so reconcile can tell when a confirmed one can no longer land (#135).
-- Additive and nullable: the previous code neither reads nor writes it. Also applied to the sponsor database by initializeManagedIntents.
-- Only when missing: ADD COLUMN IF NOT EXISTS takes an AccessExclusiveLock even if the column exists, and every restart runs this.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema=current_schema() AND table_name='plot_managed_intents' AND column_name='recent_blockhash') THEN
    ALTER TABLE plot_managed_intents ADD COLUMN recent_blockhash text;
  END IF;
END $$;
```

- Solo hace el `ALTER` si falta la columna: `ADD COLUMN IF NOT EXISTS` pide `AccessExclusiveLock` aunque la columna exista, y `initializeManagedIntents` corre en cada arranque de API y worker. Con el lock, un arranque esperaba a cualquier lectura de intents en curso y podía terminar en deadlock con una consulta que lee intents y después `plot_byte_incentives` (lockeada antes por `023`).
- Se agrega a `initializeManagedIntents` (`managed-intents.ts:27`), después de `026`.
- El runner de la base de la app (`src/cloud/database.ts:47`) la toma solo por el nombre.
- Compatibilidad: con la columna presente, el código anterior sigue andando, porque su `INSERT` no la nombra y `SELECT *` solo trae una columna más. Un rollback del código no necesita deshacerla.
- Las filas viejas quedan con `NULL` y `reconcile` las trata como hoy (CA-5).

## 4. Invariantes y seguridad

1. Lo confirmado no habilita nada. `accountFinalized`, `predictionAvailable`, el saldo de `BetSheet`, `preparePrediction`, cobros y `payOut` leen datos `finalized` crudos. `withPendingBet` no toca `balance` ni `readStatus`, y el bloqueo por `intentPending` sigue igual.
2. Solo se muestra dinero que el servidor verificó en `confirmed`. El overlay exige `stage ∈ {submitted, confirmed}`, y en el cliente gestionado `submitted` solo sale de un 200 del submit o del reconcile gestionado (`ManagedSubmission`, `managed-intents.ts:24`). Phantom no guarda `shown`.
3. Sin doble conteo: la regla `max(lectura, antes + monto)` (prototipo de `03`: 0 sobreconteos en 200 000 escenarios).
4. Una vista `confirmed` nunca es `final` (§2.6).
5. `submit` verifica lo mismo que hoy, sigue con la fila bloqueada y solo paraleliza dos lecturas.
6. `failed` en reconcile solo con el blockhash vencido en `finalized` y la firma ausente, y con `UPDATE … WHERE status='submitted'`.
7. Stream:
   - Pública, sin auth, con los mismos datos que `GET /markets`, pero **solo el scope `feed`**: `?ids=` y `?plotBroadcaster=` responden 400 (cada clave distinta sería un tick de base por segundo; ningún cliente las usa). Desde el polling, el cliente reintenta el stream cada 30 s. Un cliente con más de 1 MiB sin enviar se desconecta.
   - Tope global de 2000 conexiones, con 429 y fallback del cliente.
   - Cuenta en el limitador `public` de `app.ts:127`.
   - No hay tope por IP porque `trust proxy` está en `false` (`app.ts:39`).
   - CSP: `connect-src 'self'` ya cubre la ruta.
8. Sin cambios en `.github/workflows/`. No se corre `npm run test:live`.

## 5. Archivos a tocar

| Archivo | Cambio | Tarea |
|---|---|---|
| `tests/bet-reflection.e2e.ts` (nuevo) | E2E de reflejo, 360/320, capturas | T1, T3 |
| `tests/fixtures/plot-market-harness.tsx` | `window.plotTestSignedAt=performance.now()` antes de devolver `{hash}` | T1 |
| `migrations/028-plot-managed-intents-blockhash.sql` (nuevo) | columna `recent_blockhash` | T2 |
| `src/cloud/plot/managed-intents.ts` | submit en paralelo + blockhash; reconcile a `failed`; init 028 | T2 |
| `tests/plot-managed-finality.test.ts` (nuevo) | CA-5, CA-6, migración | T2 |
| `src/plot/plot-intent-client.ts` | `ShownBet`, `IntentState.shown`, `start(…, shown?)` | T3 |
| `src/plot/managed-wallet.ts` | `start` guarda `shown` | T3 |
| `src/markets/client.ts` | `ServiceIntentClient.start(…, shown?)` ignorado | T3 |
| `src/plot/pending-bet.ts` (nuevo) | `shownBet`, `withPendingBet` | T3 |
| `src/plot/client-controller.ts` | `preparePrediction` → `shown`; overlay en `snapshot`; `applyMarkets` | T3, T6 |
| `src/ui/components/plot-market-card.tsx` | `chosenPending` → `Confirming` | T3 |
| `src/ui/components/plot-resolution-card.tsx` | `Status` → `Confirming your bet` | T3 |
| `src/ui/plot-market-panel.tsx` | `chosenPending`; `subscribeMarkets`; loop de cuenta | T3, T6 |
| `public/mobile-app.css` | `.phone-outcome-pending` | T3 |
| `tests/pending-bet.test.ts` (nuevo) | reglas de `withPendingBet` | T3 |
| `tests/plot-managed-actions.test.ts` | `shown` persiste hasta `submitted` y tras recargar | T3 |
| `tests/plot-intent-client.test.ts` | Phantom no guarda `shown` | T3 |
| `src/cloud/plot/solana.ts` | `accounts`/`many`/`marketViews` con `commitment` | T4 |
| `src/markets/provider.ts`, `src/markets/solana-provider.ts`, `src/markets/byte-provider.ts` | opción `commitment` | T4 |
| `src/markets/views.ts` | commitment por `settled`; `final` solo con finalized | T4 |
| `tests/plot-solana.test.ts`, `tests/market-views.test.ts` | CA-12 | T4 |
| `src/cloud/market-stream.ts` (nuevo) | hub | T5 |
| `src/cloud/provider-router.ts` | `GET /markets/stream` | T5 |
| `tests/market-stream.test.ts` (nuevo) | hub con timers falsos + ruta con `withServer` | T5 |
| `src/ui/lib/subscribe-markets.ts` (nuevo) | cliente del stream + fallback | T6 |
| `src/ui/streamer-app.tsx` | `subscribeMarkets` | T6 |
| `tests/subscribe-markets.test.ts` (nuevo) | CA-11 con EventSource y `document` falsos | T6 |
| `tests/market-stream.e2e.ts` (nuevo) | CA-10/CA-11 sobre servidor real (patrón `market-feed.e2e.ts`) | T6 |
| `tests/streamer-web.e2e.ts` | overlay abre el stream y no hace `GET /markets` cada 10 s | T6 |
| `tests/perf.e2e.ts` | `trackInFlight` ignora `eventsource` | T6 |
| `src/plot/unauthorized.ts` (nuevo) | aviso de 401 | T7 |
| `src/plot/plot-account-client.ts` | `plotTransport` llama `reportUnauthorized` en 401 | T7 |
| `src/ui/mobile-app.tsx` | `me()` cada 60 s + `onUnauthorized` | T7 |
| `tests/unauthorized.test.ts` (nuevo), `tests/session-refresh.e2e.ts` (nuevo) | CA-15 | T7 |
| `docs/account-sessions.md` | cota de detección | T7 |
| `scripts/measure-finality.ts` (nuevo), `tests/measure-finality.test.ts` (nuevo) | CA-18 | T8 |
| `tests/perf-budget.ts`, `docs/performance.md` | presupuesto nuevo | T9 |

## 6. Tests por CA

| CA | Test | Tipo | Qué afirma |
|---|---|---|---|
| CA-1 | `tests/bet-reflection.e2e.ts` › `reflects a confirmed managed bet within 2 s` | E2E | Submit responde `{status:'submitted'}` a los 400 ms y `/reconcile` queda retenido en `submitted`. Un `MutationObserver` en la página guarda `plotReflectedAt` cuando la card tiene `you bet 100 PLOT`, `Confirming` y `600 PLOT at stake`; `plotReflectedAt - plotTestSignedAt <= 2000`; el valor va como anotación `reflection-ms`. |
| CA-2 | `tests/bet-reflection.e2e.ts` (mismo test + paso final) · `tests/pending-bet.test.ts` | E2E + unit | La card y My bets muestran `Confirming` / `Status` `Confirming your bet`. Al soltar `/reconcile` con `confirmed` y la cuenta con la posición, `Confirming` desaparece y quedan `you bet 100 PLOT` y `600 PLOT at stake`. Unit: `pending` solo con `submitted`. |
| CA-3 | `tests/bet-reflection.e2e.ts` · `tests/pending-bet.test.ts` | E2E + unit | E2E: botones de opción deshabilitados, `Confirming your bet: 100 PLOT on Yes…` visible y ningún `/claim/i`. Unit: `balance`, `readStatus` y `wallet` idénticos en la salida de `withPendingBet`. |
| CA-4 | `tests/bet-reflection.e2e.ts` › `a confirmed bet that never lands goes back and says it was not charged` | E2E | `/reconcile` → `failed`. Sin `you bet`, `500 PLOT at stake`, `60%` y `40%`, alerta con el texto exacto, botones habilitados. |
| CA-5 | `tests/plot-managed-finality.test.ts` | unit (Postgres) | Cuatro casos de reconcile: vencido + ausente → `failed`; blockhash válido → `submitted`; firma presente → `submitted`; fila sin `recent_blockhash` → `submitted`, sin llamar a `isBlockhashValid`. |
| CA-6 | `tests/plot-managed-finality.test.ts` | unit (Postgres) | `getTransaction(finalized)` no resuelve hasta que se llamó a `getTransaction(confirmed)` (si fuera en serie, el test vence). Mapeo `confirmed`/`submitted`, error sin transacción, verificación que rechaza otra instrucción y guarda `recent_blockhash`. |
| CA-7 | `tests/pending-bet.test.ts` | unit | Feed y cuenta ya con la apuesta → sin doble conteo. Otros apostaron → `stake = max`. Cuenta Byte `confirming` con la posición → no duplica. |
| CA-8 | `tests/bet-reflection.e2e.ts` › `reload keeps the confirming bet` · `tests/plot-managed-actions.test.ts` | E2E + unit | Recarga y sigue `Confirming`. Un estado guardado sin `shown` no agrega posición: el test `a legacy failed operation…` de `tests/plot-market-onchain.e2e.ts` tiene que seguir pasando. Unit: `shown` sobrevive a `prepared` → `submitting` → `submitted` y a una instancia nueva del cliente. |
| CA-9 | `tests/plot-intent-client.test.ts` · `tests/pending-bet.test.ts` | unit | `PlotIntentController.start(key, req, shown)` no guarda `shown`. `withPendingBet` sin `shown` devuelve las mismas referencias. |
| CA-10 | `tests/market-stream.e2e.ts` › `a pool change reaches an open app within 3 s` · `tests/market-stream.test.ts` | E2E + unit | E2E (servidor propio con Postgres, fuente falsa y `refresh()` cada 1 s como el worker): cambia el pozo, aparece un mercado nuevo y uno pasa a resuelto; cada cambio llega a la card en ≤ 3000 ms y hay una sola request a `/markets/stream`. Unit: evento inicial, solo emite si cambió, heartbeat, sin tick sin clientes, 429 al tope. |
| CA-11 | `tests/subscribe-markets.test.ts` · `tests/market-stream.e2e.ts` › `falls back to polling when the stream is blocked` | unit + E2E | Unit: sin evento en 5 s, `readyState` 2 y 3 errores → polling cada 10 s; oculta → nada; visible → stream de nuevo. E2E: `page.route('**/markets/stream*', r => r.abort())` y el cambio llega en ≤ 12 s sin `role=alert`. |
| CA-12 | `tests/market-views.test.ts` · `tests/plot-solana.test.ts` | unit | Candidato sin liquidar → `commitment:'confirmed'` y `final=false` aunque la vista diga `resolved`. Liquidado → `finalized` y `final=true`. `finalizedRpcTransport.accounts(…,'confirmed')` pasa `confirmed` a `getMultipleAccountsInfo`. |
| CA-13 | `tests/streamer-web.e2e.ts` | E2E | El overlay pide `/api/plot/v1/markets/stream` y, con `page.clock`, no hace `GET /api/plot/v1/markets` en 30 s. Con el stream abortado, cae a polling. |
| CA-14 | `tests/perf.e2e.ts` (con `tests/perf-budget.ts`) | E2E | `appSessionApiFirst30s` < 15, igual al valor medido. `trackInFlight` no cuelga con el stream. |
| CA-15 | `tests/unauthorized.test.ts` · `tests/session-refresh.e2e.ts` | unit + E2E | Unit: `plotTransport` con 401 avisa a los listeners y con 500 no. E2E con `page.clock`: `me()` a 0 s y no a 10/20/30 s, sí a 60 s. Un 401 de `/api/plot/v1/account` dispara `me()`, que con 401 muestra `Your session ended. Sign in again.` |
| CA-16 | `tests/resolution.e2e.ts`, `tests/plot-market-onchain.e2e.ts` (sin cambios) · `tests/pending-bet.test.ts` | E2E + unit | Los existentes pasan igual. Unit: con `stage:'confirmed'` no hay `pending`. |
| CA-17 | `tests/bet-reflection.e2e.ts` (bucle `[360x800, 320x740]`) | E2E | Helper `fits` (copiado de `byte-usdc-bet.e2e.ts:79-86`): sin scroll horizontal y botones ≥ 44 px. `you bet 100 PLOT` sin elipsis (`scrollWidth <= clientWidth` del `small`). Capturas `test-results/issue/bet-confirming-<w>.png` y `test-results/issue/my-bets-confirming-<w>.png`. |
| CA-18 | `tests/measure-finality.test.ts` | unit | Conexión falsa con reloj falso: mide deltas, descarta las que llegan `finalized`, respeta `samples` y `timeoutMs`, y no llama nada fuera de `getSignaturesForAddress` y `getSignatureStatuses`. |

## 7. Verificación

- `npm run typecheck && npm run lint && npm run build`
- Unitarios: `bash scripts/with-postgres.sh npm test` (un archivo: `bash scripts/with-postgres.sh npx tsx --test <archivo>`).
- E2E: `bash scripts/with-postgres.sh npx playwright test` (un archivo: `… npx playwright test tests/<archivo>.e2e.ts`). Los E2E que levantan `cloudApp` propio con `PLOT_WEB_ROOT:'dist/web'` necesitan `npm run build` antes.
- Si `appSession.requests` (carga) sube por la conexión del stream, se sube en la misma PR con el motivo: el stream reemplaza ~6 `GET /markets` por minuto (comentario de `perf-budget.ts`).
