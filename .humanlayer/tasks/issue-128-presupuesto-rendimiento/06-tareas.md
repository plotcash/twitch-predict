---
task: issue-128-presupuesto-rendimiento
type: tareas
fuente: 04-spec-funcional.md, 05-spec-tecnica.md
---

# Tareas

Reglas para todas: no tocar `src/`, `components/`, `lib/`, `public/`, `playwright.config.ts` ni `.github/workflows/`. No correr `test:live`. El E2E necesita `npm run build` antes.

Grupos acoplados (los hace el mismo implementador, en orden):
- **Grupo E2E: T1 → T2.** Escriben `tests/perf-budget.ts` y `tests/perf.e2e.ts`, y T2 usa los helpers que crea T1.
- **Grupo script: T3 → T4.** Escriben `scripts/perf.ts` y `tests/perf-script.test.ts`, y T4 implementa `PerfDeps`, que define T3.

Los dos grupos son independientes entre sí y se pueden hacer en paralelo. T5 va al final.

---

## T1. Presupuesto y medición de carga de `/` y `/app`

- **Archivos**: `tests/perf-budget.ts` (nuevo), `tests/perf.e2e.ts` (nuevo).
- **Estado que escribe**: los límites `perfBudget.load` y `perfBudget.appSessionApiFirst30s` (este último se declara acá con 15 y lo usa T2).
- **CA**: CA-1, CA-2, CA-3, CA-4, CA-6, CA-7, CA-8.
- **Leer**: spec técnica, secciones "Forma de los datos", "`tests/perf-budget.ts`" y "`tests/perf.e2e.ts`" (sin "Ventana de API"); spec funcional, "Definiciones", CA-1 a CA-4, CA-6 a CA-8 y "Valores iniciales". Login: `signIn` de `tests/fixtures/phantom.ts`.
- **Pasos**:
  1. Crear `perf-budget.ts` con los tipos y valores de la spec técnica.
  2. Crear `perf.e2e.ts` con `test.use` Pixel 8 a 360 × 740, los helpers `measureLoad`, `sessionContext` (o el equivalente con los fixtures `page`/`context`) y `assertWithin` con `expect.soft`, y los 4 tests de carga.
  3. Correr y comparar con la tabla de la decisión 1 del design discussion. Si da distinto, recalcular los límites con la regla de la spec funcional y anotarlo para la PR.
  4. CA-7: bajar temporalmente `landingAnon.bytes.image` a 1, correr, confirmar que el mensaje trae escenario, métrica, medido, límite y JSON, y revertir.
- **Verificación**:
  ```bash
  npm run typecheck && npm run lint && npm run build
  bash scripts/with-postgres.sh npx playwright test tests/perf.e2e.ts --repeat-each=2
  ```
  Los 4 tests pasan en las 2 repeticiones.
- **Depende de**: nada.

## T2. Ventana de API de 30 s con reloj virtual

- **Acoplada con T1** (mismo archivo; usa `perfBudget.appSessionApiFirst30s` y el patrón de sesión de T1).
- **Archivos**: `tests/perf.e2e.ts`.
- **Estado que escribe**: ninguno nuevo (lee `appSessionApiFirst30s`).
- **CA**: CA-5, CA-6.
- **Leer**: spec técnica, "`tests/perf.e2e.ts`" (`trackInFlight` y "Ventana de API"); spec funcional, "Definiciones" (Ventana de API) y CA-5; design discussion, decisión 5 (por qué no usar `waitForLoadState` entre pasos y por qué el último paso es de 9 999 ms).
- **Pasos**: agregar `trackInFlight(page)` y el test `app con sesión: /api/** en los primeros 30 s`, con `clock.install` + `pauseAt` antes del `goto` y los pasos de 10 000 / 10 000 / 9 999 ms. El mensaje de fallo lista los requests contados.
- **Verificación**:
  ```bash
  npm run typecheck && npm run lint && npm run build
  bash scripts/with-postgres.sh npx playwright test tests/perf.e2e.ts --repeat-each=3
  ```
  Las 3 repeticiones cuentan el mismo número (hoy 13) y pasan. El archivo completo tarda menos de 60 s.
- **Depende de**: T1.

## T3. Script: argumentos, percentiles, tablas y `main` con deps inyectados

- **Archivos**: `scripts/perf.ts` (nuevo, sin `defaultDeps` real todavía: puede lanzar `not implemented`), `tests/perf-script.test.ts` (nuevo), `package.json` (agregar `"perf": "tsx scripts/perf.ts"`).
- **Estado que escribe**: la interfaz `PerfDeps`, `PageMetrics`, `ApiLatency` y las constantes `profiles` y `apiPaths` (las usa T4).
- **CA**: CA-9, CA-10, CA-11, CA-12, CA-13 (parte unitaria).
- **Leer**: spec técnica, "`scripts/perf.ts`" (todo menos `defaultDeps()`) y las filas CA-9 a CA-12 de la tabla CA → test; spec funcional, CA-9 a CA-13. Patrón: `scripts/byte-ambiguous.ts` (`main` que devuelve el exit code, guardia `import.meta.url`) y su test `tests/byte-ambiguous.test.ts`.
- **Pasos**: implementar `parseArgs`, `percentile`, `formatTable` y `main`. Escribir los tests de la tabla CA → test con deps falsos que registran las llamadas. El test no debe importar `@playwright/test` ni hacer red.
- **Verificación**:
  ```bash
  npm run typecheck && npm run lint
  bash scripts/with-postgres.sh npx tsx --test tests/perf-script.test.ts
  npm run perf; echo "exit=$?"   # imprime motivo + uso, exit=2
  ```
- **Depende de**: nada.

## T4. Script: medición real con Playwright y fetch

- **Acoplada con T3** (mismo archivo; implementa `PerfDeps`, que T3 define).
- **Archivos**: `scripts/perf.ts`.
- **Estado que escribe**: ninguno nuevo.
- **CA**: CA-10, CA-11, CA-12 (comportamiento real).
- **Leer**: spec técnica, "`scripts/perf.ts`", apartado `defaultDeps()`, y "Seguridad"; design discussion, decisión 11 (perfil 4G). Patrón de Playwright como librería: `scripts/plot-live-login.ts`.
- **Pasos**: implementar `defaultDeps()` con `import('@playwright/test')` dinámico, los observers en `addInitScript`, el throttling por CDP para el perfil 4G y `measureApi` con `fetch` en serie. Cerrar el browser también si hay error.
- **Verificación**:
  ```bash
  npm run typecheck && npm run lint && npm run build
  bash scripts/with-postgres.sh npx tsx --test tests/perf-script.test.ts
  # prueba manual local, sin producción: levantar el servidor E2E en otra terminal
  bash scripts/with-postgres.sh npx tsx scripts/e2e-server.ts &   # o el webServer que usa Playwright
  npm run perf -- http://127.0.0.1:1358/app --samples 3; echo "exit=$?"
  ```
  Imprime las tablas "Página" (2 filas, el perfil 4G con FCP/LCP mayores) y "API" (4 filas; `/api/plot/v1/markets` 200). Exit 0. Con una URL a un puerto cerrado: filas `error` y exit 1. Si el implementador quiere probar contra plot.cash, que use `--samples 3` (opcional, no requerido).
- **Depende de**: T3.

## T5. Documentación y chequeo final

- **Archivos**: `docs/performance.md` (nuevo).
- **Estado que escribe**: ninguno.
- **CA**: CA-14, CA-13 (revisión).
- **Leer**: spec funcional, CA-13, CA-14 y "Valores iniciales"; formato de `docs/bombadil.md` (español, `#`/`##`, bloques bash).
- **Pasos**: escribir las secciones "Correr el presupuesto", "Cuando falla", "Actualizar el presupuesto" y "Medir producción", con los comandos reales. Explicar la diferencia entre bytes sin comprimir (E2E) y transferidos (script), la caché de 3 s de `/markets` y que `npm run perf` no corre en CI. Linkear `tests/perf-budget.ts`.
- **Verificación**:
  ```bash
  npm run typecheck && npm run lint && npm run build
  bash scripts/with-postgres.sh npm test
  bash scripts/with-postgres.sh npx playwright test tests/perf.e2e.ts
  git diff --stat origin/main -- .github/ src/ components/ lib/ public/ playwright.config.ts   # vacío
  ```
- **Depende de**: T2 y T4.
