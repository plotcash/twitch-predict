---
task: issue-135-apuesta-confirmada
type: tareas
fuentes: 04-spec-funcional.md, 05-spec-tecnica.md
---

# Tareas · reflejar la apuesta y el pozo en `confirmed`

Cada tarea cita las secciones de las specs que necesita. Verificación común al cerrar cada tarea: `npm run typecheck && npm run lint && npm run build`, más los tests indicados. Prohibido: `npm run test:live` y tocar `.github/workflows/`.

## Grupos de acoplamiento (mismo implementador)

| Grupo | Tareas | Por qué |
|---|---|---|
| **A** | T1 → T3 → T5 → T6 | T1 y T3 escriben `tests/bet-reflection.e2e.ts`. T3 y T6 escriben `src/plot/client-controller.ts` y `src/ui/plot-market-panel.tsx`. T6 consume la ruta `GET /markets/stream` y el formato de evento que crea T5. |
| B | T2 | Solo servidor de intents y su migración. |
| C | T4 | Solo lecturas de vistas del feed. |
| D | T7 | Solo sesión (`plotTransport`, `mobile-app.tsx`). |
| E | T8 | Script aislado. |
| F | T9 | Solo presupuesto y doc. Depende del resultado de T6 y T7, pero no comparte archivos ni interfaces. |

Los grupos B–F pueden ir en paralelo con A. Orden sugerido para un solo implementador: T1, T2, T3, T4, T5, T6, T7, T8, T9.

---

## T1 · Medición base: E2E de reflejo que hoy falla (grupo A)

- **Specs:** 04 CA-1 · 05 §6 (fila CA-1) · 03 decisión 18.
- **Archivos:**
  - `tests/fixtures/plot-market-harness.tsx`: en `fakeClient.executeInstructions`, justo antes de `return {hash:…}`, `(window as unknown as {plotTestSignedAt:number}).plotTestSignedAt=performance.now();`.
  - `tests/bet-reflection.e2e.ts` (nuevo), con el patrón de `tests/plot-market-onchain.e2e.ts` (bundle esbuild del harness y `page.route('**/api/plot/v1/**')`). La API falsa:
    - `/markets` → un mercado abierto `Will it rain?` con opciones Yes (`stake:'300'`) y No (`stake:'200'`);
    - `/markets/stream` → `route.abort()`;
    - `/account` → `{balance:'3000', readStatus:'finalized', positions:[]}` (más `laneAccount` como en el test de referencia);
    - `/managed-intents` → la instrucción, igual que en el test de referencia, con `amount:100n`;
    - `/submit` → espera 400 ms y responde `{status:'submitted'}`;
    - `/reconcile` → retenido con una promesa que no se suelta durante la medición.
- **El test** `reflects a confirmed managed bet within 2 s` (viewport 360×800):
  - instala un `MutationObserver` que guarda `window.plotReflectedAt=performance.now()` cuando la card `.phone-market` de `Will it rain?` contiene a la vez `you bet 100 PLOT`, `Confirming` y `600 PLOT at stake`;
  - apuesta 100 en Yes (`PLOT to bet`, `Confirm bet`) y espera con `expect.poll(...,{timeout:10_000})` a que `plotReflectedAt` exista;
  - afirma `plotReflectedAt - plotTestSignedAt <= 2000` y lo registra con `test.info().annotations.push({type:'reflection-ms',description:String(ms)})`.
- **Medición base:** el test se marca con `test.fail()` y el comentario `// Línea de base #135: hoy la card no refleja una apuesta confirmada sin finalizar. T3 quita test.fail().`. Anotá en `07-progreso.md` el resultado observado ("sin reflejo en 10 s con la finalización retenida").
- **Estado que escribe:** ninguno de producción.
- **CA:** CA-1 (medición).
- **Verificación:** `bash scripts/with-postgres.sh npx playwright test tests/bet-reflection.e2e.ts` pasa como fallo esperado (`expected to fail`). Commit propio antes de cualquier cambio de producción.
- **Depende de:** nada.

## T2 · Submit en paralelo, blockhash y `failed` para confirmadas que no entran (grupo B)

- **Specs:** 04 CA-5, CA-6 · 05 §2.5, §3, §4 (invariantes 5 y 6), §6 filas CA-5 y CA-6.
- **Archivos:** `migrations/028-plot-managed-intents-blockhash.sql` (nuevo), `src/cloud/plot/managed-intents.ts` (`submit`, `reconcile`, `initializeManagedIntents`), `tests/plot-managed-finality.test.ts` (nuevo; patrón y `devnet()` falso de `tests/plot-managed-warm.test.ts:14-29`, con `isBlockhashValid` y `getSignatureStatuses` agregados; `test.skip` sin `PLOT_TEST_DATABASE_URL`).
- **Estado que escribe:** columna `plot_managed_intents.recent_blockhash`; transición `submitted → failed` en reconcile.
- **Tests:**
  - (a) paralelo: `getTransaction(finalized)` se queda colgado hasta que se llamó a la `confirmed`;
  - (b) mapeo `confirmed`/`submitted` y error sin transacción;
  - (c) la verificación rechaza otra instrucción;
  - (d) `recent_blockhash` guardado;
  - (e) los cuatro casos de reconcile de CA-5;
  - (f) `initializeManagedIntents` dos veces es idempotente, la columna es nullable y un `INSERT` sin la columna (como el código anterior) funciona.
  - Los existentes `tests/plot-managed-warm.test.ts`, `plot-managed-actions.test.ts`, `plot-managed-rollback.test.ts`, `byte-bet-intents.test.ts` y `byte-provider-account.test.ts` pasan sin cambios, salvo agregar los dos métodos a sus fakes si hace falta.
- **CA:** CA-5, CA-6.
- **Verificación:** `bash scripts/with-postgres.sh npx tsx --test tests/plot-managed-finality.test.ts tests/plot-managed-warm.test.ts tests/plot-managed-actions.test.ts tests/plot-managed-rollback.test.ts tests/byte-bet-intents.test.ts tests/byte-provider-account.test.ts`.
- **Depende de:** nada.

## T3 · Overlay de la apuesta propia y textos `Confirming` (grupo A)

- **Specs:** 04 CA-1 a CA-4, CA-7, CA-8, CA-9, CA-16, CA-17 · 05 §1, §2.1–§2.4, §4 (invariantes 1–3), §6 filas correspondientes.
- **Archivos:**
  - estado e interfaces: `src/plot/plot-intent-client.ts` (`ShownBet`, `IntentState.shown`, `PlotIntentController.start(…, shown?)` ignorado), `src/plot/managed-wallet.ts` (`ManagedIntentClient.start` guarda `shown`), `src/markets/client.ts` (`ServiceIntentClient.start(…, shown?)` ignorado), `src/plot/pending-bet.ts` (nuevo), `src/plot/client-controller.ts` (`preparePrediction`, `startIntent` y `snapshot`, sin `applyMarkets`);
  - UI: `src/ui/components/plot-market-card.tsx`, `src/ui/components/plot-resolution-card.tsx`, `src/ui/plot-market-panel.tsx` (solo `chosenPending`), `public/mobile-app.css`;
  - tests: `tests/pending-bet.test.ts` (nuevo), `tests/plot-managed-actions.test.ts`, `tests/plot-intent-client.test.ts`, `tests/bet-reflection.e2e.ts`.
- **Estado que escribe:** `IntentState.shown` persistido en `plot.managed.intent.v1.<scope>`; snapshot del controller con overlay.
- **Tests:**
  - `tests/bet-reflection.e2e.ts`:
    - quitar `test.fail()` de CA-1;
    - agregar a ese test los chequeos de CA-2 (card y My bets) y CA-3 (botones deshabilitados, `Confirming your bet: 100 PLOT on Yes…`, sin `/claim/i`), y el final de CA-2: soltar `/reconcile` con `confirmed`, `/account` con la posición de 100 → sin `Confirming`, con `you bet 100 PLOT` y `600 PLOT at stake`;
    - test nuevo de CA-4 (`/reconcile` → `failed`);
    - test nuevo de CA-8 (recarga con `/reconcile` retenido);
    - CA-17: los tests de CA-1 y CA-2 en bucle `[{width:360,height:800},{width:320,height:740}]` con `fits` y capturas `test-results/issue/bet-confirming-<w>.png` y `test-results/issue/my-bets-confirming-<w>.png`.
  - Unit (`tests/pending-bet.test.ts`): reglas 1–6 de 05 §2.2, CA-7 y CA-9.
  - `tests/plot-managed-actions.test.ts`: `shown` sobrevive a los stages y a una instancia nueva.
  - `tests/plot-intent-client.test.ts`: Phantom no guarda `shown`.
- **CA:** CA-1, CA-2, CA-3, CA-4, CA-7, CA-8, CA-9, CA-16, CA-17.
- **Verificación:**
  - `bash scripts/with-postgres.sh npx tsx --test tests/pending-bet.test.ts tests/plot-managed-actions.test.ts tests/plot-intent-client.test.ts`;
  - `bash scripts/with-postgres.sh npx playwright test tests/bet-reflection.e2e.ts tests/plot-market-onchain.e2e.ts tests/resolution.e2e.ts tests/byte-usdc-bet.e2e.ts tests/managed-app.e2e.ts`;
  - revisar a ojo las capturas de 360 y 320.
- **Depende de:** T1.

## T4 · Pozos del feed en `confirmed` para mercados no liquidados (grupo C)

- **Specs:** 04 CA-10 (parte servidor), CA-12 · 05 §2.6, §4 (invariante 4), §6 fila CA-12.
- **Archivos:** `src/cloud/plot/solana.ts` (`finalizedRpcTransport.accounts`, `many`, `marketViews`, tipo `PlotSolanaTransport.accounts`), `src/markets/provider.ts`, `src/markets/solana-provider.ts`, `src/markets/byte-provider.ts` (firma), `src/markets/views.ts`, `tests/market-views.test.ts`, `tests/plot-solana.test.ts`.
- **Estado que escribe:** `plot_market_views.view` con lecturas `confirmed` para candidatos sin `chain_settled_at`; `final` solo desde lecturas `finalized`.
- **Tests:**
  - `market-views.test.ts`: proveedor falso que registra `o.commitment` por llamada. Un candidato sin liquidar recibe `confirmed` y queda `final=false` aunque devuelva `resolved`; uno liquidado recibe `finalized` y queda `final=true`; las dos llamadas tienen `inFlight` separados.
  - `plot-solana.test.ts`: `finalizedRpcTransport` con conexión falsa pasa el commitment a `getMultipleAccountsInfo`, y `marketViews(refs,'confirmed')` lo usa.
  - Los existentes (`tests/account-read-bounded.test.ts`, `market-read.test.ts`) pasan sin cambios.
- **CA:** CA-12, CA-10 (pozo `confirmed` en la vista).
- **Verificación:** `bash scripts/with-postgres.sh npx tsx --test tests/market-views.test.ts tests/plot-solana.test.ts tests/account-read-bounded.test.ts tests/market-read.test.ts`, más `bash scripts/with-postgres.sh npx playwright test tests/market-feed.e2e.ts`.
- **Depende de:** nada.

## T5 · Hub SSE y `GET /api/plot/v1/markets/stream` (grupo A)

- **Specs:** 04 CA-10 · 05 §1 (límite 2), §2.7, §4 (invariante 7), §6 fila CA-10 (unit).
- **Archivos:** `src/cloud/market-stream.ts` (nuevo), `src/cloud/provider-router.ts`, `tests/market-stream.test.ts` (nuevo).
- **Estado que escribe:** estado en memoria del hub (clientes por clave, último cuerpo); la caché de 1 s de `cachedMarkets`.
- **Tests (`tests/market-stream.test.ts`):**
  - hub con `t.mock.timers`: evento inicial con `last`; lectura inmediata sin `last`; emite solo si cambió el cuerpo; heartbeat `: ping` a los 25 s; sin ticks ni lecturas con 0 clientes; cerrar el último borra la clave; `open` devuelve `null` en el tope; un `read()` que falla no emite;
  - ruta con `withServer` (`tests/fixtures/http.ts`) y `cloudApp` sobre Postgres de test: `Content-Type: text/event-stream`, primer evento `event: markets` con `data` igual al JSON de `GET /markets`, `400` con query inválida, `429` con `max` chico (inyectable o con `MAX_MARKET_STREAMS` mockeado).
- **CA:** CA-10 (servidor).
- **Verificación:** `bash scripts/with-postgres.sh npx tsx --test tests/market-stream.test.ts`, más `bash scripts/with-postgres.sh npx playwright test tests/market-feed.e2e.ts` (el `GET` no cambió).
- **Depende de:** nada. T6 usa su interfaz.

## T6 · Cliente del stream, panel, overlay del streamer y harness de requests (grupo A)

- **Specs:** 04 CA-10, CA-11, CA-13, CA-14 · 05 §2.3 (`applyMarkets`, `refresh(Infinity)`), §2.8, §6 filas CA-10, CA-11, CA-13, CA-14.
- **Archivos:**
  - `src/ui/lib/subscribe-markets.ts` (nuevo), `src/plot/client-controller.ts` (`applyMarkets`), `src/ui/plot-market-panel.tsx` (efecto `subscribeMarkets` y loop de cuenta `refresh(first?5000:Infinity)` solo con wallet), `src/ui/streamer-app.tsx`;
  - `tests/perf.e2e.ts`: `trackInFlight` ignora `request.resourceType()==='eventsource'` en `request`, `requestfinished` y `requestfailed`;
  - `tests/subscribe-markets.test.ts` (nuevo, EventSource falso y `document` falso como `tests/poll.test.ts`), `tests/market-stream.e2e.ts` (nuevo, patrón `tests/market-feed.e2e.ts`: `cloudApp` propio, fuente falsa con `stakes` variable, `marketViewRefresher` llamado cada 1 s), `tests/streamer-web.e2e.ts`.
- **Estado que escribe:** `marketsCache` / `marketsRead` del controller vía `applyMarkets`; estado de mercados del overlay.
- **Tests:**
  - unit de CA-11;
  - E2E `a pool change reaches an open app within 3 s`: pozo, mercado nuevo y resuelto, cada uno en ≤ 3000 ms, con una sola request a `/markets/stream`;
  - E2E `falls back to polling when the stream is blocked`: ≤ 12 s, sin alerta;
  - `streamer-web.e2e.ts`: CA-13;
  - toda la suite E2E sigue pasando. Los harness con `page.route('**/api/plot/v1/**')` que responden JSON a `/markets/stream` caen al polling por `readyState` 2; si alguno se rompe, se agrega `route.abort()` para `/stream` en ese test.
- **CA:** CA-10, CA-11, CA-13, CA-14 (sin colgarse; el número lo fija T9).
- **Verificación:** `bash scripts/with-postgres.sh npx tsx --test tests/subscribe-markets.test.ts tests/poll.test.ts`; `npm run build && bash scripts/with-postgres.sh npx playwright test` (suite completa, incluidos `perf.e2e.ts`, `market-stream.e2e.ts`, `streamer-web.e2e.ts` y `bet-reflection.e2e.ts`).
- **Depende de:** T5 (interfaz), T3 (mismos archivos).

## T7 · Sesión cada 60 s y ante 401 (grupo D)

- **Specs:** 04 CA-15 · 05 §2.9, §6 fila CA-15.
- **Archivos:** `src/plot/unauthorized.ts` (nuevo), `src/plot/plot-account-client.ts` (`plotTransport`), `src/ui/mobile-app.tsx` (`useSnapshot`), `docs/account-sessions.md`, `tests/unauthorized.test.ts` (nuevo), `tests/session-refresh.e2e.ts` (nuevo; sesión por token como `tests/mobile-responsive.e2e.ts`, `page.route('**/api/account/me')` contando llamadas, `page.clock`).
- **Estado que escribe:** listeners de 401 en memoria; ritmo de `me()`.
- **Tests:**
  - unit: un 401 de `plotTransport` avisa a los listeners, un 500 no, y un listener que tira no corta a los demás;
  - E2E: `me()` a 0 s, ninguno a 10/20/30 s y uno a 60 s;
  - E2E: un 401 de `/api/plot/v1/account` dispara `me()`, que con 401 muestra `Your session ended. Sign in again.`;
  - `tests/session-end.test.ts`, `session-close-others.e2e.ts` y `session-expiry.test.ts` pasan sin cambios.
- **CA:** CA-15.
- **Verificación:** `bash scripts/with-postgres.sh npx tsx --test tests/unauthorized.test.ts tests/session-end.test.ts tests/session-expiry.test.ts`; `bash scripts/with-postgres.sh npx playwright test tests/session-refresh.e2e.ts tests/session-close-others.e2e.ts`.
- **Depende de:** nada.

## T8 · Script de medición de finalidad (grupo E)

- **Specs:** 04 CA-18 · 05 §2.10, §6 fila CA-18.
- **Archivos:** `scripts/measure-finality.ts` (nuevo), `tests/measure-finality.test.ts` (nuevo; patrón `tests/measure-account-read.test.ts`).
- **Estado que escribe:** ninguno.
- **Tests:** conexión falsa con reloj y `sleep` falsos (ver la fila CA-18 de 05 §6). Sin `--rpc`, `exitCode` 1. El script no se corre contra devnet en este entorno.
- **CA:** CA-18.
- **Verificación:** `bash scripts/with-postgres.sh npx tsx --test tests/measure-finality.test.ts`.
- **Depende de:** nada.

## T9 · Bajar el presupuesto de requests (grupo F)

- **Specs:** 04 CA-14 · 05 §6 fila CA-14, §7 (nota de `appSession.requests`).
- **Archivos:** `tests/perf-budget.ts` (`appSessionApiFirst30s` = valor medido, < 15; y `appSession.requests` solo si subió por el stream, con motivo), `docs/performance.md` (presupuesto nuevo y por qué: stream en vez de 6 `GET /markets`/min, `me()` cada 60 s).
- **Estado que escribe:** ninguno de producción.
- **Tests:** `tests/perf.e2e.ts` con el número nuevo. Anotá en `07-progreso.md` el número medido antes y después.
- **CA:** CA-14.
- **Verificación:** `npm run build && bash scripts/with-postgres.sh npx playwright test tests/perf.e2e.ts`.
- **Depende de:** T6 y T7 (el conteo incluye el stream y el ritmo de `me()`).

---

## Cobertura CA → tareas

| CA | Tareas | CA | Tareas |
|---|---|---|---|
| CA-1 | T1, T3 | CA-10 | T4, T5, T6 |
| CA-2 | T3 | CA-11 | T6 |
| CA-3 | T3 | CA-12 | T4 |
| CA-4 | T3 | CA-13 | T6 |
| CA-5 | T2 | CA-14 | T6, T9 |
| CA-6 | T2 | CA-15 | T7 |
| CA-7 | T3 | CA-16 | T3 |
| CA-8 | T3 | CA-17 | T3 |
| CA-9 | T3 | CA-18 | T8 |
