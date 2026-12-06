# Research: servidor E2E, sesión, carga de `/` y `/app`

## Servidor de prueba
- `playwright.config.ts:2-3`: baseURL `APP_URL` o `http://twitch-predict.localhost:1358`; `testMatch:*.e2e.ts`, workers 1, timeout 60 s; sin `APP_URL` levanta `tsx scripts/e2e-server.ts` (health `/api/health`).
- `scripts/e2e-server.ts:6-17`: exige `PLOT_TEST_DATABASE_URL` local; Twitch falso (`tests/fixtures/twitch-preload.mjs`); `PLOT_SERVE_WEB=true`, `PLOT_WEB_ROOT=dist/web`; `fixtureProvider` falso (balance 0, `/markets` vacío); escucha 127.0.0.1:1358.
- `scripts/with-postgres.sh` crea un Postgres temporal con lock (`/tmp/plot-test.lock`).
- No compila: sirve `dist/web` de `npm run build` (~31 s). `app.ts:251,254,255`: `/`→landing.html, `/app`→app.html, `express.static(webRoot,{index:false})`.
- `app.ts:58`: `Cache-Control: no-store` en todo, también estáticos. Sin gzip/brotli en el servidor de prueba (ni dependencia `compression`); `deploy/Caddyfile` no tiene `encode` → **los bytes medidos son sin comprimir**.
- `build.ts:39-47`: `?v=<sha12>` en href/src de css/js.

## Sesión
- `tests/fixtures/phantom.ts:6-18` `signIn(page)`: Phantom falsa, `/api/auth/challenge`+`verify` reales, deja `localStorage.pointsToken`, termina en `/app#markets`. Lo usan auth, cloud, mobile-responsive, twitch-*.
- Alternativa simulada: `addInitScript(localStorage.setItem('pointsToken','a'.repeat(64)))` + `page.route` a `**/api/account/me`, `**/api/plot/v1/**`, `**/api/managed-wallet/config` (`tests/loading.e2e.ts:10-13`, `managed-app.e2e.ts`).
- Viewport: `mobile-responsive.e2e.ts:4` (`360×800`, isMobile, hasTouch); `loading.e2e.ts:24` `setViewportSize`.

## Carga
- `/` (sin sesión): `points-ui.css` 69 KB, `landing.css`, `exclamation-fade.css`, `landing.js` 252 KB, `fonts/inter.woff2` 211 KB, `brand/plot-logo.webp` 18 KB, `brand/plot-wordmark.jpg` 269 KB; `POST /api/events` 204.
- `/app` sin sesión: 30 respuestas; CSS 69+65+6 KB; JS `mobile-app.js` 240 KB + 22 chunks (~725 KB total); inter.woff2 211 KB; plot-logo.webp 18 KB, mascot-watching.webp 41 KB; API: `GET /api/managed-wallet/config`, `GET /api/plot/v1/config`, `POST /api/events`.
- `/app` con sesión (signIn): 34 respuestas; API: `/api/account/me` (x2), `/api/managed-wallet/config`, `/api/plot/v1/markets`, `/api/plot/v1/config` (x2), `/api/plot/v1/account`, `/api/events`. Polling cada 10 s: `account/me`, `plot/v1/account`, `plot/v1/markets` (vistos a 10.4, 20.5, 30.5 s).
- Polling en código: `src/ui/lib/poll.ts:5-16` (setTimeout encadenado, pausa con `document.hidden`); `mobile-app.tsx:42` (10 s), `:118` (10 s, 5 s en wallet); `plot-market-panel.tsx:133` (10 s); otros flujos 2–5 s. `markets-prefetch.ts` adelanta `/markets`.
- Rate limit `/api/`: 1200/min.

## CI
- `ci.yml:30-42` job e2e: `npm run build` + `bash scripts/with-postgres.sh npx playwright test` (todos los `tests/*.e2e.ts`; `tests/live/` fuera). Un `tests/perf.e2e.ts` entra solo, y satisface `PR demo`.
- No existe ninguna medición de tiempos/bytes en `tests/`.

## Corrida real (copia en scratchpad)
- Build 31 s; `loading.e2e.ts` 4 passed en ~24 s con el entorno (load alto, tiempos pesimistas).
