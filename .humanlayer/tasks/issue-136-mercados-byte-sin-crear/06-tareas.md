---
task: issue-136-mercados-byte-sin-crear
type: tareas
fuente: 04-spec-funcional.md, 05-spec-tecnica.md
---
# Tareas: mercados que nunca se crearon en su provider

## Dueños, acoplamiento y orden
| Grupo (un implementador) | Tareas | Por qué van juntas |
|---|---|---|
| **A: fin de vida** | T1 → T2 | T1 escribe el test que T2 hace pasar. T2 es el único escritor de `phase`/`chain_settled_at`/`payouts_settled_at` para `never_created`. |
| **B: feed** | T3 | Lee `plot_market_views`. No escribe estado. |
| **C: alerta Byte** | T4 | Cambia la interfaz `ByteAlert`/`alert` que usan `lifecycle.ts` y `byte-provider.ts`. Ambos archivos quedan en la misma tarea. |
| **D: health** | T5 | Consulta derivada. No escribe estado. |
| **E: consola** | T6 | Función pura de UI. |
| **F: integración** | T7 → T8 | E2E y docs sobre todo lo anterior, después la PR. |

- **Independientes entre sí:** T3, T5 y T6 (no comparten archivos ni estado). Pueden correr en paralelo con el grupo A una vez commiteado T1.
- **Dependencias:**
  - T2, T3, T5 y T6 dependen de T1, que va commiteado aparte y primero, porque es un bug.
  - T4 depende de T2 por el test de ciclo completo, que espera `phase='canceled'`.
  - T7 depende de T2, T3 y T6.
  - T8 depende de todas.
- **Conflictos de archivo:** `tests/never-created.test.ts` es de T1. T2 y T3 no lo editan, solo lo corren. `BYTE_MARKETS.md` lo edita solo T7.

En cada tarea, leé antes AGENTS.md (raíz) y las secciones citadas. Commits con el formato del repo y la línea `Co-Authored-By` del sistema.

---

## T1. Test que reproduce el bug (hoy falla)
- **Spec:** 04 CA-1, CA-3, CA-6, CA-7. 05 §6 (filas CA-1, CA-3, CA-6, CA-7) y §7 "tests/never-created.test.ts".
- **Archivos:** `tests/never-created.test.ts` (nuevo). Fixtures existentes: `tests/fixtures/database.ts` (`withDatabase`, `sqlOptions`) y `tests/fixtures/provider.ts` (`fixtureProvider`). Para la forma del INSERT, ver `tests/byte-lifecycle.test.ts:24-30`. Para sembrar vistas, `tests/market-read.test.ts:27-29`.
- **Estado que escribe:** ninguno de producto. Solo filas de test en un namespace descartable.
- **Hacé:** cuatro tests, nombrados como en 05 §6:
  1. "an unregistered provider without provider_market_id ends canceled past close+60 s", con sus negativos;
  2. "exists()=false past close+60 s ends canceled, settled and paid, once";
  3. "the feed leaves out a market without a stored view";
  4. "broadcaster and ids scopes show the real status".
- **Verificación:** `bash scripts/with-postgres.sh npx tsx --test tests/never-created.test.ts` tiene que **fallar** en las aserciones de 1, 2 y 3. El 4 puede pasar en su parte "antes del ciclo". Anotá en el mensaje del commit qué aserciones fallan. `npm run typecheck && npm run lint` tienen que pasar.
- **Commit aparte:** `Add failing tests for never-created markets (#136)`.
- **Depende de:** nada. **Dueño:** A.

## T2. Terminal "nunca creado" en el reconciliador
- **Spec:** 04 CA-6, CA-7, CA-8, CA-13. 05 §2.1, §3.
- **Archivos:** `src/cloud/plot/twitch.ts`. Si alguna aserción existente esperaba `phase='open'` tras `never_created`, también `tests/analytics.test.ts`, `tests/plot-postgres.test.ts` y `tests/plot-chain-create.test.ts`.
- **Estado que escribe:** `plot_twitch_markets.phase`, `chain_settled_at` y `payouts_settled_at`, solo con `never_created`, en una sola UPDATE condicionada a `chain_settled_at IS NULL`.
- **Hacé:**
  - extraé `settleMarket(pool,namespace,m,result,onSettled)` a nivel de módulo;
  - agregá la constante `NEVER_CREATED_GRACE_MS=60_000`, usada en `reconcileTwitchMarket` y en el fallback;
  - agregá el fallback de `reconcileTwitchMarkets` tal como está en 05 §2.1.
  
  No toques `payFinishedMarkets` ni `advanceTwitchMarket`.
- **Verificación:**
  - `bash scripts/with-postgres.sh npx tsx --test tests/never-created.test.ts`: los tests 1 y 2 pasan.
  - `bash scripts/with-postgres.sh npx tsx --test tests/byte-lifecycle.test.ts tests/analytics.test.ts tests/plot-postgres.test.ts tests/plot-chain-create.test.ts tests/lol-resolution.test.ts`
  - `npm run typecheck && npm run lint`
  - `git diff --stat origin/main -- migrations` vacío.
- **Depende de:** T1. **Dueño:** A (acoplada con T1).

## T3. El feed público lista solo mercados con vista
- **Spec:** 04 CA-1, CA-2, CA-3. 05 §2.2.
- **Archivos:** `src/markets/read.ts`, `tests/market-read.test.ts`, `tests/market-feed-http.test.ts` y todo test que falle porque leía el feed sin query sobre mercados sin vista.
- **Estado que escribe:** ninguno (lectura).
- **Hacé:**
  - anteponé `views.view IS NOT NULL AND` al filtro del scope `feed` y actualizá el comentario de `MarketScope`;
  - en los tests existentes que esperan ver un mercado en el feed, sembrá su vista: `photo(...)` en `market-read`, INSERT en `plot_market_views` en `market-feed-http`. No cambies lo que esos tests afirman;
  - agregá en `tests/market-read.test.ts` el test "unlinked markets do not take feed slots": 100 con vista y 5 sin vista más nuevos, y el feed devuelve los 100 con vista.
- **Verificación:**
  - `bash scripts/with-postgres.sh npx tsx --test tests/never-created.test.ts`: los tests 3 y 4 pasan.
  - `bash scripts/with-postgres.sh npx tsx --test tests/market-read.test.ts tests/market-feed-http.test.ts`
  - `bash scripts/with-postgres.sh npm test`: buscá otros tests rotos por el filtro.
  - `npm run typecheck && npm run lint`
- **Depende de:** T1. **Independiente** de T2, T4, T5 y T6. **Dueño:** B.

## T4. Log `byte_create_failed` y ciclo completo
- **Spec:** 04 CA-9, CA-10, CA-12. 05 §2.3, §2.4, §4.
- **Archivos:** `src/markets/byte/lifecycle.ts`, `src/markets/byte-provider.ts`, `tests/byte-lifecycle.test.ts`, `tests/byte-provider-account.test.ts`.
- **Estado que escribe:** ninguno persistente. Solo una línea de stderr.
- **Hacé:**
  - Ampliá `ByteAlert` y agregá `ByteCreateFailure` y la función pura `createFailure(e,stage)`, sin leer `message`.
  - Agregá el `try/catch` de `create` que alerta y relanza.
  - Hacé que `alert` en `byte-provider.ts` copie `reason` y `status`.
  - Tests en `byte-lifecycle.test.ts`:
    - "a failed create alerts create_failed with a closed reason": casos 409 de Byte (`failNext.create=409`), título faltante (409 de Plot), ventana corta (422) y 500 persistente si lo permite el fixture;
    - "failed create, retry, expiry: canceled", que es CA-12;
    - "rejected: is never resent and ends canceled";
    - ampliá "a create still unconfirmed…" con `phase='canceled'` y sin `create_failed`.
  - Test en `byte-provider-account.test.ts`: la línea exacta, `doesNotMatch` contra `byte-test-only` y contra el texto del error.
- **Verificación:**
  - `bash scripts/with-postgres.sh npx tsx --test tests/byte-lifecycle.test.ts tests/byte-provider-account.test.ts tests/byte-ambiguous.test.ts tests/byte-market-views.test.ts`
  - `npm run typecheck && npm run lint`
- **Depende de:** T2 (el ciclo completo espera `canceled`). La parte del log puede empezar en paralelo. **Dueño:** C.

## T5. `unlinkedMarkets` en `/api/health`
- **Spec:** 04 CA-11. 05 §2.5, §4.
- **Archivos:** `src/cloud/app.ts` (línea del handler `/api/health`), `tests/request-limits.test.ts` (solo la lista de claves) y `tests/health-unlinked.test.ts` (nuevo, con `cloudApp` sobre `withDatabase`, igual que `request-limits`).
- **Estado que escribe:** ninguno (lectura derivada).
- **Hacé:**
  - Reemplazá la segunda consulta por la de 05 §2.5 y sumá `unlinkedMarkets`.
  - El test nuevo siembra:
    - uno sin vista creado hace 1 h, que cuenta;
    - uno sin vista creado hace 1 min, que no cuenta;
    - uno sin vista creado hace 2 días, que no cuenta;
    - uno con vista creado hace 1 h, que no cuenta;
    - uno de otro namespace, que no cuenta.
  
    Espera `unlinkedMarkets===1`, `ok===true` y ninguna clave con ids. Con la base vacía, `0`. Sin fila en `worker_status`, `sourceError:null` y el conteo igual presente.
- **Verificación:**
  - `bash scripts/with-postgres.sh npx tsx --test tests/health-unlinked.test.ts tests/request-limits.test.ts tests/perf-script.test.ts`
  - `npm run typecheck && npm run lint`
- **Depende de:** T1 (orden de commits). **Independiente** de T2, T3, T4 y T6. **Dueño:** D.

## T6. "Not created" en la consola del streamer
- **Spec:** 04 CA-4, CA-5. 05 §2.6. UI: AGENTS.md "Mobile-first UI".
- **Archivos:** `src/ui/plot-streamer-manager.tsx` (`marketStage`) y `tests/plot-streamer-manager.test.ts`.
- **Estado que escribe:** ninguno.
- **Hacé:**
  - Agregá la regla de 05 §2.6 antes de la de `Creating`.
  - Tests "marketStage: Creating while it can still be created" (`open` con `closesAt` futuro, y `pending:true`) y "marketStage: Not created once canceled or past close": `canceled` con `closesAt` futuro, `open` con `closesAt` pasado y `pending:false`. Comprobá también que un mercado con `chainStatus:'open'` sigue en `Bets open`.
- **Verificación:**
  - `bash scripts/with-postgres.sh npx tsx --test tests/plot-streamer-manager.test.ts`
  - `npm run typecheck && npm run lint && npm run build`
  - `npm run build && bash scripts/with-postgres.sh npx playwright test tests/plot-manager-layout.e2e.ts tests/byte-streamer-console.e2e.ts`
- **Depende de:** T1 (orden de commits). **Independiente** de T2, T3, T4 y T5. **Dueño:** E.

## T7. E2E del feed y docs de operador
- **Spec:** 04 CA-1, CA-3, CA-5, CA-13. 05 §7 "E2E", §5 (`BYTE_MARKETS.md`).
- **Archivos:** `tests/market-feed.e2e.ts` (test nuevo en el mismo archivo; esto cubre el check PR demo) y `BYTE_MARKETS.md`, en la sección de creación y ambiguos (líneas 30-44).
- **Estado que escribe:** ninguno de producto.
- **Hacé:**
  - Escribí el test "a market never created on its provider is not in the feed and the streamer console shows Not created", tal como está en 05 §7, a 360 y 320 px, con capturas `test-results/issue/never-created-360.png` y `-320.png`.
  - En `BYTE_MARKETS.md` documentá en 3-5 líneas:
    - el log `byte_create_failed` y sus `reason`;
    - `unlinkedMarkets` en `/api/health`;
    - que un vencido sin crear termina `canceled` + liquidado a los 60 s del cierre, aun si el provider no está registrado;
    - que `byte-ambiguous.ts` sirve solo antes de ese momento.
- **Verificación:**
  - `npm run build && bash scripts/with-postgres.sh npx playwright test tests/market-feed.e2e.ts`
  - `bash scripts/with-postgres.sh npx tsx --test tests/byte-docs.test.ts`
  - Al final, todo: `npm run typecheck && npm run lint && npm run build && bash scripts/with-postgres.sh npm test && bash scripts/with-postgres.sh npx playwright test`
- **Depende de:** T2, T3 y T6. **Dueño:** F.

## T8. PR
- **Spec:** 04 CA-13. 03 D9. `docs/issue-workflow.md` › Perfil rstack ("probar la PR", "merge").
- **Hacé:** abrí la PR contra `main` con este cuerpo:
  1. **Qué cambia:** los criterios del ticket con su test (copiá la tabla 05 §6).
  2. **Causa de los 16 mercados.** El código muestra dos caminos que dejan un Byte vencido sin liquidar: el provider de la fila no está registrado en el worker (`providers.get` → 503, atrapado por mercado), o el worker no corre o no tiene el lease. Con un provider registrado, el camino `never_created` ya los liquidaba. Para que lo confirme el dueño (un agente no consulta producción), copiá textual la consulta de D9:
     ```sql
     SELECT m.prediction,m.provider_id,m.provider_market_id,m.phase,m.chain_settled_at,c.signature,c.sent_at
     FROM plot_private.plot_twitch_markets m LEFT JOIN plot_private.plot_chain_commands c
      ON (c.namespace,c.broadcaster,c.prediction,c.operation)=(m.namespace,m.broadcaster,m.prediction,'create')
     WHERE m.provider_market_id IS NULL AND m.closes_at < now() AND m.chain_settled_at IS NULL;
     ```
     más `SELECT * FROM plot_private.leases WHERE name='twitch-worker'` y los logs del worker `byte_create_*` y `Byte provider disabled`. Agregá cómo leer el resultado:
     - `signature` NULL con `sent_at` fijado: create rechazado.
     - `ambiguous:` o `rejected:`: sin reenvío por diseño.
     - Sin fila de comando: nunca se intentó, por un provider no registrado o porque el worker estaba caído.
     - Lease viejo: el worker no corre.
  3. **Qué pasa al desplegar:**
     - Desde el primer request, el feed público deja de listarlos, cualquiera sea la causa.
     - Si la causa es un provider no registrado o `exists()=false`, el primer ciclo de `twitch-worker` los pasa a `canceled` + liquidados y emite 16 `market_settled{never_created}` (con dedupe).
     - Si el worker no corre, siguen sin liquidar. `/api/health` muestra `worker:"idle"` y `unlinkedMarkets>0` durante sus 24 h, y la consola del streamer los muestra como "Not created".
     - No se envía nada a Byte y no se mueven fondos: no tenían vínculo ni apuestas.
  4. **Rollback:** seguro y sin migraciones (05 §3).
  5. **Pasos manuales de despliegue:** ninguno.
  6. **Probar:** `npm run try-pr -- <PR>` y las capturas `test-results/issue/never-created-{360,320}.png`. El E2E modificado `tests/market-feed.e2e.ts` cubre el check PR demo.
  7. Al final, la línea de atribución del sistema.
- **Después:** `gh pr merge <PR> --merge --auto`. No hay pasos manuales, así que se encola sin esperar OK. No pongas el label `no-demo`. Actualizá `07-progreso.md`.
- **Verificación:**
  - `gh pr checks <PR>`: CI, E2E, build y PR demo en verde. Ignorá `Vercel`.
  - `gh pr view <PR> --json autoMergeRequest`: no nulo.
- **Depende de:** T1-T7. **Dueño:** F.

## Cobertura CA → tarea
| CA | Tareas |
|---|---|
| CA-1 | T1, T3, T7 |
| CA-2 | T3 |
| CA-3 | T1, T3, T7 |
| CA-4 | T6 |
| CA-5 | T6, T7 |
| CA-6 | T1, T2 |
| CA-7 | T1, T2 |
| CA-8 | T2 (test existente) |
| CA-9 | T4 |
| CA-10 | T4 |
| CA-11 | T5 |
| CA-12 | T4 |
| CA-13 | T2, T7, T8 |
