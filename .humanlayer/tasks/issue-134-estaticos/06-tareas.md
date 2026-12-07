---
task: issue-134-estaticos
type: tareas
fuente: 04-spec-funcional.md, 05-spec-tecnica.md
---

# Tareas: estáticos más livianos y caché escrita en el repo (issue #134)

Verificación común al cerrar cada tarea de código: `npm run typecheck && npm run lint && npm run build`. Unitarios de un archivo: `bash scripts/with-postgres.sh npx tsx --test <archivo>`; todos: `bash scripts/with-postgres.sh npm test`. E2E (después de `npm run build`): `bash scripts/with-postgres.sh npx playwright test <archivo>`.

Reglas para todas: sin migraciones; no tocar `.github/workflows/`, ni las CSP ni las cabeceras de seguridad (05 §6); no agregar `encode` en Caddy; no tocar el orden de arranque ni el `import()` de Crossmint; no borrar originales (se mueven a `assets/`). Mobile-first: validar primero a 360 px y 320 px. Para buscar llamadores o referencias usar CodeGraph (`codegraph callers`, `codegraph query`) antes de grep amplio.

## Grupos y dependencias

- **T-1 Fuentes (independiente).** Archivos y estado propios (`public/fonts/`, `@font-face`, `scripts/optimize-fonts.ts`). Puede ir en paralelo con todo.
- **Grupo A (un implementador, en orden): T-2 → T-3 → T-4.** T-3 y T-4 usan `IMMUTABLE`/`REVALIDATE`/`HASHED_ASSET_PATTERN` que crea T-2; T-4 agrega casos a `tests/static-release.e2e.ts` que crea T-3 y verifica el HTML que arma T-3. T-3 es una sola tarea a propósito: versión por contenido, reescritura de HTML/CSS, `<meta plot-assets>`, `brand.ts`, wordmark y `modulepreload` escriben el mismo estado (qué nombre tiene cada archivo publicado) y cambian la misma interfaz.
- **T-4 espera además a T-1** (los presupuestos de fuente se miden con las fuentes nuevas).
- **T-5 Documentación (independiente).** Solo depende del texto de las specs; los números exactos de presupuesto se citan desde `tests/perf-budget.ts`, no se copian.
- **T-6 Post-merge.** Medición en producción, comentario en la PR e issue de seguimiento. Depende del deploy de todo lo anterior.

Archivo compartido entre grupos: `package.json`/`package-lock.json` (T-1 agrega `subset-font` y `assets:fonts`; T-3 agrega `sharp`, `assets:images` y `assets`). Son líneas distintas; si se integran por separado, resolver el lock con `npm install`.

## T-1 · Subset de fuentes y TTF fuera del release
- **Archivos:** `scripts/optimize-fonts.ts` (nuevo), `package.json` + `package-lock.json` (`subset-font` 2.10.0 exacta en devDependencies, script `assets:fonts`), `assets/fonts/` (`git mv` de `public/fonts/inter.woff2`, `public/fonts/space-grotesk.woff2` originales, `inter.ttf`, `fraunces.ttf`, `space-grotesk.ttf`), `public/fonts/inter.woff2` y `public/fonts/space-grotesk.woff2` (salida del subset), `public/showcase-fonts/space-grotesk.ttf` (borrar tras `cmp` con `assets/fonts/space-grotesk.ttf`), `src/ui/theme.css`, `src/ui/plot.css`, `src/ui/resolution-card.css`, `public/mobile-app.css` (rangos de `font-weight`), `public/bet-input-options.html` (TTF → WOFF2), `public/explorations/21st-concepts.css` (Fraunces → `fraunces.woff2`), `public/payout-showcase.css` (→ `/fonts/space-grotesk.woff2`), `tests/static-assets.test.ts` (nuevo).
- **Estado que escribe:** los bytes de `public/fonts/*.woff2` y los `@font-face`.
- **Specs:** 05 §2.6 (`optimize-fonts.ts`), §4 (puntos de `@font-face`, showcases y `git mv` de fuentes), D-1, D-2 del diseño. 04 CA-5, CA-7, CA-8, CA-9 (fuentes), CA-19 (fuentes).
- **Hecho cuando:** `npm run assets:fonts` regenera ambas fuentes idénticas a lo commiteado; pasan `fonts for / and /app weigh less than 60 KB`, `font faces declare 400 800 and 400 700 with swap`, `OFL licenses are still published`, `every character the UI writes is in FONT_TEXT`, `subsetting the sources reproduces the committed fonts byte for byte`, `no ttf is published in public/fonts or public/showcase-fonts`. `grep -rn "\.ttf" public src components` solo devuelve `archivo-black.ttf`. Los `.txt` de licencia siguen donde estaban.
- **Verificación:** `npm run assets:fonts && git diff --exit-code public/fonts && bash scripts/with-postgres.sh npx tsx --test tests/static-assets.test.ts && npm run typecheck && npm run lint && npm run build`.
- **Depende de:** nada.

## T-2 · Política de caché en Caddy y Express
- **Archivos:** `src/cloud/static-cache.ts` (nuevo), `src/cloud/app.ts` (opciones de `express.static` en la línea ~261 y `Cache-Control` en las rutas HTML de las líneas ~255–260), `deploy/Caddyfile` (solo el bloque de 05 §2.5), `tests/static-cache.test.ts` (nuevo), `tests/static-cache.e2e.ts` (nuevo).
- **Estado que escribe:** la cabecera `Cache-Control` de estáticos y HTML (las tres cadenas viven en `static-cache.ts`).
- **Specs:** 05 §1.3, §2.4, §2.5, §6; D-10, D-11, D-12 del diseño. 04 CA-12, CA-13, CA-14, CA-17.
- **Hecho cuando:** pasan `the Caddyfile carries the same pattern and policies`, `staticCacheControl classifies paths`, `security headers in the Caddyfile are unchanged`, `the Caddyfile has no encode`, `a missing hashed name is 404 without immutable`, `unhashed paths still exist and revalidate`, `html routes revalidate and api keeps no-store`. `tests/content-security-policy.e2e.ts`, `tests/content-security-policy.test.ts` y `tests/config-cache.e2e.ts` siguen verdes sin cambios. El sha256 de las cabeceras de seguridad del test se calcula sobre el `Caddyfile` de `main` antes de editarlo.
- **Verificación:** `bash scripts/with-postgres.sh npx tsx --test tests/static-cache.test.ts && npm run build && bash scripts/with-postgres.sh npx playwright test tests/static-cache.e2e.ts tests/content-security-policy.e2e.ts tests/config-cache.e2e.ts && npm run typecheck && npm run lint`. Si hay `caddy` 2.11.x a mano: `caddy validate --config deploy/Caddyfile --adapter caddyfile`.
- **Depende de:** nada. **Grupo A (lo usan T-3 y T-4).**

## T-3 · Versión por contenido, HTML/CSS reescritos, marca y `modulepreload`
- **Archivos:** `scripts/static-release.ts` (nuevo), `scripts/build.ts`, `scripts/optimize-images.ts` (nuevo), `package.json` + `package-lock.json` (`sharp` 0.35.0 exacta, scripts `assets:images` y `assets`), `src/brand.ts`, `src/ui/components/balloon-wordmark.tsx`, `src/ui/components/balloon-renderer.ts` (y todo llamador de `animateBalloonWordmark` y de `plotBrand`, buscado con CodeGraph), `public/landing.html`, `public/index.html` (preload de Inter, fuera `?v=`), `public/streamer.html`, `public/shared-market-preview.html`, `public/operador/lol/index.html` (fuera `?v=`), `public/{beta,privacy,bot-setup,waitlist-success,waitlist-error}.html` (logo → `plot-logo.webp` 480×212), `public/brand/plot-wordmark-{525,1050,1575}.webp` (nuevos), `assets/brand/` (`git mv` de `plot-logo-transparent.png`, `plot-logo.jpg`, `mascot-watching.png`, `plot-wordmark.jpg`), artefactos regenerados de `public/` (`*.js`, `chunks/`, `points-ui.css`), `tests/static-release.test.ts` (nuevo), `tests/static-release.e2e.ts` (nuevo), `tests/static-assets.test.ts` (solo agrega `wordmark variants have the declared widths`), `tests/landing.e2e.ts`, `tests/balloon-wordmark.e2e.ts`, `tests/brand.e2e.ts` y `tests/design-system.e2e.ts` (solo lo que cite el JPG, el PNG o `?v=`).
- **Estado que escribe:** el nombre publicado de cada archivo (`Map` del build), el `<head>` de cada HTML del release (preloads, `modulepreload`, `<meta plot-assets>`) y las URLs que pide el JS.
- **Specs:** 05 §1.1, §1.2, §2.1, §2.2, §2.3, §2.6 (`optimize-images.ts`), §3 completo, §4 (HTML fuente y `git mv` de marca), §5; D-3 a D-9, D-14, D-17 del diseño (incluye los bloques "Patterns to follow" de marca, wordmark y versionado). 04 CA-3, CA-4, CA-6, CA-10, CA-11 (nombres con hash y sin `?v=`), CA-19 (marca), CA-21, CA-22.
- **Antes de cambiar nada:** medir en `main` la bounding box del wordmark a 320, 360, 768 y 1280 px y fijarla en el test de CA-4; sacar capturas a 360 y 320 px de `/` y `/app` en `test-results/issue/before-*` para T-4.
- **Hecho cuando:** `npm run build` termina sin errores y `grep -rn '?v=' dist/web --include=*.html` no devuelve nada; `dist/web/app.html` tiene 19 `modulepreload` (o los que dé la clausura actual) y `dist/web/index.html` ninguno; pasan los tests de T-3 listados en 05 §9 (filas CA-3, CA-4, CA-6, CA-9 imágenes, CA-10, CA-11 sin el de `immutable`, CA-21, CA-22). `npm run assets:images` regenera los tres WebP. Con la red emulada en 4G lenta, el wordmark se pide junto con el CSS (no después de `landing.js`).
- **Verificación:** `bash scripts/with-postgres.sh npx tsx --test tests/static-release.test.ts tests/static-assets.test.ts && npm run typecheck && npm run lint && npm run build && bash scripts/with-postgres.sh npx playwright test tests/static-release.e2e.ts tests/landing.e2e.ts tests/balloon-wordmark.e2e.ts tests/brand.e2e.ts tests/design-system.e2e.ts`.
- **Depende de:** T-2. **Grupo A.**

## T-4 · Integración: smoke, `immutable` de punta a punta, presupuestos y capturas
- **Archivos:** `deploy/smoke.sh`, `tests/static-release.e2e.ts` (agrega `every hashed asset of / and /app is 200 and immutable`, `heavy files are out of the release`, `showcases and static pages load without 404s`), `tests/perf-budget.ts`.
- **Estado que escribe:** los límites de `perfBudget` (font de los cuatro escenarios, image de `landingAnon` y `landingSession`).
- **Specs:** 05 §5, §9 (filas CA-11 `immutable`, CA-16, CA-18, CA-19 E2E, CA-20); D-12 (smoke), D-13, D-15 del diseño; regla de `docs/performance.md` ("medido × 1,05, hacia arriba al KB"). 04 CA-11, CA-16, CA-18, CA-19, CA-20.
- **Smoke:** mantener el loop actual (`/ /app /privacy /release.json /mobile-app.js`); agregar `curl -fsS -D - -o /dev/null` a `/` y `/app` con `grep -qi '^cache-control: public, max-age=0, must-revalidate, s-maxage=60'`, y para cada `href`/`src` con hash extraído del HTML de `/` y `/app` (`grep -oE '(href|src)="/[^"]+"'` filtrado por el patrón de hash), 200 con `^cache-control: public, max-age=31536000, immutable`. Mensaje de error que nombre la ruta.
- **Presupuestos:** correr `tests/perf.e2e.ts` con los límites de fuente e imagen en 1, leer el JSON y aplicar la regla (esperado ≈ 43 KB font, ≈ 34 KB image de la landing). No subir ningún otro límite; si alguno se pasa, investigar antes.
- **Hecho cuando:** pasan los tres E2E nuevos y `tests/perf.e2e.ts` con los límites bajados; `bash -n deploy/smoke.sh` sin errores; capturas `after-*` a 360 y 320 px de `/` y `/app` en `test-results/issue/` sin diferencias visibles contra `before-*` (CA-20).
- **Verificación:** `npm run build && bash scripts/with-postgres.sh npx playwright test tests/static-release.e2e.ts tests/perf.e2e.ts && bash -n deploy/smoke.sh && bash scripts/with-postgres.sh npm test && bash scripts/with-postgres.sh npx playwright test`. El smoke real corre en el job `images` de CI.
- **Depende de:** T-3 (y por él T-2) y T-1. **Grupo A.**

## T-5 · Documentación
- **Archivos:** `docs/performance.md`, `docs/deployment/plot-cash-20261129.md`, `DESIGN.md`.
- **Estado que escribe:** ninguno.
- **Specs:** 05 §5 (encolado), §7; D-10, D-13, D-16 del diseño. 04 CA-15, CA-23.
- **Contenido mínimo:** en `docs/performance.md`, sección "Caché de estáticos" (tabla de políticas, regla "todo asset referenciado lleva hash; el JS usa `assetUrl`"), y cómo medir transferencia y LCP en producción con `npm run perf -- https://plot.cash/` y por qué el E2E no mide bytes comprimidos. En `docs/deployment/plot-cash-20261129.md`, sección "Caché": política, "sin Cache Rule el HTML sigue `DYNAMIC` y todo funciona", y la Cache Rule **opcional** (expresión: host `plot.cash` excluyendo `/api/`, `/auth/`, `/live`, `/waitlist`, `/release.json`; Eligible for cache; Edge TTL: usar `Cache-Control` del origen; Browser TTL: Respect origin; riesgo de 404 durante ≤ 60 s tras un deploy; verificación `curl -sI https://plot.cash/ | grep -i cf-cache-status` → `HIT` en la segunda petición). En `DESIGN.md`, fila del wordmark (WebP 525/1050/1575 con `srcset`), logo transparente → `plot-logo.webp`, y "regenerar fuentes e imágenes: `npm run assets` desde `assets/`".
- **Hecho cuando:** cada punto de CA-15 y CA-23 está en el texto.
- **Verificación:** revisión manual contra 04 CA-15 y CA-23.
- **Depende de:** nada.

## T-6 · PR, encolado, medición en producción e issue de seguimiento
- **Archivos:** ninguno del repo.
- **Specs:** 04 CA-1, CA-2; 05 §5 (encolado); Q1 resuelta en A del diseño.
- **Pasos:**
  1. La PR lista "Pasos manuales de despliegue: ninguno (la Cache Rule de Cloudflare es opcional, ver `docs/deployment/plot-cash-20261129.md`)" y lleva las capturas antes/después de T-4. Se encola con `gh pr merge <PR> --merge --auto`.
  2. Antes de encolar, abrir el seguimiento con `gh issue create` (sin label `agent:ready`): "Landing: sacar `landing.js` del camino crítico del LCP (≤ 2,0 s en 4G lenta + CPU ×4)", con la tabla de Q1 del diseño como contexto (h1 en HTML estático o diferir React/WebGL). Enlazarlo desde la PR y desde el issue #134.
  3. Después del deploy automático: `npm run perf -- https://plot.cash/` y comentario en la PR con transferido de `/` (CA-1, ≤ 250 KB), LCP de `/` (CA-2, "parcial", contra 3,4 s), y `curl -sI` de `/`, `/app` y un asset con hash mostrando `Cache-Control`.
  4. Si CA-1 no se cumple, comentarlo en el issue #134 con la cifra y no cerrar ese criterio.
- **Depende de:** merge y deploy de T-1 a T-5.
