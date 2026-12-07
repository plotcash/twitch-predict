---
type: research
topic: servido, caché y pruebas de estáticos
git_commit: f7241d2
---
# Research: servido, caché y pruebas (Q8–Q10)

## Q8. Cabeceras por capa
- Playwright webServer: `playwright.config.ts:3` → `tsx scripts/e2e-server.ts`, espera `/api/health`, baseURL `http://twitch-predict.localhost:1358`. `scripts/e2e-server.ts:15` pasa `PLOT_SERVE_WEB=true`, `PLOT_WEB_ROOT=dist/web`; usa Express (`src/cloud/app.ts`) con Postgres desechable. Los E2E necesitan `npm run build` previo (`docs/performance.md:12`).
- `webRoot` (`src/cloud/app.ts:53`): `PLOT_WEB_ROOT ?? (existsSync('dist/web/app.html') ? 'dist/web' : 'public')`.
- Rutas (`src/cloud/app.ts:243-261`): `/`, `/landing`, `/landing.html` → `sendFile('landing.html')` (:257); `/app`, `/app.html` → `sendFile(appHtml)` (:260); `/operador/lol`, `/overlay/...` por sendFile; resto `express.static(webRoot,{index:false})` (:261).
- Express: middleware global `src/cloud/app.ts:62` pone `Cache-Control: no-store`, nosniff, Referrer-Policy en TODA respuesta, estáticos incluidos. `send` solo pone Cache-Control si no estaba puesta; `serve-static` usa maxAge 0 (express 5.3.0, send 1.2.1, serve-static 2.2.1). `send` agrega ETag y Last-Modified. No hay dependencia `compression`: el servidor de prueba no comprime. CSP: `src/cloud/app.ts:63` vía `contentSecurityPolicyForPath` (`src/content-security-policy.ts:18`).
- Caddy (producción): `Dockerfile:15-22` imagen `caddy:2.11.9-alpine`, copia `deploy/Caddyfile` y `/app/dist/web` → `/srv`, escribe `/srv/release.json`, `USER 1000:1000`. Caddyfile: cabeceras globales nosniff, Referrer-Policy no-referrer, Permissions-Policy (:10-14); CSP por ruta (:16 y :18 `/pitch`); Referrer-Policy same-origin en landing (:20); `Cache-Control no-store` solo en `/downloads/*` (:21). Sin `encode` ni Cache-Control para estáticos/HTML. `file_server` manda ETag/Last-Modified. Rutas: `/overlay/twitch/<login>`→`/streamer.html` (:36-40), `/app`→`/app.html` (:51-55), `/byte`→`/byte.html`, resto `try_files {path} {path}.html {path}/index.html` (:56-59). `Dockerfile:31` la imagen API también copia `dist/web`.
- Precedente de tests de cabeceras: `tests/config-cache.e2e.ts:11,15,16` (`response.headers()['cache-control']`), `tests/content-security-policy.e2e.ts:5`, `tests/config-cache.test.ts:18` (fetch unit). Contra el Caddyfile no hay ninguna prueba; `caddy` y `docker` no están en esta máquina; ningún workflow usa `caddy validate`. CI job `images` (`ci.yml:70-81`) construye la imagen web y corre `deploy/smoke.sh`.

## Q9. Qué verifica cada test
- `tests/content-security-policy.e2e.ts`: un test, `goto('/components.html')`, exige `style-src 'self' 'sha256-bcX2…='` sin `unsafe-inline`, que el shader de Paper aplique estilos, sin violaciones y que un `<style>` inline quede bloqueado. No mira Cache-Control.
- `tests/perf.e2e.ts` (Pixel 8, 360×740): `measureLoad` cuenta requests y suma largo del body sin comprimir por tipo (script/stylesheet/font/image) con `networkidle`; 4 escenarios (landing anon/sesión, app anon/sesión) con `expect.soft` contra `perfBudget.load` + un test de /api/** en 30 s. No lee cabeceras ni bytes transferidos.
- Presupuestos `tests/perf-budget.ts:7-15` (KB = 1024 B; regla en `docs/performance.md:45`: medido ×1,05 y requests ×1,10):

| Escenario | requests | script | stylesheet | font | image |
|---|---|---|---|---|---|
| landingAnon / landingSession | 10 | 259 KB | 81 KB | 217 KB | 294 KB |
| appAnon | 33 | 741 KB | 145 KB | 217 KB | 61 KB |
| appSession | 37 | 741 KB | 145 KB | 217 KB | 18 KB |
  API en /app con sesión: tope 15 requests en 30 s.
- `deploy/smoke.sh:6-20`: arranca imagen web restringida; `curl -f` a `/`, `/app`, `/privacy`, `/release.json`, `/mobile-app.js` (solo 2xx, no cabeceras).
- No hay tests de caché de estáticos. Únicos Cache-Control de estáticos: `no-store` global de Express (:62) y `/downloads/*` en Caddy (:21).
- #128 mediciones (`.humanlayer/tasks/issue-128-presupuesto-rendimiento/02-research-e2e.md:17-18`): `/`: landing.js 252 KB, inter.woff2 211 KB, plot-wordmark.jpg 269 KB, plot-logo.webp 18 KB; `/app`: mobile-app.js 240 KB + 22 chunks (~725 KB), mascot-watching.webp 41 KB. Bytes sin comprimir.

## Q10. Despliegue
- `ci.yml` (PR y merge_group): `check` (typecheck, lint, build, npm test), `e2e` (build + playwright), `bombadil`, `images` (imagen API y `--target web` + `deploy/smoke.sh`).
- `release.yml` (push a main): construye `plot:<sha>` y `plot-web:<sha>` con `RELEASE_SHA`, corre smoke, publica y mueve el tag `plot-web:production` (dispara el deploy); job `live` (si `vars.PLOT_AUTO_DEPLOY=='true'`) espera `https://plot.cash/release.json` con el SHA y `/api/health`.
- `deploy/plot-deploy.sh` en la VM `apps-prod`, timer cada minuto: pull `plot-web:production`, avanza solo si el commit está ahead/identical, pg_dump si hay migraciones, levanta api+worker, espera healthy y luego `plot-web`; rollback si falla.
- Cloudflare: `docs/deployment/plot-cash-20261129.md:9-11` plan Free, proxied hacia Cloudflare Tunnel; `:42` Cache Rule opcional solo para 4 endpoints de config de la API. No hay documentación de caché de estáticos/HTML/compresión en Cloudflare. CSP permite `https://static.cloudflareinsights.com`.

## Open Questions
- Cabeceras reales de plot.cash (Cloudflare puede agregar compresión/`cf-cache-status`).
- El servidor E2E no se ejecutó (necesita Postgres); las cabeceras de Express salen de leer el código.
- Producción sirve `dist/web` con Caddy (según Dockerfile web y Caddyfile).
