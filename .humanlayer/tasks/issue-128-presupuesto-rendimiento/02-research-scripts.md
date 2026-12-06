# Research: scripts, API pública, Playwright, docs, build

## Scripts
- Dos estilos: TS con tsx (`scripts/build.ts`, `e2e-server.ts`, `plot-live-login.ts`, `lol-next-game.ts`, `byte-*.ts`) y `.mjs` (`pr-demo.mjs`, `plot-*-e2e.mjs`).
- Args: `parseArgs` de `node:util` (`lol-next-game.ts:12-20`) o `process.argv[2]`. Patrón testeable: `main(argv, env, deps)` exportado que devuelve el exit code, corre solo si es el archivo principal (`byte-ambiguous.ts:17,50-52`; test en `tests/byte-ambiguous.test.ts`).
- Uso en comentario de cabecera; errores con `console.error` y exit 2. Salida de texto plano con `padEnd` (`lol-next-game.ts:34`). Mensajes en español en `setup.ts`/`lol-next-game.ts`.
- Playwright como librería: `scripts/plot-live-login.ts:1-6` (`import {chromium} from '@playwright/test'`); URL base `process.env.PLOT_LIVE_URL ?? 'https://plot.cash'`.
- ESLint (`eslint.config.js:1-5`): recommended + tseslint recommended, `no-unused-vars` error con `^_`. `npm run lint` cubre `src components lib tests scripts public/*.js`.
- tsconfig `include`: `scripts/**/*.ts`, `tests/**/*.ts`, ... strict, `types:["node"]`, lib ES2023+DOM. `.mjs` queda fuera (por eso existe `scripts/pr-demo.d.mts`). `scripts/perf.ts` y `tests/perf.e2e.ts` entran sin cambios.
- Solo `@playwright/test ^1.64.1` (instalado 1.64.1). Chromium 1248 en `~/.cache/ms-playwright`.

## Endpoints públicos (`src/cloud/app.ts`, `provider-router.ts`)
- Sin auth: GET `/live` (`app.ts:114`), `/api/health` (consulta DB, `:115`), `/api/plot/v1/config` y `/packages` (`provider-router.ts:20-21`), `/api/plot/v1/markets` (`:37`, caché en memoria 3 s por filtro `?plotBroadcaster=`; `:18`), `/api/auth/config` (`:132`), `/api/google/config` (`:145`), `/api/twitch/config` (`:173`), `/api/channels` (`:236`), `/api/managed-wallet/blockhash` (`:138`).
- `/api/twitch/search` pega a Twitch (no sirve para latencia). `/api/managed-wallet/config` responde 503 sin provider.
- Con bearer: `/api/account/me`, `/api/points/me` (`:208`), `/api/plot/v1/account`, `/api/managed-wallet/usdc-balance`, `/api/twitch/bot/status`.
- Rate limit `/api/**`: 1200/min, auth 120/min (`app.ts:117-122`) → N muestras contra producción acotadas.
- `Cache-Control: no-store` en toda respuesta (`app.ts:58`). `/` sirve `landing.html`, `/app` sirve `app.html` (requiere `PLOT_SERVE_WEB=true`).

## Playwright 1.64.1
- No hay API de métricas: TTFB = `performance.getEntriesByType('navigation')[0].responseStart`; FCP = `getEntriesByType('paint')`; LCP/CLS con `PerformanceObserver({type, buffered:true})`. Registrar antes de navegar con `page.addInitScript` (usado en `tests/loading.e2e.ts:9`).
- CDP: `context.newCDPSession(page)`; `Emulation.setCPUThrottlingRate {rate}`; `Network.emulateNetworkConditions {offline, latency, downloadThroughput, uploadThroughput}` (bytes/s; marcada deprecated pero disponible).
- `devices['Pixel 8']` existe (412×839, DPR 2.625, isMobile). El ticket usa 360×740 → `page.setViewportSize({width:360,height:740})` (`tests/loading.e2e.ts:25`).

## Docs / PR demo
- `docs/*.md` en español, kebab-case, `#`/`##`, bloques bash. Análogo: `docs/bombadil.md` ("Correrlo", "Cuando falla").
- Check `PR demo` pasa si la PR agrega/modifica un `tests/**/*.e2e.ts` (`scripts/pr-demo.mjs:8`) → `tests/perf.e2e.ts` alcanza.
- `ci.yml:42-43`: `npm run build` y luego `bash scripts/with-postgres.sh npx playwright test`. No tocar `.github/workflows/`.

## Build
- `npm run build` → esbuild a `public/` (con chunks `public/chunks/[name]-[hash]`), Tailwind `public/points-ui.css`, y luego `dist/` (`dist/web` = `public` con `index.html`→`app.html`, `landing.html`→`index.html`, `?v=<sha>` en href/src).
- `scripts/e2e-server.ts:14-15` usa `PLOT_SERVE_WEB=true`, `PLOT_WEB_ROOT=dist/web`, 127.0.0.1:1358. El E2E requiere build previo.
- Sesión de fixture: no hay helper de servidor; los E2E usan `addInitScript(localStorage.setItem('pointsToken','a'.repeat(64)))` + `page.route('**/api/account/me', fulfill)` (`tests/loading.e2e.ts:9-11`). `tests/fixtures/phantom.ts:18` `signIn(page)` firma por el flujo real. La app lee `localStorage.pointsToken` (`src/ui/mobile-app.tsx:29`).
