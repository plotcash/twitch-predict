---
task: issue-130-costo-fijo-request
type: tareas
fuente: 04-spec-funcional.md, 05-spec-tecnica.md
---

# Tareas: bajar el costo fijo de cada request de API (issue #130)

Verificación común al cerrar cada tarea de código: `npm run typecheck && npm run lint && npm run build`. Unitarios de un archivo: `bash scripts/with-postgres.sh npx tsx --test <archivo>`. Todos: `bash scripts/with-postgres.sh npm test`. E2E: `bash scripts/with-postgres.sh npx playwright test <archivo>`.

Reglas para todas: sin migraciones; no tocar `.github/workflows/`, `src/cloud/database.ts` ni `src/cloud/lol-operator-router.ts`; mensajes de error de la API idénticos a los de hoy; no hay UI.

## Grupos acoplados

- **Grupo A (un implementador, en orden): T-1 → T-2 → T-4.** T-1 crea `RequestLimits`/`LimitName`, que usa T-2. T-1 y T-2 escriben en el mismo archivo de tests (`tests/request-limits.test.ts`). T-2 y T-4 editan `src/cloud/app.ts`: los límites y la config tocan líneas distintas, pero es el mismo archivo y el mismo `cloudApp`.
- **T-3 (independiente en archivos y estado):** solo `src/cloud/accounts.ts` y un test nuevo. Se puede implementar en paralelo con el grupo A. Su test de presupuesto HTTP (`/api/account/me` ≤ 1) recién pasa cuando T-2 está integrada, porque hoy el límite suma una query. Integrarla después de T-2, o correr su verificación sobre la rama con T-2.
- **T-5 (independiente):** documentación y `measure.sh`. Solo depende del texto de las specs.
- **T-6 (post-merge):** medición en producción y comentario en la PR. Depende del deploy de todo lo anterior.

## T-1 · Módulo de límites en memoria
- **Archivos:** `src/cloud/request-limits.ts` (nuevo), `tests/request-limits.test.ts` (nuevo, solo la parte unitaria).
- **Estado que escribe:** el contador en memoria por nombre (`Map<LimitName,{window,count}>`), creado acá.
- **Specs:** 05 §1 (límite, forma B), §2.1 completo, §6 (helpers `fill` y reloj falso). 04 CA-2, CA-3, CA-4 (cálculo de `retryAfter`), CA-5 (unitario), CA-6 (comentario del módulo).
- **Hecho cuando:** pasan `request limits allow exactly the cap per name within a minute`, `request limits open a new window at the next minute`, `a rejected take reports the seconds until the next window` y `request limit names are independent`. El comentario del módulo dice lo que pide CA-6.
- **Verificación:** `bash scripts/with-postgres.sh npx tsx --test tests/request-limits.test.ts && npm run typecheck && npm run lint`.
- **Depende de:** nada.

## T-2 · Usar los límites en memoria en la API y `Retry-After` en todos los 429
- **Archivos:** `src/cloud/app.ts` (opción `requestLimits`, `tooMany`, middleware compartido, waitlist, events, los dos POST de bot), `tests/request-limits.test.ts` (tests HTTP), `tests/cloud.test.ts` (solo el test de waitlist, línea 84), `tests/analytics.test.ts` (solo `a full events limit drops events without touching the app limit`, líneas 93-101).
- **Estado que escribe:** usa el contador de T-1 (una instancia por `cloudApp`). Deja de escribir `plot_private.request_limits` para `public`, `auth`, `events`, `waitlist` y `bot-auth`.
- **Specs:** 05 §2.2 (todo menos el punto "Config"), §4, §6.1 (filas de T-2), §6.2 (`a disconnected database…`, `health answers the same…`). 04 CA-1, CA-2, CA-3, CA-4, CA-5, CA-15, CA-16.
- **Hecho cuando:** `grep -n allowRequest src/cloud/app.ts` no devuelve nada. Pasan los tests HTTP de `tests/request-limits.test.ts` (`request limits never write request_limits`, `the shared limit answers 429 with Retry-After and recovers in the next window`, `waitlist and bot connections answer 429 with Retry-After`, `health answers the same with the shared limit full`, `a disconnected database no longer blocks the shared limit`), y los dos tests reescritos de `cloud.test.ts` y `analytics.test.ts`. `tests/cloud.test.ts:22` queda intacto.
- **Verificación:** `bash scripts/with-postgres.sh npx tsx --test tests/request-limits.test.ts tests/cloud.test.ts tests/analytics.test.ts && npm run typecheck && npm run lint`.
- **Depende de:** T-1. **Acoplada con T-1 (interfaz y archivo de tests) y con T-4 (`app.ts`).**

## T-3 · Sesión y perfil en una sola query
- **Archivos:** `src/cloud/accounts.ts` (`read` privado, `profile`, `me`), `tests/session-query.test.ts` (nuevo).
- **Estado que escribe:** ninguno. Cambia cómo se lee `plot_private.account_sessions`, que sigue sin caché.
- **Specs:** 05 §1 (sesión, forma B), §2.5, §4 (puntos 2 y 3), §6 (contador de queries), §6.2 (los tres tests de sesión). 04 CA-1 (parte de queries), CA-7, CA-8, CA-9.
- **Hecho cuando:** pasan `an authenticated request stays within its query budget`, `signing out, unlinking and losing the streamer role apply on the next request` y `session errors keep their status and messages`. Siguen verdes `tests/identity.test.ts`, `tests/auth.test.ts`, `tests/cloud.test.ts`, `tests/plot-streamer-cloud.test.ts` y `tests/lol-creation.test.ts` (usa `profile`).
- **Verificación:** `bash scripts/with-postgres.sh npx tsx --test tests/session-query.test.ts tests/identity.test.ts tests/auth.test.ts tests/cloud.test.ts tests/plot-streamer-cloud.test.ts tests/lol-creation.test.ts && npm run typecheck && npm run lint`.
- **Depende de:** T-2, solo para que el presupuesto HTTP de `/api/account/me` dé ≤ 1. No comparte archivos ni estado con el grupo A.

## T-4 · Caché HTTP de la config estática
- **Archivos:** `src/cloud/config-cache.ts` (nuevo), `src/cloud/app.ts` (los 4 endpoints de config: `/api/auth/config`, `/api/managed-wallet/config`, `/api/google/config`, `/api/twitch/config`), `src/cloud/provider-router.ts` (`/config` y `/packages`), `tests/config-cache.test.ts` (nuevo), `tests/config-cache.e2e.ts` (nuevo).
- **Estado que escribe:** ninguno. Solo cabeceras HTTP.
- **Specs:** 05 §1 (caché de config, y por qué el helper vive en `config-cache.ts`), §2.2 (punto "Config"), §2.3, §2.4, §4 (puntos 4 y 5), §6.2 (los dos tests de config y el E2E). 04 CA-10, CA-11, CA-12, CA-13, CA-14.
- **Hecho cuando:** pasan `static config responses are cacheable and identical with or without a session`, `config errors and every other response stay no-store` y el E2E `the served app reuses static config and keeps the session uncached`. Sigue verde `configuration and packages work with a disconnected database and perform zero queries` (`tests/cloud.test.ts:45`).
- **Verificación:** `bash scripts/with-postgres.sh npx tsx --test tests/config-cache.test.ts tests/cloud.test.ts && npm run typecheck && npm run lint && npm run build && bash scripts/with-postgres.sh npx playwright test tests/config-cache.e2e.ts`.
- **Depende de:** T-2. **Acoplada con T-2 (`app.ts`).** Es la tarea que aporta el `tests/**/*.e2e.ts` que exige el check "PR demo".

## T-5 · Documentación del límite por instancia, Cache Rule opcional y `measure.sh`
- **Archivos:** `docs/deployment/plot-cash-20261129.md` (sección nueva "Límite de requests y caché de config"), `.humanlayer/tasks/issue-130-costo-fijo-request/measure.sh`.
- **Estado que escribe:** ninguno.
- **Specs:** 05 §7 (los tres puntos de la sección de docs y el de `measure.sh`), tabla de políticas de 03 (Caché HTTP de config). 04 CA-6.
- **Hecho cuando:** la sección explica el error por instancia (con `N ×` o `N×`), la tabla de los 6 endpoints y la Cache Rule como paso opcional y no requerido, con la revisión previa de `ALLOWED_ORIGINS` y la verificación `cf-cache-status: HIT`. Sin `PLOT_MEASURE_TOKEN`, `measure.sh 1` imprime las mismas 5 claves de hoy; con la variable, agrega `me_token`. No hay ningún token en el archivo.
- **Verificación:** `grep -n "N×\|N ×" docs/deployment/plot-cash-20261129.md && bash -n .humanlayer/tasks/issue-130-costo-fijo-request/measure.sh && grep -c PLOT_MEASURE_TOKEN .humanlayer/tasks/issue-130-costo-fijo-request/measure.sh`. Opcional, con red: `bash .humanlayer/tasks/issue-130-costo-fijo-request/measure.sh 1`.
- **Depende de:** nada.

## T-6 · Verificación post-merge de la latencia (no es código)
- **Archivos:** ninguno. Es un comentario en la PR.
- **Specs:** 04 CA-17. 05 §7 (último punto). La medición "antes" está en 02 (Medición base).
- **Hecho cuando:** tras el deploy automático a plot.cash, hay un comentario en la PR con la tabla `measure.sh 20` (p25, mediana y p75 de `live`, `authcfg`, `me_notoken`, `me_badtoken` y `health`, y `me_token` si se usó `PLOT_MEASURE_TOKEN`), antes y después, y el cálculo del exceso de `/api/account/me` sobre `/live` (objetivo ≤ 75 ms, desde ≈ 150 ms estimado). Si no se cumple, se dice en el comentario y se avisa al coordinador; no se revierte solo por eso.
- **Verificación:** `gh pr view <PR> --comments` muestra la tabla.
- **Depende de:** merge y deploy de T-1 a T-5.
