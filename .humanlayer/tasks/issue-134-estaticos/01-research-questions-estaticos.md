---
type: research-questions
repo: plotcash/twitch-predict
git_commit: f7241d2
---
# Preguntas de research: archivos estáticos (imágenes, fuentes, módulos, caché)

## A. Imágenes y fuentes
1. ¿Qué páginas de `public/*.html` (y `public/pitch`, `public/operador`) referencian cada archivo de `public/brand/` y `public/fonts/`, `public/showcase-fonts/` (por `<img>`, `<link>`, `@font-face`, CSS `url()`, JS/TSX en `src/ui`)? ¿Cuáles no los referencia nadie?
2. ¿Cómo se declara y precarga hoy la imagen de la landing (`plot-wordmark.jpg`): tag, atributos, tamaño intrínseco, a qué ancho CSS se muestra a 360/320/tablet/desktop? ¿Hay otras imágenes en el primer render de `/` y `/app`?
3. ¿Qué `@font-face` hay (en `src/ui/theme.css`, `public/*.css`, `public/mobile-app.css`, landing) — familias, pesos, formatos, `font-display`, rutas? ¿Qué fuentes y pesos se usan realmente en `/` y `/app` (selectores `font-family`/`font-weight`)? ¿Qué rango de caracteres (idiomas del copy, símbolos) aparece en esas páginas?
4. ¿Qué herramientas hay en el repo / `node_modules` / la máquina para convertir imágenes (sharp, squoosh, imagemagick, cwebp, avifenc) y para hacer subset de fuentes (fonttools/pyftsubset, glyphhanger, subset-font)? ¿Qué versiones? ¿Cómo corre el build en CI y en el Dockerfile (¿hay acceso a esas herramientas?)? ¿Qué licencias OFL están publicadas y dónde?

## B. Build y grafo de módulos
5. ¿Qué hace `scripts/build.ts` paso a paso: qué entradas esbuild, `chunkNames`, `splitting`, carpetas de salida (`public`, `dist/public`, `dist/web`), reescritura de `?v=`? ¿Qué archivos acaban en `dist/web` y cuáles de `public/` son usados por páginas públicas?
6. ¿Cómo es el grafo de imports de `public/mobile-app.js` y `public/landing.js` tras el build (imports estáticos vs `import()` dinámicos), cuántos niveles de descubrimiento, y qué chunks importa cada entrada estáticamente? ¿Se puede obtener de la metafile de esbuild?
7. ¿Qué HTML hay (`public/index.html`→`app.html`, `landing.html`→`index.html`, otros) y cómo referencian scripts/CSS/fuentes/imágenes en `<head>`? ¿Dónde hay versiones manuales (`?v=english-1`)?

## C. Servido, caché y pruebas
8. ¿Qué cabeceras de caché y compresión pone hoy cada capa: `deploy/Caddyfile`, `express.static` en `src/cloud/app.ts`, `sendFile` de HTML? ¿Cómo se sirve `dist/web` en producción (Dockerfile web, Caddy) y qué sirve el servidor de pruebas Playwright (`playwright.config.ts` webServer)?
9. ¿Qué verifican `tests/content-security-policy.e2e.ts`, `tests/perf.e2e.ts`, `tests/perf-budget.ts`, `deploy/smoke.sh` y los tests de caché existentes? ¿Cuáles son los presupuestos actuales y las mediciones del issue #128 (`.humanlayer/tasks/issue-128-presupuesto-rendimiento/`) y #130?
10. ¿Cómo es el flujo de despliegue (workflows en `.github/workflows/`, `deploy/`): qué imagen web se construye, `release.json`, cómo se verifica el despliegue? ¿Qué documentación hay sobre Cloudflare (docs/, deploy/README)?

## Key Context Pointers
- `scripts/build.ts`, `deploy/Caddyfile`, `deploy/smoke.sh`, `src/cloud/app.ts:259`, `tests/perf.e2e.ts`, `tests/perf-budget.ts`, `tests/content-security-policy.e2e.ts`, `playwright.config.ts`, `Dockerfile`, `src/ui/theme.css`, `public/mobile-app.css`, `public/landing.html`, `public/index.html`, `public/brand/`, `public/fonts/`, `public/showcase-fonts/`.
