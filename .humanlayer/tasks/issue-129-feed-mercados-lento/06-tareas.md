---
task: issue-129-feed-mercados-lento
type: tareas
fuentes: 04-spec-funcional.md, 05-spec-tecnica.md
---

# Tareas #129

## Acoplamiento y orden
- **Grupo S (servidor): T-1 → T-2 → T-3 → T-4 → T-5 → T-6 → T-7.** Lo hace un solo implementador, en ese orden, por estas razones:
  - T-2 crea la interfaz `marketViews`, que implementa T-3 y consume T-4.
  - T-1 crea la tabla que escribe T-4 y lee T-5.
  - T-5 crea `MarketScope` y `chatMarkets`, que usan T-6 y T-7.
  - T-7 cablea el refresher de T-4.

  `npm run typecheck` recién pasa al cerrar T-3. Antes, verificar solo con los tests del archivo de cada tarea.
- **Grupo C (cliente): T-8 → T-9.** Lo hace un solo implementador: T-8 cambia `PlotReadPort`, que usa T-9. Se puede hacer en paralelo con el grupo S, porque el contrato HTTP está fijo en la spec técnica §3.7 y los tests del cliente usan un fetch falso. Si el grupo S necesitara cambiar §3.7, tiene que avisar antes.
- **T-10 (E2E y medición)** depende de S y de C.

Verificación común al cierre de cada grupo: `npm run typecheck && npm run lint && bash scripts/with-postgres.sh npm test`.

---

### T-1 · Migración de la foto
- **Archivos:** `migrations/024-plot-market-views.sql` (nuevo), `tests/plot-market-views-migration.test.ts` (nuevo).
- **Qué hace:** crea `plot_private.plot_market_views` exactamente como dice la spec técnica §2.
- **Estado que escribe:** el esquema de la tabla.
- **Tests:** `plot-market-views-migration.test.ts`:
  - `database.migrate()` dos veces sin error.
  - La tabla existe con PK `(namespace,broadcaster,prediction)`.
  - La query actual de `readMarkets`, copiada literal al test, corre igual con la tabla presente.
- **CA:** CA-16.
- **Verificación:** `bash scripts/with-postgres.sh npx tsx --test tests/plot-market-views-migration.test.ts`
- **Depende de:** nada.

### T-2 · Contrato `marketViews` y lote de PLOT
- **Archivos:** `src/markets/provider.ts`, `src/cloud/plot/solana.ts`, `src/markets/solana-provider.ts`, `tests/fixtures/provider.ts`, `tests/plot-solana.test.ts`.
- **Qué hace:**
  - Agrega `MarketViewRead` y `marketViews` (§3.1).
  - Extrae `viewOf` e implementa `SolanaPlotAdapter.marketViews` con la clasificación de §3.2.
  - Lo expone en el provider PLOT.
  - Deriva `marketViews` en la fixture (§3.4).
- **Estado que escribe:** ninguno (solo lectura de red).
- **Tests** (en `plot-solana.test.ts`, reusando el `Map` de cuentas y el transport con `accounts`):
  - 3 mercados → `batches` tiene una sola llamada con 3 direcciones, `view` correcto, y la config se lee aparte una sola vez.
  - Cuenta faltante → `absent`.
  - Fees inválidas (`10001` en 442) → `invalid` solo de ese mercado.
  - Config que no coincide → todos `invalid`.
  - `accounts` que lanza → todos `unavailable`.
  - Binding que rechaza → `unavailable`.
  - Binding con identity distinta → `invalid`.
  - `marketView` individual devuelve lo mismo que hoy (la aserción existente).
- **CA:** CA-4, CA-10, CA-11.
- **Verificación:** `bash scripts/with-postgres.sh npx tsx --test tests/plot-solana.test.ts`
- **Depende de:** nada. **Acoplada** con T-3 y T-4.

### T-3 · Byte: una lectura de fila y `marketViews`
- **Archivos:** `src/markets/byte/lifecycle.ts`, `src/markets/byte-provider.ts`, `tests/byte-market-views.test.ts` (nuevo).
- **Qué hace:**
  - Agrega `bytePhase` y hace que `lifecycle.read` la use.
  - Arregla `marketView`: un solo binding, sin `lifecycle.read`, y mismatch como `ByteError`.
  - Implementa `marketViews` en tandas de 10, con la clasificación de §3.3.
- **Estado que escribe:** ninguno.
- **Tests** (en `byte-market-views.test.ts`, con `byteFixture()` y el harness de `tests/byte-provider-account.test.ts` como ejemplo):
  - `marketView` hace **una** query a `plot_twitch_markets` por mercado (contar con un wrapper de `database.query`).
  - `open` → `locked` con el reloj (`h.later()`); `resolved`, `invalid` → `canceled`.
  - Sin `provider_market_id` → `absent`.
  - `failNext` 5xx o error de red → `unavailable`.
  - 4xx → `invalid`.
  - Pools que no coinciden → `invalid`.
  - `lifecycle.read` sigue devolviendo lo de hoy.
  - Además, `bash scripts/with-postgres.sh npx tsx --test tests/byte-provider-account.test.ts` sigue en verde.
- **CA:** CA-10, CA-11.
- **Verificación:** `bash scripts/with-postgres.sh npx tsx --test tests/byte-market-views.test.ts tests/byte-provider-account.test.ts && npm run typecheck`
- **Depende de:** T-2 (**acoplada**: implementa su interfaz).

### T-4 · Refresher de la foto
- **Archivos:** `src/markets/views.ts` (nuevo), `tests/market-views.test.ts` (nuevo).
- **Qué hace:** `marketViewRefresher` con las reglas de §3.5: candidatos, en vuelo, timeout, `canRun`, upsert, tabla de resultados y log por transición.
- **Estado que escribe:** `plot_private.plot_market_views`. Es el **único escritor**.
- **Tests** (en `market-views.test.ts`, con `withDatabase` y providers falsos con `marketViews` controlable):
  - **Final:** `view` con `canceled` → `final=true`. En el siguiente ciclo, y en una instancia nueva, ese mercado no se pide.
  - **Cambio de red:** `view` con `open` y stake 5, después con `locked` y stake 9 → el segundo ciclo deja `locked`/9.
  - **Fuente caída:** `unavailable`, `marketViews` que rechaza y timeout (`timeoutMs:50`, promesa colgada) no cambian la fila.
  - **En vuelo:** con una promesa colgada, el ciclo siguiente no vuelve a llamar a ese provider y sí al otro.
  - **Invalid:** `invalid` → `view NULL`, `final=false`.
  - **Absent:** liquidado → `final=true`; sin liquidar → `final=false`.
  - **Liquidado no final:** no se pide de nuevo antes de 60 s (mover `observed_at` por SQL).
  - **Provider retirado:** se saltea sin error.
  - **Lease perdido:** `canRun` → `false` no escribe nada.
  - **Un solo lote:** N mercados del mismo provider → una sola llamada a `marketViews`.
- **CA:** CA-3, CA-9, CA-10, CA-11.
- **Verificación:** `bash scripts/with-postgres.sh npx tsx --test tests/market-views.test.ts`
- **Depende de:** T-1, T-2 (**acoplada**: estado de T-1, interfaz de T-2).

### T-5 · Lectura SQL pura con scope
- **Archivos:** `src/markets/read.ts`, `tests/market-read.test.ts` (nuevo), y la adaptación de `tests/byte-factory.test.ts`, `tests/byte-incentive-read.test.ts` y `tests/byte-provider-account.test.ts`.
- **Qué hace:**
  - `MarketScope`, el join a la foto, el filtro por scope y `chatMarkets` (§3.6).
  - Cambio mínimo de los llamadores para que compilen:
    - router: `filter ? {kind:'broadcaster',id:filter} : {kind:'feed'}`;
    - worker: `chatMarkets` en el loop de chat (el resto del worker queda para T-7).
  - Adapta los tests existentes que esperan red: corren `marketViewRefresher(...)()` antes de leer, sin debilitar aserciones.
- **Estado que escribe:** ninguno (lee la foto).
- **Tests** (en `market-read.test.ts`, sembrando por SQL `plot_twitch_markets` y `plot_market_views`):
  - **Sin red:** un provider cuyo `marketView` y `marketViews` lanzan si se llaman → `readMarkets` responde con la foto.
  - **Ventana:** vivo de hace 3 días (entra), liquidado con `closes_at` de hace 1 h (entra), liquidado de hace 3 h (no entra); orden y `LIMIT 100`.
  - **Scopes:** `ids` devuelve el viejo; `broadcaster` igual que hoy.
  - **Validación de opciones:** foto con opciones distintas de `outcomes` → todos los campos de red `null`.
  - **Sin foto o provider retirado:** campos de red `null`, `asset` `null` si está retirado.
  - **Q2:** `observed_at` de hace 1 día con `open` → se sirve igual.
  - **`chatMarkets`:** devuelve solo `open` con `closesAt` futuro, con título por defecto `'Prediction'`.
- **CA:** CA-2, CA-5, CA-11, CA-12, CA-14.
- **Verificación:** `bash scripts/with-postgres.sh npx tsx --test tests/market-read.test.ts tests/byte-factory.test.ts tests/byte-incentive-read.test.ts tests/byte-provider-account.test.ts tests/lol-resolution.test.ts`
- **Depende de:** T-1, T-4 (**acoplada**: lee el estado que escribe T-4 y usa el refresher en tests).

### T-6 · HTTP: `?ids=` y caché de 1 s
- **Archivos:** `src/cloud/provider-router.ts`, `tests/market-feed-http.test.ts` (nuevo).
- **Qué hace:**
  - Valida la query y arma el scope (§3.7).
  - Usa la clave de caché por scope y baja el TTL a 1000 ms.
  - No toca `/account` ni `app.ts`.
- **Estado que escribe:** la caché HTTP en memoria.
- **Tests** (en `market-feed-http.test.ts`, con `cloudApp` y `listen(0)` como en `tests/byte-factory.test.ts`):
  - **Contrato:** feed, `plotBroadcaster` e `ids` → 200 con la forma que acepta `parsePlotMarkets`. Los ids inexistentes se omiten.
  - **Feed vacío:** `{markets:[]}`.
  - **400:** `ids` vacío, 101 ids, id sin `:`, `ids` como array, y `ids` + `plotBroadcaster`.
  - **503:** base caída (pool cerrado).
  - **Sin red:** un provider que lanza si se llama a `marketView` o `marketViews` → 200.
  - **Caché:** un mercado insertado aparece en un GET hecho más de 1 s después y no antes (reloj real con espera de 1100 ms).
- **CA:** CA-2, CA-6, CA-9, CA-13.
- **Verificación:** `bash scripts/with-postgres.sh npx tsx --test tests/market-feed-http.test.ts`
- **Depende de:** T-5 (**acoplada**: usa `MarketScope`).

### T-7 · Worker: loop del refresher y chat
- **Archivos:** `src/cloud/worker.ts`, `docs/crossmint-integration.md`.
- **Qué hace:**
  - Agrega `pauseMs` a `loop`.
  - Crea una instancia de `marketViewRefresher` y la corre en el loop `market-view-worker` con pausa de 1000 ms.
  - Deja el chat con `chatMarkets` (§3.9) y agrega la nota de dev.
- **Estado que escribe:** el lease `market-view-worker`, y la foto a través de T-4.
- **Tests:** `worker.ts` es un script de arranque sin tests propios. Lo cubren `market-views.test.ts` (T-4) y `chatMarkets` (T-5). Smoke manual: `bash scripts/with-postgres.sh bash -c 'timeout 8 npx tsx src/cloud/worker.ts'` no muestra errores de `market-view-worker` con un provider configurado; si no hay entorno, alcanza con el typecheck.
- **CA:** CA-9, CA-14.
- **Verificación:** `npm run typecheck && npm run lint`
- **Depende de:** T-4, T-5 (**acoplada**).

### T-8 · Cliente de lectura con `ids`
- **Archivos:** `src/plot/plot-read-client.ts`, `tests/plot-read-client.test.ts`.
- **Qué hace:** `PlotReadPort.markets(ids?)` y `PlotHttpReadClient.markets(ids?)` (§3.8).
- **Estado que escribe:** ninguno.
- **Tests:**
  - Sin ids, la URL es la de hoy.
  - Con `['1:plot-a','2:p:b']`, la URL es `…/markets?ids=1%3Aplot-a,2%3Ap%3Ab`.
  - Una lista vacía pide el feed.
  - La respuesta se parsea con `parsePlotMarkets` sin cambios.
- **CA:** CA-7, CA-13.
- **Verificación:** `bash scripts/with-postgres.sh npx tsx --test tests/plot-read-client.test.ts`
- **Depende de:** nada (el contrato está en §3.7). **Acoplada** con T-9.

### T-9 · Controller: extras de "My bets" y lanes siempre
- **Archivos:** `src/plot/client-controller.ts`, `tests/plot-client-extras.test.ts` (nuevo), `tests/byte-client.test.ts`.
- **Qué hace:** agrega `extraMarkets`, el pedido de los `missing` después de las cuentas, la unión en `snapshot().markets` y la lectura de los lanes sin condición (§3.8).
- **Estado que escribe:** `extraMarkets` del controller.
- **Tests** (en `plot-client-extras.test.ts`, con el fetch falso de `tests/byte-client.test.ts` como ejemplo):
  - **Extra final:** una posición en un mercado fuera del feed → un GET `?ids=` → `snapshot.markets` lo incluye. Un segundo `refresh` no lo vuelve a pedir si es `resolved`, y sí si su `chainStatus` es `null`.
  - **`?ids=` falla:** 500 o error de red → `refresh` resuelve con el resto, y en el próximo se reintenta.
  - **Sin duplicados:** un mercado que está en el feed no se pide.
  - **Cambio de wallet:** vacía los extras.
  - **Lane de Byte:** sin mercados Byte en el feed se lee igual (`/account?providerId=byte-usdc-devnet`).
  - En `byte-client.test.ts`, el test "PLOT markets keep the default managed intents path and skip the Byte account" pasa a afirmar que la cuenta de Byte **sí** se lee. La aserción del path de intents se mantiene.
- **CA:** CA-7, CA-8, CA-15.
- **Verificación:** `bash scripts/with-postgres.sh npx tsx --test tests/plot-client-extras.test.ts tests/byte-client.test.ts tests/byte-incentive-client.test.ts tests/byte-phantom-client.test.ts`
- **Depende de:** T-8 (**acoplada**).

### T-10 · E2E del feed y medición
- **Archivos:** `tests/market-feed.e2e.ts` (nuevo), cuerpo de la PR.
- **Qué hace:** dos tests y la medición de §6.
  1. **"el feed sale de la foto"** (patrón de `tests/lol-operator.e2e.ts`: `withDatabase`, `cloudApp` con `PLOT_SERVE_WEB:'true'` y `listen(0)`, y `test.skip(!testDatabaseUrl)`):
     - Siembra 100 mercados: 82 liquidados `canceled` con `closes_at` de hace 1 día, 1 liquidado `resolved` de hace 30 min y 17 vivos.
     - Corre `marketViewRefresher(database,providers)()` con un provider fixture (config PLOT de `scripts/e2e-server.ts`, id `solana-devnet`) cuyo `marketViews` cuenta llamadas.
     - Afirma:
       - el feed trae 18 mercados y ningún viejo;
       - `?ids=` trae uno viejo con `chainStatus:'canceled'`;
       - cero llamadas a `marketView` y `marketViews` durante los GET;
       - el p95 de 20 GET con 1100 ms entre pedidos es menor a 300 ms, y se imprime el valor.
     - Después, con el provider en `unavailable`, corre un ciclo y comprueba que el feed sigue mostrando los stakes de antes.
     - Abre `/app` a 360 y 320 px: la tarjeta de un vivo está visible con su pozo, no hay scroll horizontal, y hay capturas.
  2. **"My bets muestra el resultado de un mercado fuera del feed"** (patrón de `tests/market-games.e2e.ts`: harness y `page.route`):
     - El feed no trae el mercado viejo.
     - `?ids=` lo devuelve `resolved`, con `winnerId`.
     - `/account` trae la posición.
     - Afirma:
       - "My bets" muestra la tarjeta con el ganador, el perdedor y el resultado personal, con unidades;
       - hay un solo request `?ids=` después de dos polls (esperar el segundo poll de 10 s, con timeout de 25 s);
       - el mercado no aparece en "Active";
       - a 360 y 320 px no hay scroll horizontal y los botones de las pestañas miden ≥ 44 px.
  - Cuerpo de la PR:
    - la sección "Perfil" y la medición de CI (§6.1 y §6.2);
    - los pasos manuales de despliegue: "ninguno";
    - cuando termine el deploy, el comentario con la medición de producción (§6.3).
- **Estado que escribe:** ninguno (datos de test por namespace).
- **CA:** CA-1, CA-5, CA-7, CA-10, CA-17.
- **Verificación:** `bash scripts/with-postgres.sh npx playwright test tests/market-feed.e2e.ts` y, al final, `bash scripts/with-postgres.sh npx playwright test`.
- **Depende de:** T-1 a T-9.

## CA → tarea
| CA | Tareas |
|---|---|
| CA-1 | T-10 (lo habilitan T-5 y T-6) |
| CA-2 | T-5, T-6 |
| CA-3 | T-4 |
| CA-4 | T-2 |
| CA-5 | T-5, T-10 |
| CA-6 | T-6 |
| CA-7 | T-8, T-9, T-10 |
| CA-8 | T-9 |
| CA-9 | T-4, T-6, T-7 |
| CA-10 | T-2, T-3, T-4, T-10 |
| CA-11 | T-2, T-3, T-4, T-5 |
| CA-12 | T-5 |
| CA-13 | T-6, T-8 |
| CA-14 | T-5, T-7 |
| CA-15 | T-9 |
| CA-16 | T-1 |
| CA-17 | T-10 |
