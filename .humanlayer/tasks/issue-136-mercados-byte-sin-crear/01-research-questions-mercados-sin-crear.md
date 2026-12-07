---
type: research-questions
repo: plotcash/twitch-predict
git_commit: aaa11e1
---
# Preguntas de research: mercados Byte y su vínculo con el provider

## A. Creación y vínculo con el provider
1. ¿Cómo se crea un mercado Byte hoy, paso a paso: quién encola el comando de creación, qué filas de `plot_chain_commands` y de `plot_twitch_markets` se escriben, en qué estados puede quedar el comando (`pending`, `ambiguous:`, `rejected:`, otros), y cuándo se asigna `provider_market_id`? ¿Qué reintentos existen y cuáles no?
2. ¿Qué es `pending_chain` y dónde se usa (estados, columnas, enums, migraciones)? ¿Qué otros estados terminales o de cierre/anulación tiene un mercado (`chain_settled_at`, `twitch_status`, anulado/cancelado) y qué transiciones los producen (reconciliación en `src/cloud/plot/twitch.ts`, resolución LoL, operador)?
3. ¿Qué hace `marketView` para Byte cuando no hay `provider_market_id`, qué worker guarda `plot_market_views`, cada cuánto lo recorre y qué mercados selecciona? ¿Un mercado vencido sin vínculo se vuelve a leer en cada ciclo?

## B. Lectura y feed
4. ¿Qué devuelve el feed público (`readMarkets`, ruta HTTP, serialización): de dónde salen `twitchStatus`, `chainStatus`, `venue`, qué filtro de scope aplica y cuándo un mercado sale del feed? ¿Qué ven el streamer y el operador (endpoints `broadcaster`/`ids`, router del operador) y qué hace la UI (`public/`, `src/ui`) con `twitchStatus: open` y `chainStatus: null`?
5. ¿Qué dice el repo del issue del feed (#129): ramas o PRs abiertas que toquen `src/markets/read.ts`, y cuál es el estado actual de ese archivo en `main`?

## C. Operación y observabilidad
6. ¿Cómo se resuelven los `ambiguous:` (`scripts/byte-ambiguous.ts`, `src/markets/byte/ambiguous.ts`): qué consulta, qué estados deja? ¿Qué logs estructurados, eventos de analytics (`src/analytics/events.ts`) y campos de `/api/health` existen hoy, cómo se arman, y se expone algo de los comandos de creación fallidos? ¿Qué reglas hay para no exponer la key ni respuestas de Byte?
7. ¿Qué tests hay para el ciclo de vida de Byte, la reconciliación de Twitch y el feed (unitarios en `tests/`, E2E `tests/*.e2e.ts`, fixtures/fakes del provider Byte y de la base)? ¿Cómo se siembra un mercado en un estado dado en un E2E?
8. ¿Qué migraciones existen sobre estas tablas y qué convención siguen (numeración, compatibilidad con el código anterior)? ¿Hay enums o constraints de `twitch_status` y de estado de comando?

## Key Context Pointers
- `src/markets/read.ts`, `src/markets/byte-provider.ts:221-223`, `src/markets/byte/lifecycle.ts`, `src/markets/byte/ambiguous.ts`, `src/cloud/plot/twitch.ts`, `src/cloud/lol-creation.ts`, `src/cloud/lol-operator-router.ts`, `src/cloud/app.ts` (health), `src/analytics/events.ts`, `scripts/byte-ambiguous.ts`, `docs/`, `DESIGN.md`, `AGENTS.md`.
