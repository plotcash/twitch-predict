---
task: issue-133-app-sin-sdk-crossmint
type: tareas
fuente: 04-spec-funcional.md, 05-spec-tecnica.md
---

# Tareas

Reglas para todas: no tocar `scripts/build.ts`, `public/index.html`, fuentes, imágenes, `deploy/Caddyfile`, el flujo de firma de Crossmint (`crossmint-wallet.ts`, `managed-wallet.ts`, `managed-wallet-context.ts`), el interior de `plot-market-panel.tsx`, `plot-funding-panel.tsx` y `plot-streamer-manager.tsx`, ni `streamer-app.tsx`, el servidor, `playwright.config.ts` y `.github/workflows/`. No correr `test:live`. Los E2E necesitan `npm run build` antes y no leen `.env`.

Agrupación:
- **Implementador 1, acoplado: T1 → T2 → T3 → T6 → T8.** T1 crea `globalThis.plotStartup`, `startupFetch` y `managedConfig()`, que T2 consume. T2 crea `Phase`, `exposedState`, `preloadRuntime` y el contrato `CrossmintRuntime({clientApiKey,prefetchOAuthUrls,onState})`. T3 usa `preloadRuntime` y el estado del host, y el stub de T6 implementa el contrato del runtime. T8 mide el resultado de todo.
- **Implementador 2, independientes entre sí: T4, T5 y T7.** No escriben estado compartido con el grupo 1. T4 y T5 tocan `src/ui/mobile-app.tsx` en otras regiones (imports y JSX de paneles; `Profile` líneas 49-52) que T1, que solo cambia el cliente de `useSnapshot`. Si van en paralelo, se rebasan sobre T1 y el conflicto se limita a los imports.
- **T9** va al final (cualquiera de los dos), después de T7 y T8.

---

## T1. Requests de arranque en la entrada y `startupFetch`

- **Archivos**: `src/ui/lib/startup-types.ts` (nuevo), `src/ui/mobile-entry.tsx`, `src/ui/mobile-main.tsx` (nuevo), `src/ui/lib/startup-prefetch.ts` (nuevo), `src/ui/lib/markets-prefetch.ts`, `src/ui/use-market-provider.ts`, `src/ui/account-client.ts`, `src/ui/mobile-app.tsx` (solo el `createAccountClient` de `useSnapshot`), `src/ui/managed-wallet-provider.tsx` (solo el fetch de `loadRuntime` pasa a `managedConfig()`, para no pedir la config dos veces), `tests/startup-prefetch.test.ts` (nuevo).
- **Estado que escribe**: `globalThis.plotStartup` (`PlotStartup`), los reads de un solo uso y la interfaz `startupFetch`/`hasCrossmintSession`/`managedConfig`.
- **CA**: CA4 (y la base de CA1).
- **Leer**: spec técnica, "Forma de los datos" (entrada), "`startup-types.ts`", "`mobile-entry.tsx`", "`startup-prefetch.ts`" y los unitarios de `startup-prefetch.test.ts`; spec funcional, "Definiciones" y CA4; design, decisiones 9, 10 y 12. Patrón: `src/ui/lib/markets-prefetch.ts`. Patrón de test unitario: `tests/optimistic-incentive.test.ts` (`node:test`).
- **Pasos**: crear los tipos. Pasar el render actual de la entrada a `mobile-main.tsx` y reescribir la entrada sin imports de valor. Implementar `createStartupFetch`, `startupFetch`, `hasCrossmintSession` y `managedConfig`, y conectar a los consumidores. `grep -rn "prefetchPlotMarkets\|prefetchingFetch" src` para confirmar los importadores.
- **Verificación**:
  ```bash
  npm run typecheck && npm run lint && npm run build
  head -c 400 public/mobile-app.js   # sin import estático; ~1 KB
  bash scripts/with-postgres.sh npx tsx --test tests/startup-prefetch.test.ts
  bash scripts/with-postgres.sh npx playwright test tests/managed-app.e2e.ts tests/auth.e2e.ts tests/perf.e2e.ts
  ```
- **Depende de**: nada.

## T2. Host de la wallet gestionada con el runtime como hermano

- **Acoplada con T1** (consume `managedConfig` y `hasCrossmintSession`) y con T3 y T6 (crea la interfaz que usan).
- **Archivos**: `src/ui/managed-wallet-provider.tsx`, `src/ui/crossmint-runtime.tsx`, `tests/managed-wallet-host.test.ts` (nuevo).
- **Estado que escribe**: `Phase` (único dueño de `ManagedWalletState`), `pendingLogin` y el contrato de props de `CrossmintRuntime`.
- **CA**: CA2, CA3, CA5 y CA6 (lógica del host).
- **Leer**: spec técnica, "Forma de los datos" (host), "`managed-wallet-provider.tsx`" y "`crossmint-runtime.tsx`", y las filas CA2, CA3 y CA6 de la tabla; design, "Forma A", tabla de `exposedState`, decisiones 1 a 6 y 8, y "Patterns to follow". Estado actual: `src/ui/managed-wallet-provider.tsx` y `src/ui/crossmint-runtime.tsx` completos.
- **Pasos**: implementar `nextPhase`, `exposedState`, `importRuntime`, `canPreload`, `preloadRuntime` y `RUNTIME_LOAD_ERROR`. Escribir el componente con `useReducer`, el efecto de carga, `pendingLogin` y `RuntimeBoundary`, y borrar el `LoadingState` de arranque y el `loadRuntime()` de módulo. Convertir `CrossmintRuntime` en una hoja con `onState` y `prefetchOAuthUrls`, envolver `checkout` en su propio `CrossmintProvider` y llevar `loginMethods` a una constante de módulo. Los unitarios cubren todas las transiciones, la tabla de `exposedState`, `importRuntime` con un tope de 10 ms (rechaza) y con un `load` que resuelve, y `canPreload`.
- **Verificación**:
  ```bash
  npm run typecheck && npm run lint && npm run build
  bash scripts/with-postgres.sh npx tsx --test tests/managed-wallet-host.test.ts
  bash scripts/with-postgres.sh npx playwright test tests/managed-app.e2e.ts tests/plot-purchase-managed.e2e.ts tests/social-entry.e2e.ts
  ```
- **Depende de**: T1.

## T3. Botón gestionado: primer toque y precarga ociosa

- **Acoplada con T2** (usa `preloadRuntime` y los estados que expone el host).
- **Archivos**: `src/ui/managed-login-button.tsx`.
- **Estado que escribe**: ninguno nuevo (`wanted`, `working` y `error` locales, como hoy).
- **CA**: CA6 (UI), CA2 (precarga) y CA5.
- **Leer**: spec técnica, "`managed-login-button.tsx`"; spec funcional, CA2, CA5, CA6 y "UI y anchos de pantalla"; design, decisiones 4 y 7; `AGENTS.md` (44 px, sin depender de animaciones).
- **Pasos**: contar `loading` como pendiente cuando `wanted`, mostrar el `alert` en `error`, dejar el reintento con el texto normal y agregar el efecto de precarga.
- **Verificación**:
  ```bash
  npm run typecheck && npm run lint && npm run build
  bash scripts/with-postgres.sh npx playwright test tests/managed-app.e2e.ts tests/auth.e2e.ts
  ```
- **Depende de**: T2.

## T4. Paneles fuera del grafo estático

- **Independiente** (no comparte estado; comparte archivo con T1 y T5).
- **Archivos**: `src/ui/mobile-app.tsx` (imports y JSX de los cuatro paneles).
- **Estado que escribe**: ninguno.
- **CA**: CA8 (baja el JS inicial) y CA9.
- **Leer**: spec técnica, "`mobile-app.tsx`"; design, decisión 11; `DESIGN.md` (estados de lista). `grep -rn "MarketSkeletons" src` para el fallback.
- **Pasos**: `React.lazy` y `Suspense` para `PlotMarketPanel`, `PlotFundingPanel`, `PlotStreamerManager` y `StreamerChannelConfig`, con los fallbacks indicados. Después de `npm run build`, confirmar que `@solana/web3.js` ya no está en el grafo estático de `mobile-main`: abrir `public/chunks/mobile-main-*.js` y seguir sus imports estáticos.
- **Verificación**:
  ```bash
  npm run typecheck && npm run lint && npm run build
  bash scripts/with-postgres.sh npx playwright test tests/loading.e2e.ts tests/auth.e2e.ts tests/phantom-funding.e2e.ts tests/plot-manager-layout.e2e.ts tests/perf.e2e.ts
  ```
- **Depende de**: nada (rebasar sobre T1 si T1 ya entró).

## T5. Phantom por eventos

- **Independiente** (comparte archivo con T1 y T4).
- **Archivos**: `src/ui/lib/phantom-sign-in.ts`, `src/ui/components/auth-gate.tsx`, `src/ui/mobile-app.tsx` (`Profile`, líneas 49-52).
- **Estado que escribe**: el hook `usePhantomInstalled` (lo consumen solo estos dos componentes).
- **CA**: CA7 y CA9.
- **Leer**: spec técnica, "Phantom: `usePhantomInstalled()`"; design, decisión 13 y el patrón de `plot-market-panel.tsx:62-65`; `src/ui/components/auth-gate.tsx` completo.
- **Pasos**: crear el hook y reemplazar los dos `setInterval`. Mantener que los handlers relean `phantomWallet()` al hacer clic.
- **Verificación**:
  ```bash
  npm run typecheck && npm run lint && npm run build
  grep -n "setInterval" src/ui/components/auth-gate.tsx src/ui/mobile-app.tsx   # vacío
  bash scripts/with-postgres.sh npx playwright test tests/auth.e2e.ts tests/phantom-handoff.e2e.ts tests/phantom-mobile-deeplink.e2e.ts tests/phantom-funding.e2e.ts
  ```
- **Depende de**: nada.

## T6. E2E de arranque y stub del runtime

- **Acoplada con T2** (el stub implementa el contrato de `CrossmintRuntime`).
- **Archivos**: `tests/app-startup.e2e.ts` (nuevo), `tests/fixtures/crossmint-stub.ts` (nuevo).
- **Estado que escribe**: ninguno.
- **CA**: CA2, CA3, CA4, CA5, CA6, CA7 y CA8.
- **Leer**: spec técnica, "E2E sin key real de Crossmint", "`tests/app-startup.e2e.ts`" y la tabla CA → test; spec funcional, CA2 a CA8. Patrones: `tests/managed-app.e2e.ts` (routes de config, 44 px, scroll horizontal), `tests/fixtures/phantom.ts` (`signIn`, `phantomProvider`), `tests/perf.e2e.ts` (`page.clock`), `tests/auth.e2e.ts:41` (capturas en `test-results/issue/`).
- **Pasos**: `ls public/chunks | grep crossmint` para confirmar el glob. Escribir el stub como string exportado (módulo ES sin imports) y los 8 tests de la tabla. Ningún test usa `.env` ni `test.skip`.
- **Verificación**:
  ```bash
  npm run typecheck && npm run lint && npm run build
  bash scripts/with-postgres.sh npx playwright test tests/app-startup.e2e.ts --repeat-each=2
  ```
  Los tests pasan en las dos repeticiones. Control opcional: copiar el test a un worktree de `main` (nunca con `git stash`). Ahí deberían fallar al menos CA2 (login con el chunk retenido), CA4 y CA7.
- **Depende de**: T3 y T5 (para el test de Phantom). Lo que cubre de T4 es solo indirecto.

## T7. Columna "1er /api" en `npm run perf`

- **Independiente**.
- **Archivos**: `scripts/perf.ts`, `tests/perf-script.test.ts`.
- **Estado que escribe**: el campo `PageMetrics.firstApiMs`.
- **CA**: CA1.
- **Leer**: spec técnica, "`scripts/perf.ts`"; spec funcional, CA1; `scripts/perf.ts` (`readMetrics`, `pageRow` y la tabla "Página") y sus tests.
- **Pasos**: agregar el campo, leerlo en `readMetrics` y mostrar la columna después de LCP. Agregar el test `la tabla Página incluye "1er /api (ms)" y — si falta` y actualizar los tests de columnas existentes.
- **Verificación**:
  ```bash
  npm run typecheck && npm run lint
  bash scripts/with-postgres.sh npx tsx --test tests/perf-script.test.ts
  ```
- **Depende de**: nada.

## T8. Presupuesto recalculado y suite completa

- **Acoplada con el grupo 1** (mide el resultado de T1 a T6; T4 y T5 tienen que estar integradas).
- **Archivos**: `tests/perf-budget.ts`.
- **Estado que escribe**: los límites `appAnon` y `appSession` (y `appSessionApiFirst30s` si baja).
- **CA**: CA8 y CA9.
- **Leer**: spec técnica, "Presupuesto"; `docs/performance.md`, "Actualizar el presupuesto" (regla y cómo leer el JSON).
- **Pasos**: poner temporalmente los límites de `appAnon` y `appSession` en 1, correr `perf.e2e.ts`, leer el JSON, aplicar la regla y restaurar. Anotar para la PR lo medido antes y después (requests y KB de script).
- **Verificación**:
  ```bash
  npm run typecheck && npm run lint && npm run build
  bash scripts/with-postgres.sh npm test
  bash scripts/with-postgres.sh npx playwright test
  ```
  Toda la suite pasa. `managed-app.e2e.ts` › primer test se saltea sin key, como hoy.
- **Depende de**: T1 a T6.

## T9. Medición antes/después y documentación

- **Archivos**: `docs/performance.md` (nueva sección "Mediciones", más la columna "1er /api" en la descripción de la tabla "Página").
- **Estado que escribe**: ninguno.
- **CA**: CA1.
- **Leer**: spec funcional, CA1; design, decisión 15; `docs/performance.md`, "Medir producción".
- **Pasos**:
  1. "Antes": en un checkout de `main` con la columna de T7 (o, si no se puede, sin ella y anotándolo), `npm run build`, levantar el servidor E2E y correr `npm run perf -- http://twitch-predict.localhost:1358/app --samples 3`.
  2. "Después": lo mismo en esta rama.
  3. En `docs/performance.md`, una tabla `#133 /app sin sesión, 4G lenta + CPU ×4` con filas local antes, local después y plot.cash antes (FCP 2,2 s, LCP 5,3 s, 1er /api 4,8 s, del ticket), y columnas FCP, LCP, 1er /api, requests y KB. Aclarar que local no tiene Crossmint y sirve sin comprimir, y que el después de plot.cash se comenta en el issue tras el despliegue (meta: LCP ≤ 2,5 s, 1er /api < 1,5 s).
  4. Copiar la tabla al cuerpo de la PR, junto con el aviso al #134 sobre la pista de la mascota.
- **Verificación**:
  ```bash
  npm run typecheck && npm run lint && npm run build
  bash scripts/with-postgres.sh npm test
  bash scripts/with-postgres.sh npx playwright test
  git diff --stat origin/main -- scripts/build.ts public/index.html deploy/ .github/   # vacío
  ```
- **Depende de**: T7 y T8.
