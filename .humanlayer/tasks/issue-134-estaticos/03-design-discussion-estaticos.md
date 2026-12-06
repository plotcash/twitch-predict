---
task: issue-134-estaticos
type: design-discussion
repo: plotcash/twitch-predict
branch: agent/issue-134-estaticos-bajar-el-peso-de-imagenes-y-fu-q74o
sha: 8f19f571a0ad55b08be30ef481204f0e614a60d4
---

# Design discussion: estáticos más livianos y caché escrita en el repo

## Summary of change request
La landing baja 604 KB en la primera visita y el 78 % son dos archivos: el wordmark en JPG (264 KB) y la Inter variable completa (207 KB). `/app` descubre sus chunks de JS en dos tandas. La caché de estáticos la decide Cloudflare (4 h para todo, HTML sin política) porque ni Caddy ni el build la definen, e imágenes y fuentes no llevan versión en la URL. El cambio achica imágenes y fuentes, precarga lo que necesita el primer render, declara los chunks desde el HTML, versiona por contenido todo lo que el HTML referencia y escribe la política de caché en el `Caddyfile` (y la misma en el servidor de prueba).

## Current State
- Al abrir la landing en el celular, el texto aparece cuando termina de bajar y ejecutarse el JS de la página. El wordmark "Plot!" recién se pide después, porque lo inserta ese JS, y pesa 264 KB en un tamaño de 1792 px aunque a 360 px se ve a 525 px CSS. Medido hoy en producción con `npm run perf` desde ovh-agents: 605 KB transferidos, LCP 2,96 s con TTFB 1,47 s (el ticket midió 3,4 s desde otra ubicación).
- La fuente de lectura baja completa (todos los alfabetos y pesos de 100 a 900) y se descubre desde el CSS, tarde. Hasta que llega, el texto se dibuja con la fuente del sistema y se mueve al cambiar (CLS 0,068 medido en el prototipo y en producción).
- En `/app` el navegador baja el JS de entrada, lo lee y recién ahí pide 19 chunks más. Cuando la app pide Crossmint, baja otra tanda de 9.
- Una visita repetida revalida cada 4 h todo lo estático, aunque los chunks y los CSS/JS de entrada ya tienen versión por contenido. Imágenes y fuentes no tienen versión en la URL. El HTML no tiene política explícita.
- Las páginas estáticas (privacidad, beta, bot, waitlist) piden un PNG del logo de 822 KB que `brand-ui.js` reemplaza enseguida por el WebP de 17 KB. El release publica TTF de hasta 877 KB que solo usan dos showcases y que tienen su WOFF2 equivalente.

## Desired End State
- **Landing, primera visita** (Pixel 8, 360 px): unos 166 KB transferidos (≤ 250 KB). Prototipo: 151,7 KB con Inter de 26,8 KB, y la Inter elegida pesa 14,7 KB más. El wordmark llega en WebP: 3,5, 8,3 o 14,7 KB según la densidad. Inter es la única fuente que baja y pesa 41,5 KB.
- **Fuentes**: Inter y Space Grotesk suman 60 112 B = 58,7 KB (KB = 1024 B, convención del repo) y quedan con `font-display:swap`. La Inter se precarga en `/` y `/app`. Las licencias OFL siguen publicadas en el mismo lugar.
- **Imagen LCP**: `srcset` con candidatas 525w/1050w/1575w (1×, 2× y 3× del ancho que se muestra a 360 px), `sizes` igual al layout, `width`/`height`, `fetchpriority="high"` y un `<link rel=preload as=image imagesrcset>` en el `<head>` que la vuelve descubrible desde el HTML. La textura WebGL usa la misma `<img>`, así que se baja una sola vez.
- **Módulos**: el `<head>` de cada HTML que el build procesa declara `modulepreload` de la clausura estática de su entrada, calculada desde el metafile de esbuild. En `/app` el navegador pide los 19 chunks en la misma tanda que `mobile-app.js` (prototipo: todos arrancan en 613 ms, contra 1937 ms hoy). La landing no tiene chunks y no lleva ninguno.
- **Versionado**: todo CSS, JS de entrada, imagen y fuente que referencia el HTML o un CSS se publica con el hash en el nombre (`points-ui.3f2a9c0d1b4e.css`). Ya no se emite `?v=`. Los originales sin hash siguen en `dist/web`, para `smoke.sh`, los harness de E2E y los HTML viejos en caché.
- **Caché** (Caddy y el servidor de prueba emiten lo mismo):

| Respuesta | `Cache-Control` |
|---|---|
| Nombre con hash (`/chunks/*-XXXXXXXX.js` o `*.<12 hex>.<ext>`), 2xx/304 | `public, max-age=31536000, immutable` |
| Nombre con hash que no existe (404) | sin cabecera (no se guarda un año un 404) |
| HTML y todo otro estático sin hash, redirects estáticos y `release.json` | `public, max-age=0, must-revalidate, s-maxage=60` |
| `/api/*`, `/auth/*`, `/live`, `/waitlist`, `/downloads/*` | sin cambios (los decide Express, o el `no-store` de Caddy en `/downloads`) |

- El navegador revalida el HTML en cada carga (304 barato con ETag), así que un despliegue se ve en la siguiente. Cloudflare *puede* guardar el HTML 60 s, pero solo si se crea la Cache Rule opcional documentada en `docs/deployment/`. Sin la regla, Cloudflare lo sigue pasando como `DYNAMIC`.
- Las cabeceras de seguridad y las dos CSP del `Caddyfile` y de `src/content-security-policy.ts` no cambian. Precargas y `modulepreload` son del mismo origen, así que entran en `default-src`/`script-src`/`img-src 'self'`.
- Salen de `dist/web`: `plot-logo-transparent.png`, `plot-logo.jpg`, `mascot-watching.png`, `plot-wordmark.jpg`, los tres `.ttf` de `public/fonts` y `showcase-fonts/space-grotesk.ttf`. Se mueven a `assets/` y no se borran. Showcases y `/pitch` siguen funcionando.
- Presupuestos (regla medido × 1,05): `font` 217 → 43 KB en los cuatro escenarios; `image` de la landing 294 → 34 KB. El resto queda igual. El implementador fija los números exactos con la regla de `docs/performance.md`.

## What we're not doing
- No tocamos el orden de arranque ni cuándo se carga Crossmint. El `import()` de `crossmint-runtime` y sus 8 chunks siguen igual (ver Decisión 9).
- No achicamos `landing.js` ni `mobile-app.js` ni sus chunks: el peso del JS es del issue de arranque (ver Q1).
- No agregamos `encode` en Caddy (ver Decisión 11).
- No convertimos `mascot-waiting.png`/`mascot-celebrating.png` (155 y 219 KB, estados de error y vacío de `/app`) ni achicamos `plot-logo.webp`/`mascot-watching.webp` con `srcset`. No están en los escenarios medidos ni en los criterios; quedan como seguimiento.
- No sacamos `chameleon-poses.png` (1,28 MB) ni `archivo-black.ttf` (91 KB): los usan `explorations/21st-concepts` y `payout-showcase`, que son páginas públicas.
- No creamos la Cache Rule de Cloudflare desde el repo (no hay IaC de Cloudflare). No tocamos `.github/workflows/`.
- No hacemos subset de Fraunces: no la cargan ni `/` ni `/app` (DESIGN.md la da por retirada).
- No agregamos un medidor de bytes comprimidos al E2E (ver Decisión 13).

## Proposed End State Architecture

```mermaid
flowchart TD
 subgraph manual["npm run assets (a mano, salida commiteada)"]
  S1[assets/fonts/inter.woff2 original] -->|subset-font| F1[public/fonts/inter.woff2 41,5 KB]
  S2[assets/fonts/space-grotesk.woff2 original] -->|subset-font| F2[public/fonts/space-grotesk.woff2 18,6 KB]
  S3[assets/brand/plot-wordmark.jpg] -->|sharp| W[public/brand/plot-wordmark-525/1050/1575.webp]
 end
 subgraph build["npm run build (scripts/build.ts)"]
  E[esbuild metafile:true] --> C[clausura estática por entrada]
  P[cp public dist/web] --> V["publish(path): hash + copia name.HASH.ext"]
  V --> CSS[reescribe url() en CSS]
  CSS --> H["HTML: meta plot-assets + preloads + modulepreload, reescribe href/src a nombres con hash"]
  C --> H
 end
 H --> D[dist/web]
 D --> Caddy["Caddy: @hashed immutable / @revalidate"]
 D --> Express["express.static + rutas HTML: misma política (static-cache.ts)"]
```

(Diagrama en mermaid. Este harness de subagente no tiene mecanismo visual.)

### Forma de los datos (primero)

**1. Qué versión de cada archivo es la actual.** Cruza `scripts/build.ts`, los HTML, los CSS, el JS (`src/brand.ts`, `balloon-wordmark.tsx`) y los dos servidores. Dos formas consideradas:

- **Forma A: `?v=<hash>` en todas las URLs y hashes horneados en el JS** con `define` de esbuild (`__PLOT_ASSETS__`). Es la extensión directa de lo que hay.
  - Con `immutable`, un HTML viejo que pide `landing.js?v=viejo` al origen nuevo recibe el contenido nuevo bajo la URL vieja, y Cloudflare lo guarda un año. El prototipo de Caddy lo confirma: la ruta sin hash sirve lo que haya. Eso pasa en el cambio de contenedor, o con HTML en Cloudflare. Un rollback a ese contenido seguiría sirviendo el JS nuevo en esa PoP. Rompe "sin mezclar HTML viejo con chunks nuevos".
  - El `define` mete el hash de cada imagen dentro de los bundles. Cambiar el logo invalida los 240 KB de `mobile-app.js`, y el `public/landing.js` commiteado referenciaría archivos que no existen en `public/`.
  - Reescribir URLs en el JS ya emitido rompería la regla de que el hash del nombre de un chunk refleja su contenido.
- **Forma B (elegida): hash en el nombre, y el HTML es el único dueño de qué archivo es el actual.**
  ```ts
  // scripts/static-release.ts (funciones puras, testeables sin build)
  export const hashedName=(path:string,bytes:Uint8Array):string; // '/fonts/inter.woff2' → '/fonts/inter.3f2a9c0d1b4e.woff2' (sha256, 12 hex)
  export function rewriteCssUrls(css:string,cssPath:string,publish:(path:string)=>string|undefined):string; // resuelve url() relativas/absolutas; deja data:, http(s): y lo que no existe
  export function rewriteHtmlRefs(html:string,publish:(path:string)=>string|undefined):string;           // href/src="/x.(css|js|webp|png|jpg|svg|woff2|ttf|avif)" (+ ?v= viejo) → nombre con hash
  export function staticClosure(metafile:Metafile,entryOut:string):string[];                             // solo kind 'import-statement', recursivo; '/chunks/x.js'
  export function injectHead(html:string,tags:string[]):string;                                          // antes de </head>
  // build.ts: const publish=memo((path)=>{hash dist/web+path; cp a hashedName; return nombre}) — una instancia por build
  ```
  ```ts
  // src/brand.ts
  /** URL publicada de un archivo de public/: su copia con hash si el HTML la declara (release), la ruta tal cual si no (tests, harness). */
  export function assetUrl(path:string):string; // lee una vez <meta name="plot-assets" content='{"/brand/plot-logo.webp":"/brand/plot-logo.<h>.webp",…}'>
  export const wordmarkWidths=[525,1050,1575] as const;
  export const brandAssetPaths:readonly string[]; // logo + 3 wordmarks: lo único que el JS pide por ruta
  export function wordmarkImage(url:(path:string)=>string):{src:string;srcSet:string;sizes:string;width:number;height:number};
  export const plotBrand:{logo:string;label:'Plot!';width:480;height:212;wordmark:ReturnType<typeof wordmarkImage>};
  ```
  - Un solo dueño por estado. `publish` (build) decide nombres. El HTML, que es lo único que se revalida, declara cuáles son los actuales: links, preloads y el `<meta plot-assets>` para el JS. Los bundles no llevan hashes ajenos y su contenido no cambia si cambia una imagen.
  - Quien llama sabe menos: React y `brand-ui.js` piden `assetUrl('/brand/plot-logo.webp')` y nada más. El build arma el preload con el mismo `wordmarkImage`, así que el `srcset` del preload y el de la `<img>` salen del mismo código.
  - Un HTML viejo que pide un nombre con hash borrado recibe 404 sin `immutable` (prototipo de Caddy), nunca contenido equivocado guardado un año.
  - Sin `<meta>` (Node, harness de E2E, `public/` servido sin build), `assetUrl` devuelve la ruta sin hash, que sigue existiendo.

**2. Textura del wordmark.** Hoy `balloon-renderer.ts:106` hace `new Image()` con la URL del JPG.
- **Forma A:** el renderer arma su propia URL (`plotBrand.wordmark.src` o `currentSrc`). Necesita conocer URLs y densidades, y puede bajar una candidata distinta de la `<img>`.
- **Forma B (elegida):** `animateBalloonWordmark(root,canvas,image:HTMLImageElement,paused,onReady)`. El renderer usa la `<img>` que ya pintó React: si `image.complete && image.naturalWidth>0` sube la textura enseguida; si no, espera `load`, y con `error` llama `onReady(false)`. Una sola descarga, la candidata del `srcset` que eligió el navegador. El renderer no conoce rutas.

**3. Política de caché.** `src/cloud/static-cache.ts`:
```ts
export const IMMUTABLE='public, max-age=31536000, immutable';
export const REVALIDATE='public, max-age=0, must-revalidate, s-maxage=60';
export const HASHED_ASSET_PATTERN='^/(?:chunks/.+-[A-Z0-9]{8}\\.js|.+\\.[0-9a-f]{12}\\.[a-z0-9]+)$'; // mismo texto en el Caddyfile (RE2 y JS lo leen igual)
export const staticCacheControl=(path:string)=>new RegExp(HASHED_ASSET_PATTERN).test(path)?IMMUTABLE:REVALIDATE;
```
El `Caddyfile` repite las tres cadenas literales y un test unitario verifica que estén. Express las importa.

**4. Generación de fuentes e imágenes.** `scripts/optimize-assets.ts` (`npm run assets`, manual) exporta `FONT_TEXT` (caracteres) y la especificación de cada fuente (fuente original, ejes, features), e importa `wordmarkWidths` de `src/brand.ts`. Escribe en `public/`, y la salida se commitea.

### Archivos a tocar (para las specs)
`scripts/build.ts`, `scripts/static-release.ts` (nuevo), `scripts/optimize-assets.ts` (nuevo), `package.json` (devDependencies `subset-font` 2.10.0 y `sharp` 0.35.0 exactas; script `assets`), `src/brand.ts`, `src/ui/components/balloon-wordmark.tsx`, `src/ui/components/balloon-renderer.ts`, `src/cloud/static-cache.ts` (nuevo), `src/cloud/app.ts` (opciones de `express.static` y `Cache-Control` en las rutas HTML `/`, `/app`, overlay y operador), `deploy/Caddyfile`, `deploy/smoke.sh`, `src/ui/theme.css`, `src/ui/plot.css`, `src/ui/resolution-card.css`, `public/mobile-app.css`, `public/payout-showcase.css`, `public/explorations/21st-concepts.css`, `public/landing.html`, `public/index.html`, `public/streamer.html`, `public/shared-market-preview.html`, `public/operador/lol/index.html` (versiones manuales fuera; preload de Inter en landing/index), `public/bet-input-options.html` (TTF → WOFF2), `public/{beta,privacy,bot-setup,waitlist-success,waitlist-error}.html` (`<img>` del logo → `plot-logo.webp`), `public/brand/*`, `public/fonts/*`, `public/showcase-fonts/space-grotesk.ttf`, `assets/{brand,fonts}/*` (originales movidos), `tests/perf-budget.ts`, tests nuevos (`tests/static-release.test.ts`, `tests/static-cache.test.ts`, `tests/static-assets.test.ts`, `tests/static-cache.e2e.ts`), tests a actualizar (`balloon-wordmark.e2e.ts`, `design-system.e2e.ts`, `brand.e2e.ts`, `landing.e2e.ts`), `docs/performance.md`, `docs/deployment/plot-cash-20261129.md` (política y Cache Rule opcional), `DESIGN.md` (fila del wordmark, cómo regenerar fuentes). Los artefactos commiteados `public/*.js`/`points-ui.css` se regeneran con `npm run build`.

## Decisiones tomadas

1. **Subset con `subset-font` (harfbuzz en wasm) como devDependency, salida commiteada.** El prototipo instaló `subset-font@2.10.0`: 9 paquetes y 3,8 MB, licencias BSD-3/MIT, sin binarios nativos. Probé dos veces el mismo subset y dio idéntico byte a byte (`Buffer.compare===0`). Se descartó fonttools por pip porque no queda fijado en el lockfile. Se descartó generar en cada build porque obliga a copiar `assets/` en el `Dockerfile` y suma 1–2 s de harfbuzz al build en CI y Docker por un resultado que no cambia. La salida se commitea en `public/fonts/` con el mismo nombre (`inter.woff2`, `space-grotesk.woff2`), así que showcases y CSS siguen apuntando al mismo archivo. Los originales pasan a `assets/fonts/` (`git mv`) y son la entrada reproducible de `npm run assets`. Un test regenera las fuentes y exige bytes idénticos a lo commiteado.
2. **Qué queda en las fuentes.** Medido con el prototipo (`subset3/4.mjs`):

| Variante (woff2) | Inter | Space Grotesk |
|---|---|---|
| Completa (hoy) | 210 992 | 44 344 |
| Latin de Google, todas las features y ejes | 105 100 | 26 756 |
| Latin, features básicas + `tnum`, todos los ejes | 66 764 | 20 200 |
| Caracteres recortados, básicas + `tnum`, `wght` 400–800 / 400–700, **opsz conservado** | **41 468** | **18 644** |
| Ídem con opsz fijo en 14 | 27 020 | n/a |

   - **Pesos**: el CSS de `/` y `/app` usa 400, 500, 550, 600, 650, 700 y 800 (grep en `points-ui.css`, `landing.css`, `mobile-app.css`, `funding.css`; 300 solo aparece en `@font-face`). Inter queda en 400–800 y Space Grotesk en 400–700. Los `@font-face` pasan a declarar esos rangos.
   - **Features**: `ccmp locl mark mkmk kern liga calt rlig rvrn tnum`. `tnum` hace falta porque DESIGN.md exige `tabular-nums` en las cifras (23 reglas lo usan). `calt` se queda porque alinea los dos puntos entre cifras. Sin hinting: la diferencia es menor a 0,5 %.
   - **opsz conservado**: el h1 de la landing mide 36–68 px y Chrome aplica opsz 32 a ese tamaño. Fijarlo en 14 cambiaría el dibujo del titular. Conservado, el total da 58,7 KB < 60 KB, con 1,3 KB de margen. Si un cambio futuro pasa el tope, el test de tamaño falla y la salida documentada es fijar opsz=14 (45,7 KB).
   - **Caracteres** (`FONT_TEXT`): U+0020–007E, U+00A0–00FF y `– — ‘ ’ ‚ “ ” „ • … ′ ″ ‹ › € ™ ← ↑ → ↓ ↗ − ●`, U+2009, U+200A, U+202F y U+FFFD. Cubre todo lo no-ASCII que aparece en `src/ui`, `components` y los CSS/HTML de `/` y `/app` después de quitar comentarios con esbuild (`· ¿ Ó × Ú á é í ñ ó ú — ’ “ ” … ↗ − ●`), y el español o portugués que escriban streamers en los títulos. Lo que quede afuera (otros alfabetos, emoji) cae glifo por glifo a `system-ui`, que es el fallback ya declarado. No se usa `unicode-range` porque el fallback por glifo ya funciona sin él y así no hay una segunda lista que mantener. Un test vuelve a extraer los caracteres del código minificado y exige que estén en `FONT_TEXT`.
   - **Licencias**: las tres OFL no declaran Reserved Font Name, así que el subset puede conservar el nombre. Los `.txt` siguen en `public/fonts/` y `public/showcase-fonts/`.
3. **Imágenes con `sharp` declarado como devDependency.** `sharp` 0.35.0 ya está instalado como dependencia transitiva. Declararlo con versión exacta no baja nada nuevo y evita depender de un árbol ajeno. Prototipo (`img.mjs`), WebP q80 effort 6 contra el JPG de 269 123 B: 525w = 3 466 B, 1050w = 8 320 B, 1575w = 14 654 B. AVIF q55 ahorra 1–2 KB por archivo, pero exige `<picture>` con fallback y no permite un solo `imagesrcset` en el preload, así que se descartó. Revisé la versión 1050 a ojo: sin bandas en el fondo oscuro. Las alturas salen de 1792×1008: 295, 591 y 886. `width`/`height` de la `<img>` = 1575×886.
4. **`sizes` del wordmark.** `.plot-image-wordmark{width:min(100%,400px)}` y la `<img>` al 160 % (`landing.css:30-31`). El contenedor mide 100vw − 32 px y llega a 400 px a 432 px de viewport. Queda `sizes="(min-width: 432px) 640px, calc(160vw - 51px)"`: a 320 px da 461 px CSS, a 360 px 525 px y en tablet y escritorio 640 px, que coincide con la tabla del research. En Pixel 8 (DPR 2,625) el navegador elige 1575w.
5. **Preload del wordmark generado por el build, no `<img>` estática en el HTML.** Una `<img>` en `landing.html` la reemplazaría React al montar `#landing-root`, habría que reproducir su posición para no mover el layout y quedarían dos dueños del DOM. El `<link rel="preload" as="image" imagesrcset imagesizes fetchpriority="high">` lo arma `build.ts` con `wordmarkImage(publish)`, solo para `index.html`/`landing.html`. La `<img>` de React usa `wordmarkImage(assetUrl)` y lleva `fetchPriority="high"`. Prototipo (5 corridas, 4G lenta + CPU ×4): la imagen se pide en el ms 608, junto con el CSS. Hoy se pide en el 2735.
6. **Precarga de fuentes: solo Inter, en `/` y `/app`.** Es la única que se descarga en los cuatro escenarios medidos: el research vio que Space Grotesk no se pide en `/app` sin sesión, y el presupuesto con sesión mide solo 217 KB de fuente, que es Inter sola. Precargar Space Grotesk bajaría 18,6 KB que no se usan en el primer render. El `<link rel="preload" href="/fonts/inter.woff2" as="font" type="font/woff2" crossorigin>` se escribe a mano en `landing.html` e `index.html`, y el build le pone el hash con la misma `publish` que reescribe el `url()` del CSS, así que la URL coincide. Lleva `crossorigin` porque `@font-face` pide en modo CORS. Prototipo: CLS baja de 0,068 a 0.
7. **Archivos con hash en el nombre en vez de `?v=`.** Ver Forma 1. Prototipo con Caddy 2.11.9 (la versión del `Dockerfile`, bajada al scratchpad): una ruta sin hash responde con el contenido actual sea cual sea el `?v=`, y un nombre con hash inexistente responde 404 sin `Cache-Control`. El build hace esto:
   - Mantiene los originales y agrega las copias con hash.
   - Reescribe `href`/`src` absolutos de todo `.html` de `dist/web`, recursivo. `operador/lol` deja de quedar con `?v=5` manual, que con `immutable` habría quedado congelado un año. Las rutas relativas no se tocan.
   - Borra todo `?v=` heredado.
   - Falla si después queda algún `?v=` en un HTML o si un `href`/`src` absoluto de asset apunta a un archivo inexistente. Hoy no hay ninguno (grep sobre `dist/web`).
   - Se sacan las versiones manuales de `public/*.html`.
   - Deja de reescribir `dist/public`, que ninguna ruta sirve.

   El criterio del ticket ("hash en el nombre o en `?v=`") se cumple porque todo lo versionado lleva el hash en el nombre. Un pedido con `?v=` a una ruta sin hash recibe `REVALIDATE`, y así no se envenena la caché de Cloudflare durante la transición desde el HTML viejo.
8. **`modulepreload` desde el metafile, para toda entrada con splitting.** Las 9 llamadas a esbuild con `splitting` pasan a `metafile:true`. `staticClosure` recorre solo `import-statement` desde la salida de entrada. Para cada `<script type="module" src="/x.js">` de un HTML procesado, el build inserta `<link rel="modulepreload" href="/chunks/…">` por cada chunk de la clausura. No hace falta una tabla por página, y la landing y `lol-operator` quedan con 0. Prototipo en `/app`: los 19 chunks arrancan en 613 ms, en la misma tanda que el CSS. El último JS termina en 4,10 s contra 4,24 s hoy: con 4G lenta manda el ancho de banda, porque el JS pesa 199 KB en brotli. `modulepreload` no agrega requests: sigue siendo el mismo chunk con las mismas credenciales.
9. **Cómo se lee "el JS inicial de `/app` no tiene tres niveles".** JS inicial = la clausura estática de `mobile-app.js`, lo que hace falta para arrancar. Con este cambio se descubre entera desde el HTML, en un nivel. El tercer nivel que mencionaba el ticket ("y después otros 9") es `import('./crossmint-runtime.js')`, un `import()` en tiempo de ejecución (`managed-wallet-provider.tsx:32`) que el ticket deja fuera ("No toca… cuándo se carga Crossmint"). Precargar esos 9 archivos (909 KB) desde el HTML cambiaría cuándo se baja Crossmint, así que no se hace. El test E2E compara los `modulepreload` de `/app` con la clausura estática de su entrada, recorriendo los imports estáticos que sirve el servidor, y no mira los `import()`.
10. **Política de HTML: `public, max-age=0, must-revalidate, s-maxage=60`.**
    - El navegador revalida siempre: el despliegue se ve en la siguiente carga y bfcache sigue funcionando, porque no es `no-store`.
    - Docs de Cloudflare (bajadas al scratchpad): con Origin Cache Control, activo por defecto en Free, `s-maxage` gobierna el edge. `no-cache` o `max-age=0` solos dicen "caches and always revalidates", o sea, ir al origen en cada visita. `s-maxage` desactiva `stale-while-revalidate`, por eso no se usa. Cloudflare no cachea HTML sin una Cache Rule (solo cachea por extensión) y el Browser Cache TTL de 4 h pisa los `max-age` menores en lo que sí cachea. Por eso, si se crea la regla, tiene que decir "Browser TTL: Respect origin".
    - 60 s: con la regla, un despliegue tarda como mucho 60 s en verse en el edge. Hay un riesgo acotado en esa ventana: si el edge sirve el HTML anterior y no tiene sus archivos con hash, esos pedidos dan 404 en el origen hasta que el HTML vence. No se mezcla contenido y se resuelve solo.
    - Sin la regla (estado al mergear), el HTML sigue `DYNAMIC` y no hay ventana.
    - El HTML es igual para todos (sin `Set-Cookie` ni datos de usuario), así que `public` es seguro.
11. **Sin `encode` en Caddy.** Según la documentación de compresión de Cloudflare, si el origen responde gzip, Cloudflare mantiene gzip hacia el visitante. Cloudflare le pide al origen `accept-encoding: br, gzip`, y Caddy de serie no tiene brotli, así que respondería gzip. Hoy el origen manda sin comprimir y Cloudflare entrega brotli o zstd: medido en plot.cash, `content-encoding: br` en JS, CSS y HTML. Agregar `encode zstd gzip` empeoraría lo que baja el usuario: `landing.js` pasaría de 71,5 KB con brotli a 82 KB con gzip.
12. **Paridad del servidor de prueba y cómo se verifica Caddy sin caddy ni docker local.**
    - Express: `express.static(webRoot,{index:false,setHeaders:res=>res.set('Cache-Control',staticCacheControl(res.req.path))})`. `setHeaders` corre solo si el archivo existe, así que un 404 sigue con el `no-store` del middleware. Las rutas `sendFile` de HTML (`/`, `/app`, overlay, operador) hacen `res.set('Cache-Control',REVALIDATE)`. `send` no pisa una cabecera ya puesta.
    - Verificación en tres capas:
      - `tests/static-cache.e2e.ts` (Express): `/` y `/app` → `REVALIDATE`; cada asset con hash del HTML → 200 con `IMMUTABLE`; `/landing.js` sin hash → `REVALIDATE`; los `modulepreload` coinciden con la clausura estática; el preload de Inter coincide con su `url()`; el wordmark se descarga una sola vez.
      - `deploy/smoke.sh` (la imagen web real con Caddy, que ya corre en el job `images` de CI y en `release.yml`): `curl -sI` a `/` y `/app` espera `REVALIDATE`; todo `href`/`src` con hash de `/` y `/app` responde 200 con `IMMUTABLE`. Eso cubre "HTML nuevo con archivos nuevos" en la misma imagen. Sigue chequeando `/mobile-app.js`.
      - `tests/static-cache.test.ts`: el `Caddyfile` contiene literalmente `HASHED_ASSET_PATTERN`, `IMMUTABLE` y `REVALIDATE`, y la clasificación de rutas da lo esperado.
    - El bloque propuesto se validó con `caddy validate`. Corrido con un upstream falso, `/auth/x` y `/api/x` conservaron su `no-store`, `/downloads/*` también, y el 304 de `/app` lleva la política. El hash de las cabeceras CSP/Referrer de `/` no cambió respecto del `Caddyfile` original.
13. **Cómo se verifica "250 KB o menos".** `tests/perf.e2e.ts` mide cuerpos sin comprimir y el servidor E2E no comprime: solo `landing.js` ya pesa 252 KB así, de modo que ese medidor no puede expresar el criterio. Agregar una estimación de brotli al E2E daría números que no son los de Cloudflare: Free entrega zstd por defecto y con un nivel que no conocemos. Por eso:
    - En CI, los presupuestos por tipo de `perf-budget.ts` traban lo que este issue cambia: `font` ≤ 43 KB e `image` de la landing ≤ 34 KB.
    - En la PR va la medición local del prototipo: 151,7 KB con brotli q5, que con la Inter elegida da unos 166 KB.
    - Después del deploy automático, `npm run perf -- https://plot.cash/` y un comentario en la PR con la columna "transferido". Es el mismo patrón que #130.
14. **Qué sale de `dist/web`** (greps en `public/`, `src/`, `components/`, tests y docs):
    - `plot-logo-transparent.png`: se cambian las 5 `<img>` a `/brand/plot-logo.webp` 480×212, misma proporción y con alfa. `brand-ui.js` ya hacía ese cambio después de pedir el PNG. Se actualiza DESIGN.md:40.
    - `plot-logo.jpg` y `mascot-watching.png`: solo los cita un recibo histórico en `docs/`.
    - `plot-wordmark.jpg`: pasa a ser la fuente de las variantes WebP.
    - `fonts/inter.ttf`: `bet-input-options.html` pasa a `fonts/inter.woff2`.
    - `fonts/fraunces.ttf`: `bet-input-options.html` y `explorations/21st-concepts.css` pasan a `fraunces.woff2`.
    - `fonts/space-grotesk.ttf`: sin uso.
    - `showcase-fonts/space-grotesk.ttf`: idéntico al de `fonts/`. `payout-showcase.css` pasa a `/fonts/space-grotesk.woff2`.

    Todos se mueven a `assets/brand/` y `assets/fonts/`, fuera de `public/`, sin borrarlos. Los íconos chicos (≤ 11 KB) y los SVG no son pesados y se quedan: pueden tener consumidores externos que no vemos. `/pitch` es autocontenido (data URIs) y no se toca. Los showcases que declaran `font-weight:100 900` sobre `inter.woff2` ven 300 como 400. No se rompe nada.
15. **Presupuestos nuevos** (regla medido × 1,05, redondeado hacia arriba al KB):
    - Font: 41 468 B → 43 KB en `landingAnon`, `landingSession`, `appAnon` y `appSession`.
    - Image de la landing: 14 654 + 17 554 = 32 208 B → 34 KB.
    - Image de `/app`, script, stylesheet y requests: sin cambios. La landing suma unos 0,3 KB por el `srcset` y sigue bajo 259 KB. `modulepreload` y los preloads no agregan requests.

    El implementador corre el test con el límite en 1 y aplica la regla a lo medido.
16. **Cloudflare: paso opcional, la PR se encola.** El código queda correcto con o sin Cache Rule, porque sin ella el HTML sigue `DYNAMIC` y nada se rompe. No es un paso de despliegue necesario: `gh pr merge --merge --auto`, igual que en #130. `docs/deployment/plot-cash-20261129.md` documenta la regla opcional:
    - Expresión: host `plot.cash`, excluyendo `/api/`, `/auth/`, `/live`, `/waitlist` y `/release.json`.
    - Eligible for cache.
    - Edge TTL: usar `Cache-Control` del origen.
    - Browser TTL: Respect origin.
    - Riesgo de la ventana de 60 s (Decisión 10).
    - Verificación: `cf-cache-status: HIT`.
17. **No se puede servir `public/` sin build para lo nuevo.** No pasa nada: `assetUrl` sin `<meta>` devuelve la ruta sin hash, que existe en `public/`, y los HTML fuente no tienen hashes. `app.ts:53` sigue cayendo en `public/` solo si falta `dist/web`.

## Design Questions

Ninguna abierta (Q1 resuelta abajo).

## Resolved Design Questions

### Q1 · El LCP ≤ 2,0 s depende del JS de la landing, que está fuera de este issue
El LCP de la landing (el h1 o el wordmark) recién se pinta cuando `landing.js` (252 KB, 71–78 KB en brotli) termina de bajar y ejecutarse, porque los dos los dibuja React. Prototipo con 5 corridas por variante, 4G lenta + CPU ×4, Pixel 8 a 360 px, servidor local con brotli. La emulación de Chrome no aplica latencia al documento, así que estos números no incluyen el TTFB:

| Variante | FCP | LCP | CLS | `landing.js` termina |
|---|---|---|---|---|
| Hoy | ≈ 2,03 s | ≈ 2,03 s (h1) | 0,068 | ≈ 1,9 s |
| Este diseño (preload de Inter y del wordmark) | ≈ 2,28 s | ≈ 2,28 s (la imagen, junto con el primer render) | 0 | ≈ 1,9 s |
| Sin precargar Inter | ≈ 1,99 s | ≈ 1,99 s | 0,041 | ≈ 1,8 s |

Aun con imagen y fuente perfectas, el piso es lo que tarda el JS: unos 2,0 s sin contar el TTFB. En producción hay que sumarle el TTFB (175–420 ms según el ticket, 1,47 s desde ovh-agents), así que el LCP esperado queda en ~2,3–2,7 s. Mejora contra 3,4 s, pero no llega a 2,0 s. Los módulos de este issue (head, assets, caché) no mueven ese piso. Achicar o diferir el JS de la landing es otro dominio y no figura en "Módulos y estado".
- **A (Recommended):** entregar lo de este issue, que cumple los demás criterios (250 KB, imagen, fuentes, caché, `modulepreload`). El LCP se mide después del deploy, va en la PR y el issue cierra con el criterio de LCP como "parcial". Se abre un issue de seguimiento para el camino crítico de `landing.js` (por ejemplo, el h1 en HTML estático o diferir el renderer WebGL y React). Trade-off: el criterio de 2,0 s no se cumple en este PR.
- **B:** ampliar este issue para tocar el JS de la landing hasta llegar a 2,0 s. Trade-off: duplica el alcance, toca `src/ui/landing.tsx` y el renderer más allá de la imagen, y demora las mejoras de caché y peso, que son independientes.
- **C:** cambiar el criterio a "la imagen deja de ser el cuello: LCP ≈ FCP, sin descarga tardía" y mover la meta de 2,0 s al issue de arranque o JS. Trade-off: es más honesto con lo que este issue controla, pero reescribe un criterio que puso el dueño.

**Resuelta: opción A** (entregar y seguir aparte). El LCP se mide tras el deploy y va en la PR como criterio parcial; se abre un issue de seguimiento para el camino crítico de `landing.js`. Descartadas: B (ampliar alcance al JS de la landing) y C (reescribir el criterio).

## Patterns to follow

**Versionado en el build**, actual (`scripts/build.ts:39-47`):
```ts
for(const tree of ['dist/web','dist/public'])for(const name of (await readdir(tree)).filter(file=>file.endsWith('.html'))){
 const html=await readFile(`${tree}/${name}`,'utf8');
 for(const [,asset] of html.matchAll(/(?:href|src)="\/([\w./-]+\.(?:css|js))(?:\?v=[^"]*)?"/g)){ /* sha256 12 hex */ }
 await writeFile(`${tree}/${name}`,html.replace(/((?:href|src)="\/)([\w./-]+\.(?:css|js))(?:\?v=[^"]*)?"/g,(link,start,asset)=>versions.get(asset)?`${start}${asset}?v=${versions.get(asset)}"`:link));
}
```
Propuesto (orden: assets → CSS → HTML; las funciones puras viven en `scripts/static-release.ts`):
```ts
const publish=memo(async(path:string)=>{const bytes=await readFile(`dist/web${path}`).catch(()=>null);if(!bytes)return undefined;const name=hashedName(path,bytes);await cp(`dist/web${path}`,`dist/web${name}`);return name;});
for(const css of await walk('dist/web','.css'))await writeFile(css,rewriteCssUrls(await readFile(css,'utf8'),webPath(css),publish));
const assets=Object.fromEntries(await Promise.all(brandAssetPaths.map(async p=>[p,await publish(p)])));
for(const file of await walk('dist/web','.html')){
 let html=await readFile(file,'utf8');
 const tags=[...modulePreloads(html,closures),...(isLanding(file)?[wordmarkPreload(wordmarkImage(p=>assets[p]))]:[]),...(hasModuleScript(html)?[assetsMeta(assets)]:[])];
 html=rewriteHtmlRefs(injectHead(html,tags),publish);
 assertNoQueryVersions(html,file);await writeFile(file,html);
}
```
(Las funciones son asíncronas por `readFile`. Las specs deciden si `publish` precalcula un `Map` síncrono antes de reescribir.)

**Marca**, actual (`src/brand.ts:2`):
```ts
export const plotBrand={logo:'/brand/plot-logo.webp',label:'Plot!',width:480,height:212} as const;
```
Propuesto:
```ts
let published:Readonly<Record<string,string>>|undefined;
export function assetUrl(path:string){
 published??=typeof document==='undefined'?{}:JSON.parse(document.querySelector<HTMLMetaElement>('meta[name="plot-assets"]')?.content||'{}');
 return published[path]??path;
}
export const wordmarkWidths=[525,1050,1575] as const;
export const wordmarkImage=(url:(path:string)=>string)=>({src:url('/brand/plot-wordmark-1050.webp'),srcSet:wordmarkWidths.map(w=>`${url(`/brand/plot-wordmark-${w}.webp`)} ${w}w`).join(', '),sizes:'(min-width: 432px) 640px, calc(160vw - 51px)',width:1575,height:886});
export const brandAssetPaths=['/brand/plot-logo.webp',...wordmarkWidths.map(w=>`/brand/plot-wordmark-${w}.webp`)];
export const plotBrand={logo:assetUrl('/brand/plot-logo.webp'),label:'Plot!',width:480,height:212,wordmark:wordmarkImage(assetUrl)} as const;
```

**Wordmark**, actual (`balloon-wordmark.tsx:12` y `balloon-renderer.ts:106`):
```tsx
<img src="/brand/plot-wordmark.jpg" alt="" width={1792} height={1008} decoding="async" draggable={false}/>
// renderer: const image=new Image(); … image.onerror=()=>onReady(false);image.src='/brand/plot-wordmark.jpg';
```
Propuesto:
```tsx
const {src,srcSet,sizes,width,height}=plotBrand.wordmark;
<img ref={image} src={src} srcSet={srcSet} sizes={sizes} alt="" width={width} height={height} decoding="async" fetchPriority="high" draggable={false}/>
// useEffect: return animateBalloonWordmark(root.current,canvas.current,image.current,paused,setReady);
// renderer: const upload=()=>{ /* texImage2D(…, image) — mismo cuerpo que el onload de hoy */ };
// if(image.complete&&image.naturalWidth)upload();else{image.addEventListener('load',upload,{once:true});image.addEventListener('error',()=>onReady(false),{once:true});}
// cleanup: removeEventListener de load/error en vez de image.onload=image.onerror=null
```

**Caché en Express**, actual (`src/cloud/app.ts:261` y `:62`):
```ts
app.use(express.static(webRoot,{index:false}));
// middleware global: res.set({'Cache-Control':'no-store',…})
```
Propuesto:
```ts
app.use(express.static(webRoot,{index:false,setHeaders:res=>res.set('Cache-Control',staticCacheControl(res.req.path))}));
app.get(['/app','/app.html'],(_req,res)=>{res.set('Cache-Control',REVALIDATE);res.sendFile(appHtml,{root:webRoot});});
```

**Caddyfile**, después de `header /downloads/* Cache-Control no-store` (validado con Caddy 2.11.9):
```
  @hashed path_regexp ^/(?:chunks/.+-[A-Z0-9]{8}\.js|.+\.[0-9a-f]{12}\.[a-z0-9]+)$
  header @hashed {
    match status 2xx 304
    Cache-Control "public, max-age=31536000, immutable"
  }
  @revalidate {
    not path_regexp ^/(?:chunks/.+-[A-Z0-9]{8}\.js|.+\.[0-9a-f]{12}\.[a-z0-9]+)$
    not path /api/* /auth/* /live /waitlist /downloads/*
  }
  header @revalidate Cache-Control "public, max-age=0, must-revalidate, s-maxage=60"
```
(Descarté un `header` con `match header Content-Type text/html*` sin matcher de ruta porque en el prototipo pisaba el `no-store` de las respuestas HTML de `/auth/*` proxiadas a Express.)

**`@font-face`**, actual (`src/ui/theme.css:4`):
```css
@font-face{font-family:Inter;src:url('./fonts/inter.woff2') format('woff2');font-style:normal;font-weight:100 900;font-display:swap}
```
Propuesto: `font-weight:400 800`, misma ruta (el build la reescribe al nombre con hash). Space Grotesk (`plot.css:1`, `resolution-card.css:22`, `mobile-app.css:1`): `font-weight:400 700`.

**Test de cabeceras**, patrón de `tests/config-cache.e2e.ts:11-16`:
```ts
expect((await request.get('/app')).headers()['cache-control']).toBe(REVALIDATE);
```
**Smoke**, patrón de `deploy/smoke.sh:12-14`: el mismo loop con `curl -fsS -D - -o /dev/null` y `grep -qi '^cache-control: public, max-age=31536000, immutable'`.

## Evidencia (scratchpad, descartable)
`/tmp/claude-1001/-home-agents--t3-worktrees-twitch-predict-agent-issue-134-estatic-66ab653cfa702d92/ceb9b0c9-90f8-4a59-9709-6324b10d6cae/scratchpad/`:
- `proto/subset*.mjs`: tamaños y determinismo de las fuentes.
- `proto/img.mjs`: variantes WebP/AVIF.
- `proto/chars.mts`: caracteres usados.
- `proto/lcp.cjs` y `proto/serve.cjs`: LCP y bytes transferidos de las variantes en `lcp/{base,new,nofont,noimgpre}`.
- `caddyproto/`: Caddyfile probado.
- `cfdocs/`: docs de Cloudflare.
