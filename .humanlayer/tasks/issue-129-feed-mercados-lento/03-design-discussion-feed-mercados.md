---
task: issue-129-feed-mercados-lento
type: design-discussion
repo: plotcash/twitch-predict
branch: agent/issue-129-el-feed-de-mercados-tarda-173-s-sacar-el-23b0
sha: 9f2dd7939edf1db524bc7cd5c92e2b035c2e10c3
---

# Design discussion: el feed de mercados sin RPC ni Byte en el request

## Summary of change request
`GET /api/plot/v1/markets` tarda 1,7–3 s con la caché fría, y la caché casi nunca está caliente: dura 3 s y los clientes preguntan cada 10 s. Cada request relee de la red (RPC de Solana, API de Byte) los 100 mercados más nuevos, aunque 82 sean terminales. Se pide que el feed responda siempre rápido (meta: < 300 ms p95 con la caché fría), que ningún request de un viewer espere a la red, que los terminales liquidados no se relean, que lo de PLOT se lea por lote y que el feed no mande terminales viejos por defecto, sin perder el resultado de las apuestas del viewer en "My bets".

## Current State
- Un viewer abre la app: el primer render del feed espera 2–5 s (en producción hubo picos de 23 s y 160 s). Los polls siguientes cada 10 s también pagan la lectura completa, salvo que otro viewer haya pedido el feed en los últimos 3 s.
- La pestaña "Active" muestra solo los mercados que la red da como abiertos o bloqueados. "My bets" muestra las posiciones del viewer, pero solo si el mercado de la posición vino en la lista del feed.
- Si el RPC o Byte fallan para un mercado, ese mercado aparece sin pozos ni estado de red, y no se puede apostar en él. Nunca se inventa un estado.
- El overlay del streamer muestra todos los mercados de su canal que vinieron en el feed. El gestor del streamer pide los mercados de su canal con un filtro aparte.
- El worker de chat relee lo mismo por canal, cada unos 5 s, para anunciar los mercados abiertos.
- La respuesta pesa 100 KB sin comprimir (11 KB con br). La mayor parte son mercados cancelados hace uno o dos días.

## Desired End State
- El request del feed hace una sola query SQL y ninguna llamada a la red. Su latencia no depende del RPC, de Byte ni del historial.
- Un proceso de fondo con lease (en el worker) es el único que lee la red. Guarda una foto (snapshot) de la vista de red de cada mercado. A los mercados PLOT los lee en un solo `getMultipleAccountsInfo` por ciclo. Un mercado con foto final (resolved o canceled en la red) no se vuelve a leer.
- El feed por defecto trae los mercados vivos y los liquidados que cerraron en las últimas 2 h (Q1). El panel pide aparte (`?ids=`), y una sola vez, los mercados de sus posiciones que no vinieron en el feed, así que "My bets" sigue mostrando el resultado.
- Si la red no responde, el feed sirve la última foto conocida, sin límite de antigüedad (Q2). Un dato que la red contradice o que no valida se muestra como hoy: sin estado de red.
- Un mercado nuevo, un cierre o una resolución llegan al feed en ≤ 3 s desde que el servidor los conoce: la base sale en cada request (caché de 1 s) y la red se refleja en el próximo ciclo del refresher, que corre cada ~1 s.

## What we're not doing
- No tocamos el ciclo de vida (crear, bloquear, cancelar, resolver, pagar): ni `reconcileTwitchMarket`, ni `advanceTwitchMarket`, ni `payFinishedMarkets`, ni la `Connection` compartida (su timeout también afecta a los envíos).
- No tocamos la lectura de cuenta del servidor (`/account`, `account()` de los providers) ni el middleware de `src/cloud/app.ts`.
- No agregamos pub/sub, LISTEN/NOTIFY, WebSocket ni SSE. El cliente sigue haciendo polling cada 10 s.
- No cambiamos el pool de 5 conexiones: con una query por request deja de ser un cuello de botella (ver Decisiones tomadas).
- No paginamos el feed.
- No tocamos `marketReadHandler` (`src/cloud/plot/router.ts:111-137`), que solo usan dos tests, ni el `marketView` individual que usa la autorización del sponsor (`runtime.ts:34`).
- No agregamos índices nuevos sobre `plot_twitch_markets` (el prototipo SQL no los justifica).

## Proposed End State Architecture

### Forma de los datos (primero)
```ts
// src/markets/provider.ts (aditivo)
/** El resultado de leer un mercado. 'unavailable': la fuente no respondió, se conserva la última foto. */
export type MarketViewRead =
  | {status:'view'; view:MarketView}          // la red respondió y el dato valida
  | {status:'absent'}                         // la red respondió: el mercado no existe (no creado)
  | {status:'invalid'}                        // la red respondió algo que no valida (config, layout, mapping, Byte pausado)
  | {status:'unavailable'};                   // timeout, error de transporte, 5xx/ambiguous de Byte
export interface MarketProvider {
  // …igual que hoy, incluido marketView(broadcaster,prediction)
  /** Una lectura por lote. Mismo orden que `markets`. Nunca rechaza por un mercado. */
  marketViews(markets:MarketReference[]):Promise<MarketViewRead[]>;
}
```
```sql
-- migrations/024-plot-market-views.sql: tabla nueva, el código anterior no la lee
CREATE TABLE IF NOT EXISTS plot_private.plot_market_views (
  namespace text NOT NULL, broadcaster text NOT NULL, prediction text NOT NULL,
  view jsonb,                         -- MarketView; NULL = la red respondió sin vista válida (absent/invalid)
  final boolean NOT NULL DEFAULT false, -- resolved/canceled en la red, o ausente con chain_settled_at: no se relee
  observed_at timestamptz NOT NULL DEFAULT now(), -- solo diagnóstico: la lectura no lo mira (Q2)
  PRIMARY KEY (namespace, broadcaster, prediction)
);
REVOKE ALL ON plot_private.plot_market_views FROM PUBLIC;
```
```ts
// src/markets/read.ts: lectura pura de base, sin red
export type MarketScope = {kind:'feed'} | {kind:'broadcaster'; id:string} | {kind:'ids'; ids:string[]};
export function readMarkets(database:Database, providers:MarketProviders, scope:MarketScope):Promise<PlotReadMarket[]>; // mismo item que hoy
// src/markets/views.ts: único escritor de plot_market_views. Guarda entre ciclos qué lectura de cada provider sigue en vuelo.
export function marketViewRefresher(database:Database, providers:MarketProviders, o?:{timeoutMs?:number}):(canRun?:()=>Promise<boolean>)=>Promise<void>;
```
Contrato HTTP: `{markets:PlotReadMarket[]}` sin cambios de forma. `GET /markets` (feed), `?plotBroadcaster=<id>` (igual que hoy) y el nuevo, aditivo, `?ids=<id>,<id>` (máx. 100, cada uno `broadcaster:prediction` ≤ 257 chars). `parsePlotMarkets` no cambia. `PlotHttpReadClient` gana `markets(ids?)`.

### Dos formas consideradas
| | A. Foto persistida, escrita solo por un refresher con lease en el worker (**elegida**) | B. Caché en memoria del proceso API con stale-while-revalidate |
|---|---|---|
| Tipos | `plot_market_views` + `marketViewRefresher` + `readMarkets(scope)` SQL puro | `class MarketViewCache {get(ids):Map; start()}` en el API; el worker de chat necesita la suya |
| Dueños del estado de red | uno: el refresher (worker, lease `market-view-worker`) | dos o más: cada proceso API y el worker de chat, cada uno con su copia |
| Arranque / deploy | la foto sobrevive al reinicio; los finales no se releen nunca más | cada reinicio relee todo, incluidos los 82 terminales (incumple "no se releen") y el primer request no tiene datos |
| Qué sabe quien llama | API y chat: una query; no conocen providers, red ni timeouts | el API decide cuándo refrescar, maneja timeouts y concurrencia; el chat duplica la lógica |
| Migración | una tabla nueva (compatible hacia atrás) | ninguna |

Elegimos A: deja un solo dueño del estado de red, quien llama no sabe nada de la red, y cumple "terminales no se releen" también entre reinicios y deploys. El costo es una tabla y un loop más en el worker.

### Flujo
```mermaid
flowchart LR
 subgraph worker [proceso worker]
  RF[market-view-worker cada ~1 s, lease] -->|SELECT candidatos| DB
  RF -->|PLOT: 1 getMultipleAccountsInfo / 100| RPC[(RPC Solana)]
  RF -->|Byte: partner.market por mercado vivo| BY[(API Byte)]
  RF -->|UPSERT view, final, observed_at| DB[(Postgres)]
  CH[twitch-chat-worker] -->|readMarkets broadcaster| DB
 end
 subgraph api [proceso API]
  C[app / overlay cada 10 s] -->|GET /markets, ?ids=| R[caché 1 s] --> RM[readMarkets: 1 SQL con JOIN plot_market_views] --> DB
 end
```

### Reglas del refresher (`src/markets/views.ts`)
1. Candidatos: `plot_twitch_markets` sin fila final en `plot_market_views` (`LEFT JOIN … WHERE view.final IS NOT TRUE`), agrupados por `provider_id`. Con el índice parcial existente y los finales excluidos, después de la primera pasada (backfill único de los terminales actuales) el conjunto son solo los mercados vivos.
2. Por provider, una llamada a `marketViews(refs)` con un timeout de 5 s. Si la llamada anterior de ese provider sigue en vuelo, se saltea (no se apilan lecturas colgadas, porque la `Connection` no tiene timeout).
3. Por resultado:
   - `view`: se hace upsert con `final = chainStatus ∈ {resolved, canceled}`.
   - `absent`: upsert con `view = NULL` y `final = (chain_settled_at IS NOT NULL)`. El lifecycle ya lo dio por `never_created`.
   - `invalid`: upsert con `view = NULL` y `final = false`.
   - `unavailable` o timeout: no se escribe nada, queda la última foto.
4. Un provider que no está en el registro (retirado): sus mercados no son candidatos y salen sin datos de red, como hoy.

### Lectura (`readMarkets`)
- Una query: la de hoy, más `LEFT JOIN plot_private.plot_market_views`, más el filtro del scope:
  - `feed`: `market.chain_settled_at IS NULL OR market.closes_at > now() - interval '2 hours'` (Q1), `ORDER BY` de hoy y `LIMIT 100`.
  - `broadcaster`: el filtro de hoy (`broadcaster=$2 AND prediction LIKE 'plot-%'`) y `LIMIT 100`.
  - `ids`: la lista explícita.
- El mapeo fila→item es el de hoy. `chain` sale de `view` si sus opciones coinciden con `outcomes` (la misma validación de `read.ts:15`), y si no, `null`. No hay límite de antigüedad (Q2): no se mira `observed_at`.

### Cliente
- `PlotController.refresh`: después de leer las cuentas, junta los `marketId` de las posiciones que no están en `marketsCache` ni en un caché `extraMarkets` de la sesión, y los pide con `?ids=`. Esos mercados quedan fuera del feed solo si son terminales y liquidados, así que no cambian y se piden una vez. `snapshot.markets` devuelve feed ∪ extras (dedupe por id).
- El lane de Byte deja de depender de que el feed traiga un mercado Byte (`client-controller.ts:214`): se lee siempre que exista el lane.

## Decisiones tomadas
1. **Primero se perfiló lo que se puede medir desde afuera. El cuello de botella está en la red, no en la base.** Prototipos descartables en `/tmp/claude-1001/-home-agents--t3-worktrees-twitch-predict-agent-issue-129-el-feed-4491efeeec1f2099/565389e4-7d81-4c18-8296-cf865e3b9479/scratchpad/bench/`:
   - **Producción** (1 GET, 2026-12-06): TTFB 2,98 s, 100.773 B, 100 mercados (81 PLOT canceled, 1 PLOT open sin red, 16 Byte con `chainStatus=null`, 1 Byte locked, 1 Byte canceled). `closesAt` tiene 0,59–1,75 días de antigüedad.
   - **RPC devnet público** (`rpc.mjs`, las 82 PDAs reales de mercado PLOT del programa `6sj6…3C`, derivadas del `marketIdentity` del feed):
     - Un `getMultipleAccountsInfo` finalized trae los 82 en 365 / 372 / 372 / 373 ms (4 corridas) y encuentra 81 cuentas, todas `state=3`.
     - 82 `getAccountInfo` finalized en paralelo: 9.803 ms, con 43 de 82 fallidos por 429 y reintentos de 4 s de web3.js.
     - 1 `getAccountInfo` tarda 419 ms y 10 en paralelo 405 ms: el round trip ronda 350–420 ms, y el lote cuesta lo mismo que una lectura sola.
     - Conclusión: N lecturas individuales pueden multiplicar el costo y caer en límites de tasa, y un lote de 100 cuesta un round trip.
   - **Postgres local** (`sql.mts` con `scripts/with-postgres.sh`, 82 % terminales, mediana de 30):
     - La query actual de `readMarkets` tarda 1,56 ms con 100 filas, 3,11 ms con 1.000 y 14,8 ms con 10.000.
     - La query propuesta, con `JOIN` a la foto y ventana, tarda 1,51 / 3,94 / 13,4 ms.
     - `?ids=` con 20 ids tarda ~1,5–1,7 ms en todos los tamaños.
     - Las 100 queries `binding` de hoy con pool 5 tardan 12–20 ms locales.
     - Conclusión: la base no explica los segundos. Una query por request entra con holgura en 300 ms.
   - **Sin medir:** la API de Byte, que necesita la key del partner, y la espera de pool en producción. Sea cual sea su peso, el diseño saca ambas cosas del request.
   - **Meta de 300 ms:** hoy el TTFB con la caché caliente es ~170 ms y el request nuevo equivale a ese camino más ≤ 15 ms de SQL. Es alcanzable. Se confirma en la PR midiendo contra plot.cash.
2. **Forma A (foto persistida, un solo escritor en el worker).** Motivo: tabla comparativa de arriba y skill `architect` (un dueño por estado). API y worker solo comparten Postgres (`Dockerfile`, `deploy/plot-deploy.sh:41-65`).
3. **Tabla nueva en vez de columnas en `plot_twitch_markets`.** La fila del mercado es del lifecycle, y una tabla aparte evita escribir cada segundo en las filas calientes que el lifecycle bloquea. Además el código anterior no la lee (mismo patrón que `migrations/022-plot-byte-incentives.sql`), y el rollback la deja inerte.
4. **Qué cuenta como terminal liquidado: `resolved` o `canceled` en la red, para PLOT y Byte**, como lo define el ticket. Para PLOT, el programa no vuelve a tocar `state`, `winner` ni `totals` (`lib.rs:183-253`). Para Byte, el sistema ya trata `resolved`/`invalid` como final: `reconcileTwitchMarket` escribe `chain_settled_at` y empieza el pago (`twitch.ts:96-101`). La foto no exige más que el lifecycle.
5. **El lote de PLOT** va en `SolanaPlotAdapter.marketViews(refs)`: un `assertConfigForRead`, el `binding` de cada uno y un `many(addresses)` (ya en tandas de 100), igual que `account()` (`solana.ts:130-135`). El parseo de `marketView` se extrae a un helper compartido para que el single y el lote no diverjan. Clasificación:
   - `many()` o la config lanzan por transporte: todos `unavailable`.
   - Config que no coincide: todos `invalid`.
   - Cuenta nula: `absent`.
   - Layout, mapping o fees inválidos: `invalid` de ese mercado.
6. **Byte, `marketViews`** = `Promise.all` del `marketView` arreglado: una sola lectura de fila. La fase se calcula del `bound.market` con una función pura extraída de `lifecycle.read`, en vez de volver a llamar a `lifecycle.read`. Byte no tiene endpoint de lote. Clasificación:
   - `ByteError('ambiguous')`: `unavailable`.
   - `rejected`/`mismatch` (incluye config pausada): `invalid`.
   - Sin `provider_market_id`: `absent`.
7. **Fuente caída: última foto, sin límite de antigüedad (Q2). Dato contradictorio: sin red.** Se mantiene la regla de `read.ts:14-15` (error del provider → `chain=null`) para lo que la red respondió y no valida. Solo "no respondió" conserva el dato anterior, como pide el ticket, por el tiempo que dure la caída. No se infiere nada: el refresher nunca escribe un estado que la red no haya dado.
8. **Frescura:**
   - El refresher hace una pausa de 1 s entre ciclos. `loop()` gana un parámetro `pauseMs`; por defecto sigue en 5000 para los demás loops.
   - La caché HTTP baja de 3 s a 1 s, solo para absorber ráfagas.
   - Peor caso para un cambio de la base: ≤ 1 s. Para uno de red: ≤ 1 s de pausa, más la lectura (~0,4 s), más 1 s de caché.
   - Esto cumple "≤ 3 s después de que el servidor los conoce" y es mejor que hoy, donde eran 3 s de caché más 2–5 s de lectura.
9. **El costo en red baja respecto de hoy.**
   - PLOT: 1 RPC por segundo, más la config cada 60 s.
   - Byte: 1 `partner.market` por mercado Byte vivo cada ~3 s (caché del partner client).
   - Hoy, cada request frío hace 100 lecturas.
10. **Criterio del feed basado en `chain_settled_at`** (columna del lifecycle, solo se lee, con índice parcial existente). "Vivo" significa que el lifecycle todavía trabaja en ese mercado, así que un mercado sin liquidar nunca desaparece del feed. Solo cae un mercado liquidado que cerró hace más de 2 h (Q1).
11. **"My bets" con `?ids=`.** No cambia la forma de la respuesta, solo agrega un parámetro. Son datos públicos que hoy ya salen en la lista, así que no hay tema de permisos. La validación (regex, máx. 100) se hace con zod, como `plotBroadcaster`.
12. **El lane de Byte se lee siempre que existe.** Hoy el feed de producción siempre trae mercados Byte (18 de 100), así que en la práctica ya se lee en cada refresh. Mantenerlo atado al feed haría desaparecer las apuestas Byte de "My bets" cuando ya no haya mercados Byte recientes. `/account` del servidor no cambia.
13. **El worker de chat** usa `readMarkets(…, {kind:'broadcaster', id})` y mantiene su filtro de hoy (`chainStatus==='open' && closesAt>now`). Ya no lee la red.
14. **Pool, índices y límite:** sin cambios. Con 10.000 filas la query tarda 15 ms sin índice nuevo. `LIMIT 100` queda como tope de seguridad.
15. **Dev y E2E:**
    - Sin worker, el feed muestra los mercados sin datos de red, que es el comportamiento seguro. `scripts/dev-cloud-devnet.mjs` solo levanta el API: hay que documentar que hace falta `tsx src/cloud/worker.ts` para ver pozos.
    - El E2E siembra `plot_market_views` por SQL, porque el server de E2E no corre el worker.
16. **Deploy y rollback:**
    - API y worker se despliegan juntos (`plot-deploy.sh:65`). Hasta el primer ciclo del refresher (~1–2 s tras el arranque del worker), los mercados sin foto salen sin red: estado seguro, no se puede apostar en ellos un par de segundos.
    - El rollback ignora la tabla. Al volver a desplegar, las fotos no finales se pisan en el primer ciclo y las finales siguen siendo válidas.

## Design Questions

Ninguna abierta.

## Resolved Design Questions

### Q1 · Ventana de terminados en el feed por defecto → **b. 2 h** (respuesta de ram4-dev, 2026-12-06)
- Rationale: el feed muestra lo vivo y los resultados del stream en curso; corta el historial del día. Hoy serían 18 mercados / 18,5 KB.
- Patrón: scope `feed` = `market.chain_settled_at IS NULL OR market.closes_at > now() - interval '2 hours'`, `ORDER BY` de hoy, `LIMIT 100`. "My bets" sigue con `?ids=`.
- Descartadas: 24 h (resultados del día), solo vivos (overlay sin resultados), últimos 20 (resultados viejos posibles).

### Q2 · Envejecimiento de la foto de un mercado vivo → **a. Sin límite** (respuesta de ram4-dev, 2026-12-06)
- Rationale: literal del ticket; el feed sirve siempre el último dato que la red dio. No se agrega `observedAt` a la respuesta ni cambia la UI.
- Patrón: `readMarkets` usa `view` sin chequear `observed_at` (se conserva la columna para diagnóstico). La regla "dato que no valida → sin red" sigue igual.
- Descartadas: 60 s y luego sin red (vuelve no apostable un mercado vivo ante caídas > 1 min), sin límite + "hace X" (cambio de UI/copy).

<details><summary>Texto original de las preguntas</summary>


### Q1 · Ventana de terminados en el feed por defecto
El feed trae siempre los mercados vivos (`chain_settled_at IS NULL`). ¿Cuánto tiempo siguen apareciendo los liquidados? Afecta lo que ve el overlay del stream (los resultados recientes) y el tamaño del payload. "My bets" no depende de esta respuesta, porque usa `?ids=`. Con los datos de hoy en producción:

| Opción | Mercados | Payload sin comprimir |
|---|---|---|
| a. Terminados con `closes_at` en las últimas 24 h | 47 | 47,9 KB |
| b. Terminados en las últimas 2 h | 18 | 18,5 KB |
| c. Solo vivos (cero terminados) | 18 | 18,5 KB |
| d. Últimos N terminados (N=20), sin importar la edad | — | — |

- a. El overlay muestra los resultados del día.
- b. Solo los resultados del stream en curso.
- c. El overlay deja de mostrar resultados.
- d. Tamaño acotado, pero los resultados pueden ser viejos si no hubo actividad.

**Recommendation:** a (24 h). Conserva los resultados recientes en el overlay y en la tarjeta de resolución, corta la cola de días viejos, y el payload queda acotado por la actividad de un día, no por el historial. Trade-off: en un día con mucha actividad el payload crece hasta el `LIMIT 100`.

### Q2 · Cuánto puede envejecer la foto de un mercado vivo si la fuente o el worker caen
El ticket pide "el último dato" cuando la red no responde. Pero si el worker muere, la foto de un mercado abierto queda congelada: pozos viejos y "open" después de que la red lo bloqueó. Lo que muestra el feed decide si un viewer apuesta. La red rechaza apuestas en un mercado bloqueado, así que no se pierde dinero por estado, pero sí se apuesta con pozos o cuotas desactualizados.
- a. Último dato sin límite, literal del ticket. Simple, pero puede mostrar pozos de hace horas como actuales.
- b. Último dato hasta T = 60 s (`observed_at`). Pasado ese tiempo, los campos de red salen en `null` y el mercado se ve como hoy cuando falla la red (no apostable). Lo terminal (`final`) nunca vence.
- c. Último dato sin límite, más un campo aditivo `observedAt` en la respuesta, y la tarjeta muestra "actualizado hace X". Requiere cambio de UI y de copy.

**Recommendation:** b con T = 60 s. Tolera caídas cortas (60 ciclos del refresher) sin mostrar datos de red que pueden estar muy viejos, y no cambia la UI. Trade-off: si el RPC cae más de un minuto, los mercados vivos dejan de ser apostables en el feed hasta que vuelva, que es lo mismo que pasa hoy cuando falla la red.


</details>

## Patterns to follow

### 1. Loop con lease en el worker (`src/cloud/worker.ts:21-31`)
Actual:
```ts
async function loop(name:string,work:(canRun:()=>Promise<boolean>)=>Promise<void>){
 while(!stopping){ /* lease 30 s, renew cada 8 s */ …
  if(!stopping)await delay(5000);
 }
```
Propuesto:
```ts
async function loop(name:string,work:(canRun:()=>Promise<boolean>)=>Promise<void>,pauseMs=5000){ … if(!stopping)await delay(pauseMs); }
const refreshViews=marketViewRefresher(database,providers); // una instancia: recuerda las lecturas en vuelo
loop('market-view-worker',canRun=>refreshViews(canRun),1000),
loop('twitch-chat-worker',canRun=>bot.sync(async channel=>{
  const markets=await readMarkets(database,providers,{kind:'broadcaster',id:channel}); /* mismo filtro de hoy */ },canRun)),
```

### 2. Lectura por lote como en `account()` (`src/cloud/plot/solana.ts:130-135`, `:92`)
Actual (`marketView`, una cuenta por llamada):
```ts
return this.parseMarket(binding,await this.transport.account(a.market(binding.identity)));
```
Propuesto:
```ts
async marketViews(refs:MarketReference[]):Promise<MarketViewRead[]>{
 try{await this.assertConfigForRead();}catch(e){return refs.map(()=>({status:isConfigMismatch(e)?'invalid':'unavailable'}));}
 const bindings=await Promise.all(refs.map(r=>this.config.binding(r.broadcaster,r.prediction).catch(()=>null)));
 let accounts;try{accounts=await this.many(bindings.map((b,i)=>a.market(b?.identity??twitchMarketHash(refs[i].broadcaster,refs[i].prediction))));}
 catch{return refs.map(()=>({status:'unavailable'}));}
 return accounts.map((account,i)=>!bindings[i]?{status:'invalid'}:!account?{status:'absent'}:tryView(()=>this.viewOf(this.parseMarket(bindings[i]!,account))));
}
```

### 3. "Lo liquidado no se vuelve a leer" (`src/cloud/plot/twitch.ts:127-128`)
Actual:
```ts
// Settled markets are never read again: the cycle costs the live markets, not the whole history.
const {rows}=await pool.query('SELECT * FROM plot_private.plot_twitch_markets WHERE namespace=$1 AND chain_settled_at IS NULL ORDER BY closes_at',[namespace]);
```
Propuesto (refresher):
```sql
SELECT market.broadcaster,market.prediction,market.provider_id,market.chain_settled_at
FROM plot_private.plot_twitch_markets market
LEFT JOIN plot_private.plot_market_views view USING(namespace,broadcaster,prediction)
WHERE market.namespace=$1 AND view.final IS NOT TRUE
```

### 4. Fuente que falla no rompe el feed (`src/markets/read.ts:14-15`)
Actual:
```ts
// A retired or unavailable provider must not break the feed: its markets are listed without chain data.
try{provider=providers.get(row.provider_id);const candidate=await provider.marketView(row.broadcaster,row.prediction);…}catch{chain=null;}
```
Propuesto (sin red; la misma validación de opciones sobre la foto):
```ts
const provider=tryGet(providers,row.provider_id);            // retirado → null, como hoy
const candidate=row.view ? row.view as MarketView : null;   // sin chequeo de observed_at (Q2)
const chain=candidate&&sameOptions(candidate,row.outcomes)?candidate:null;
```

### 5. Migración compatible hacia atrás (`migrations/022-plot-byte-incentives.sql:3`, `013-plot-chain-settled.sql`)
```sql
-- A new table: older code never reads it.
CREATE TABLE IF NOT EXISTS plot_private.plot_market_views (…);
REVOKE ALL ON plot_private.plot_market_views FROM PUBLIC;
```

### 6. Caché HTTP con dedupe (`src/cloud/provider-router.ts:17-18`)
Actual: clave `filter??''`, TTL 3000, borra ante error.
Propuesto: clave `scope` serializada (`feed` | `b:<id>` | `ids:<ids ordenados>`), TTL 1000, mismo dedupe de la `Promise`, mismo tope de 100 claves.

### 7. Tests de lote con transport falso (`tests/plot-solana.test.ts:28-45`, `tests/fixtures/byte-transport.ts`)
- Reusar el `Map<PublicKey,AccountInfo>` y el transport con y sin `accounts` para afirmar que `marketViews` hace una sola llamada a `accounts` para N mercados.
- `failNext` de `byteFixture()` para los casos `unavailable` e `invalid`.
- Reloj inyectado (`h.later()`) para `locked` de Byte.
