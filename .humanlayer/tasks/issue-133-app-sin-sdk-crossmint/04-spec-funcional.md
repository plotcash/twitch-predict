---
task: issue-133-app-sin-sdk-crossmint
type: spec-funcional
fuente: ticket.md, 03-design-discussion-arranque-sin-sdk-crossmint.md
---

# Spec funcional: `/app` arranca sin el SDK de Crossmint

## Qué cambia para el usuario

1. `/app` pinta el login o el feed sin descargar el SDK de Crossmint. Desaparece el "Loading…" inicial de hasta 8 s.
2. Los datos de arranque (config de wallet gestionada, config del provider, sesión y mercados) se piden juntos, antes de que cargue el código de la app.
3. Sin sesión no sale ningún request a Crossmint hasta que el usuario toca "Continue with Google or email".
4. Ese botón responde al primer toque aunque el SDK no haya llegado: muestra "Loading…" y abre el modal de Crossmint solo, sin un segundo toque.
5. Quien tiene sesión gestionada la recupera sin volver a loguearse, y la app no se remonta cuando llega el SDK.
6. Phantom se detecta por eventos, sin un timer de 500 ms.

## Definiciones

- **Sesión Plot**: hay `localStorage.pointsToken`. En E2E se obtiene con `signIn(page)` de `tests/fixtures/phantom.ts`.
- **Sesión Crossmint para restaurar**: hay una cookie cuyo nombre empieza con `crossmint-refresh-token`. Solo se mira el nombre, nunca el valor.
- **Chunk del SDK**: el archivo `chunks/crossmint-runtime-<hash>.js` que genera el build.
- **Request a Crossmint**: cualquier request a un host `*.crossmint.com`.
- **Requests de arranque**: `GET /api/managed-wallet/config` y `GET /api/plot/v1/config` siempre. Con sesión Plot, también `GET /api/account/me`. Con sesión Plot y una página de feed (hash distinto de `#profile` y `#balance`), también `GET /api/plot/v1/markets`.
- **Config gestionada válida**: `/api/managed-wallet/config` responde 200 con un `clientApiKey` que empieza con `ck_`.
- **Perfil de red**: 4G lenta + CPU ×4, Pixel 8 a 360 × 740, como en `scripts/perf.ts`.

## Criterios de aceptación

**CA1 (metas de tiempo y medición)**
Dado `/app` sin sesión con el perfil de red,
cuando se mide con `npm run perf`,
entonces la tabla "Página" informa LCP y una columna nueva, "1er /api (ms)", con el inicio del primer request same-origin a `/api/`. La meta es LCP ≤ 2500 ms y "1er /api" < 1500 ms en plot.cash. `docs/performance.md` registra el antes y el después en local (mismo servidor y comando) y el antes de plot.cash (el del ticket). El después de plot.cash se mide tras el despliegue y se comenta en el issue. Si el navegador no reporta la métrica, la celda muestra `—`.

**CA2 (primera pantalla sin el SDK; carga bajo demanda)**
- Dado `/app` sin sesión, con config gestionada válida y el chunk del SDK retenido sin responder, cuando carga, entonces se ven "Continue with Phantom" y "Continue with Google or email" a 360 y a 320 px.
- Dado lo mismo con el chunk libre, cuando el login está visible y el navegador está ocioso, entonces el chunk se descarga en segundo plano sin montarse. Con `navigator.connection.saveData === true` no se descarga.
- Dado `/app` con la cookie `crossmint-refresh-token…` y config gestionada válida, cuando carga, entonces el chunk se pide sin que nadie toque nada y la primera pantalla igual se pinta sin esperarlo.
- Dado config 503, inválida o sin prefijo `ck_`, cuando carga, entonces el chunk no se pide nunca y se ve "Google and email sign-in is not available right now." (como hoy).

**CA3 (sesión gestionada sin re-login y sin remontaje)**
Dado un viewer con sesión Plot y la cookie de refresh de Crossmint,
cuando carga `/app` y después llega y se monta el SDK,
entonces el viewer sigue en el feed sin volver a loguearse, el mismo nodo del DOM de la app sigue montado (no se remonta), y `/api/account/me` y `/api/plot/v1/config` se piden una sola vez cada uno antes del primer poll.

**CA4 (datos en paralelo)**
Dado `/app` con todos los chunks (`/chunks/**`) retenidos sin responder,
cuando carga,
entonces ya salieron todos los requests de arranque que corresponden (sin sesión: los 2 de config; con sesión Plot en el feed: los 4).

**CA5 (sin Crossmint antes de elegir)**
Dado `/app` sin sesión Plot ni cookie de Crossmint, con config gestionada válida,
cuando carga, se pinta el login y pasa la precarga ociosa del chunk,
entonces no sale ningún request a Crossmint. El primero aparece recién después de tocar "Continue with Google or email".

**CA6 (el botón responde al primer toque)**
- Dado el login con el chunk del SDK retenido, cuando el usuario toca "Continue with Google or email", entonces el botón muestra "Loading…" y queda deshabilitado enseguida. Sigue midiendo ≥ 44 px de alto y el estado se lee en el texto, no solo en la animación.
- Cuando el chunk llega y el SDK informa que no hay sesión, entonces se llama una sola vez al login de Crossmint (abre el modal), sin un segundo toque.
- Dado el chunk que falla, o que no llega en 8 s, cuando pasa eso, entonces aparece un mensaje con `role=alert`, el botón vuelve a "Continue with Google or email" para reintentar, y el resto de la app (Phantom incluido) sigue montada y usable. Si el chunk llega después del tope, tocar de nuevo continúa.

**CA7 (Phantom sin timer)**
Dado el login (sin sesión) o el perfil (con sesión),
cuando la pantalla queda quieta 5 s,
entonces la app no registró ningún `setInterval` de 500 ms ni hubo mutaciones del DOM de esa pantalla. Si Phantom se registra tarde (evento de wallet-standard o `load`), la pantalla lo detecta.

**CA8 (presupuesto y E2E de arranque)**
Dado `tests/perf-budget.ts`,
cuando corre `tests/perf.e2e.ts`,
entonces `appAnon` y `appSession` tienen requests y bytes de `script` recalculados con la regla de `docs/performance.md` (bytes × 1,05; requests × 1,10, mínimo +1), menores que los de hoy (33 y 37 requests, 741 KB de script), y el test pasa. Además existe `tests/app-startup.e2e.ts`, que recorre el arranque con y sin sesión a 360 y 320 px, sin horizontal scroll, y guarda capturas en `test-results/issue/`.

**CA9 (sin regresiones)**
Dado el cambio completo,
cuando corre `bash scripts/with-postgres.sh npx playwright test`,
entonces pasan los E2E de login gestionado (`tests/managed-app.e2e.ts`; su primer test se saltea sin key real, como hoy), Phantom (`tests/auth.e2e.ts`, `tests/phantom-handoff.e2e.ts`, `tests/phantom-funding.e2e.ts`), deep link móvil (`tests/phantom-mobile-deeplink.e2e.ts`) y el resto de la suite.

## UI y anchos de pantalla

- 360 px primero y después 320 px: login y feed sin scroll horizontal, botones del login de al menos 44 px de alto, separados como hoy (`managed-app.e2e.ts`).
- Estados del botón gestionado: normal "Continue with Google or email"; pendiente "Loading…", "Signing in…", "Creating your wallet…" o "Verifying…", deshabilitado y con spinner; error con texto `role=alert` (por ejemplo, "Google and email sign-in did not load. Try again.").
- Fallback de paneles diferidos: el feed muestra `MarketSkeletons`; perfil y saldo, `LoadingState`. No cambia ningún texto existente.
- Con `prefers-reduced-motion` nada nuevo se anima. Ninguna información depende de la animación.
- Tablet y desktop: el mismo layout que hoy. No hay cambios específicos.

## Qué queda afuera

- `scripts/build.ts`, `public/index.html`, fuentes, imágenes y `deploy/Caddyfile` (#134). La pista de la mascota con `new Image()` en la entrada sí es de este issue (decisión 10). Hay que avisar al #134 en la PR.
- El flujo de firma de Crossmint, `POST /api/auth/crossmint/session`, el contrato `ManagedWalletState` y el interior de `plot-market-panel.tsx`, `plot-funding-panel.tsx` y `plot-streamer-manager.tsx`.
- El `setInterval` de `streamer-app.tsx`.
- Presupuestos de FCP o LCP en CI.
- Servidor, base de datos y migraciones.
