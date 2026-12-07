---
task: issue-134-estaticos
type: spec-tecnica
fuente: 04-spec-funcional.md, 03-design-discussion-estaticos.md
---

# Spec técnica: estáticos más livianos y caché escrita en el repo (issue #134)

Sin migraciones de base de datos. Sin cambios en `.github/workflows/`. Las decisiones con su evidencia están en `03-design-discussion-estaticos.md` ("Decisiones tomadas" 1–17); acá se citan como D-n.

## 1. Forma de los datos

### 1.1 Qué versión de cada archivo es la actual (cruza build, HTML, CSS, JS y servidores)
- **Forma A (descartada): `?v=<hash>` en todas las URLs y hashes horneados en el JS con `define`.** Con `immutable`, un HTML viejo que pide `x.js?v=viejo` al origen nuevo recibe contenido nuevo bajo la URL vieja y Cloudflare lo guarda un año (probado con Caddy 2.11.9). Además, cambiar una imagen cambiaría el contenido de todos los bundles y `public/landing.js` commiteado apuntaría a archivos que no existen en `public/`. Dos dueños del estado (build y bundle).
- **Forma B (elegida): hash en el nombre; el HTML es el único dueño de qué archivo es el actual.** `publish` (build) decide los nombres; el HTML (lo único que se revalida) los declara en `href`/`src`, preloads y `<meta name="plot-assets">`. El JS solo llama `assetUrl(path)` y no sabe de hashes. Un HTML viejo que pide un hash borrado recibe 404 sin `immutable`, nunca contenido ajeno. Sin `<meta>`, `assetUrl` devuelve la ruta sin hash, que existe.

### 1.2 Textura del wordmark
- **Forma A (descartada):** el renderer arma su propia URL; conoce rutas y densidades y puede bajar otra candidata.
- **Forma B (elegida):** el renderer recibe la `HTMLImageElement` que pintó React. Una descarga; el renderer no conoce rutas.

### 1.3 Política de caché
Un solo módulo, `src/cloud/static-cache.ts`, es dueño de las tres cadenas. Express las importa; el `Caddyfile` las repite literalmente y un test unitario verifica que coincidan.

## 2. Interfaces

### 2.1 `scripts/static-release.ts` (nuevo, funciones puras, sin I/O)
```ts
import type {Metafile} from 'esbuild';
/** '/fonts/inter.woff2' + bytes → '/fonts/inter.3f2a9c0d1b4e.woff2' (sha256 hex, 12 primeros). Respeta directorios. */
export function hashedName(path:string,bytes:Uint8Array):string;
/** Reescribe url(...) de un CSS. Resuelve relativas contra cssPath ('/points-ui.css') y absolutas; ignora data:, http(s):, '#', y lo que publish devuelva undefined. Conserva comillas y sufijos (?#). */
export function rewriteCssUrls(css:string,cssPath:string,publish:(path:string)=>string|undefined):string;
/** Reescribe href/src/imagesrcset="/x.(css|js|webp|png|jpg|svg|woff2|ttf|avif|ico)" absolutos; borra ?v= heredado. Relativas y externas intactas. */
export function rewriteHtmlRefs(html:string,publish:(path:string)=>string|undefined):string;
/** Clausura estática de una salida de entrada ('public/mobile-app.js'): sigue solo imports kind 'import-statement', recursivo, sin repetidos, orden estable. Devuelve rutas web '/chunks/x-ABCDEFGH.js'. No incluye la entrada. */
export function staticClosure(metafile:Metafile,entryOut:string):string[];
/** JS inicial de una entrada: su clausura estática más el chunk que importa con `import()` incondicional del input `startupInput` ('src/ui/mobile-main.tsx', constante `APP_STARTUP_INPUT` de build.ts; se reconoce por `outputs[chunk].entryPoint`) y la clausura estática de ese chunk. Los demás `import()` quedan fuera. Lanza si la entrada no importa `startupInput`, para que un refactor no deje la página sin preloads. */
export function initialClosure(metafile:Metafile,entryOut:string,startupInput:string):string[];
/** Inserta las etiquetas justo antes de </head> (una por línea). Lanza si no hay </head>. */
export function injectHead(html:string,tags:string[]):string;
/** Lanza Error(`${file}: ${ref}`) si queda algún ?v= o si un href/src absoluto de asset no existe (exists(path)===false). */
export function assertReleaseRefs(html:string,file:string,exists:(path:string)=>boolean):void;
/** Etiquetas. */
export const modulePreloadTag=(href:string)=>`<link rel="modulepreload" href="${href}">`;
export function imagePreloadTag(img:{srcSet:string;sizes:string}):string; // <link rel="preload" as="image" imagesrcset imagesizes fetchpriority="high">
export const assetsMetaTag=(assets:Record<string,string>)=>string; // <meta name="plot-assets" content='{"…":"…"}'> (JSON con ' escapado como &#39;)
```
`publish` es síncrona: el build precalcula un `Map<string,string>` (ruta → nombre con hash) recorriendo `dist/web` una vez (ver §3) y pasa `path=>map.get(path)`.

### 2.2 `src/brand.ts`
```ts
/** URL publicada de un archivo de public/: su copia con hash si el HTML la declara en <meta name="plot-assets">, la ruta tal cual si no. Lee el meta una vez. */
export function assetUrl(path:string):string;
export const wordmarkWidths=[525,1050,1575] as const;
export const wordmarkSizes='(min-width: 432px) 640px, calc(160vw - 51px)';
/** Lo único que el JS pide por ruta: el build los publica en el meta. */
export const brandAssetPaths:readonly string[]; // ['/brand/plot-logo.webp', '/brand/plot-wordmark-525.webp', …1050, …1575]
export function wordmarkImage(url:(path:string)=>string):{src:string;srcSet:string;sizes:string;width:1575;height:886}; // src = la de 1050
export const plotBrand:{logo:string;label:'Plot!';width:480;height:212;wordmark:ReturnType<typeof wordmarkImage>};
```
`plotBrand` se evalúa al cargar el módulo; en el navegador el `<meta>` ya existe (los `type=module` corren después del parseo). En Node, `document` no existe y devuelve rutas sin hash.

### 2.3 Wordmark
- `src/ui/components/balloon-wordmark.tsx`: `<img ref={image} src srcSet sizes width height alt="" decoding="async" fetchPriority="high" draggable={false}/>` desde `plotBrand.wordmark`.
- `src/ui/components/balloon-renderer.ts`: `animateBalloonWordmark(root,canvas,image:HTMLImageElement,paused,onReady)`. Si `image.complete && image.naturalWidth>0` sube la textura enseguida; si no, `addEventListener('load',upload,{once:true})` y `addEventListener('error',()=>onReady(false),{once:true})`. El cleanup quita ambos listeners. El cuerpo de `upload` es el `onload` actual. Ningún `new Image()` ni ruta en el renderer.
- Revisar todos los llamadores de `animateBalloonWordmark` (CodeGraph `callers`) y pasarles la `<img>`.

### 2.4 `src/cloud/static-cache.ts` (nuevo)
```ts
export const IMMUTABLE='public, max-age=31536000, immutable';
export const REVALIDATE='public, max-age=0, must-revalidate, s-maxage=60';
export const HASHED_ASSET_PATTERN='^/(?:chunks/.+-[A-Z0-9]{8}\\.js|.+\\.[0-9a-f]{12}\\.[a-z0-9]+)$';
export const staticCacheControl=(path:string)=>new RegExp(HASHED_ASSET_PATTERN).test(path)?IMMUTABLE:REVALIDATE;
```
`src/cloud/app.ts`:
- `express.static(webRoot,{index:false,setHeaders:res=>res.set('Cache-Control',staticCacheControl(res.req.path))})`. `setHeaders` solo corre si el archivo existe: un 404 conserva el `no-store` del middleware de la línea 62 (CA-12).
- Rutas `sendFile` de HTML (`/operador/lol`, `/overlay/:platform/:login`, `/`, `/landing`, `/landing.html`, `/app`, `/app.html`): `res.set('Cache-Control',REVALIDATE)` antes de `sendFile`. No tocar el resto de cabeceras.
- Redirects de las páginas estáticas (`/onboarding`, `/onboarding.html`, `/s/:platform/:login`, `/join/:platform/:login`, `/wallet.html`, `/byte`): `res.set('Cache-Control',REVALIDATE)` antes de `res.redirect` (CA-14, igual que Caddy). El 404 de un login inválido en `/s|join` también lleva REVALIDATE. `/api`, `/auth`, `/live`, `/waitlist` y `/downloads` siguen en `no-store`.

### 2.5 `deploy/Caddyfile`
Nota: el bloque final `handle_errors` (solo para nombres con hash) responde 404 con `Cache-Control no-store` y cuerpo vacío; `header @hashed` no alcanza porque el 404 de `file_server` sale por la ruta de errores. Cumple CA-12/CA-16; las cabeceras de seguridad y la CSP siguen saliendo (CA-17).
Después de `header /downloads/* Cache-Control no-store`, el bloque validado (D-12):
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
Nada más cambia en el archivo (CA-17). No agregar `encode` (D-11). El regex del Caddyfile es `HASHED_ASSET_PATTERN` con `\\` → `\`; el test compara así.

### 2.6 Generación de fuentes e imágenes (`npm run assets`, manual, salida commiteada)
El diseño proponía un solo `scripts/optimize-assets.ts`. Se parte en dos archivos para que fuentes (T-1) e imágenes (T-3) no compartan archivo ni interfaz; el comando sigue siendo uno.

`scripts/optimize-fonts.ts` (nuevo):
```ts
export const FONT_TEXT:string; // U+0020–007E, U+00A0–00FF, '–—‘’‚“”„•…′″‹›€™←↑→↓↗−●', U+2009, U+200A, U+202F, U+FFFD
export const FONT_FEATURES=['ccmp','locl','mark','mkmk','kern','liga','calt','rlig','rvrn','tnum'] as const;
export const fonts:{source:string;target:string;axes:Record<string,number|{min:number;max:number}>}[];
// inter: assets/fonts/inter.woff2 → public/fonts/inter.woff2, wght 400–800, opsz conservado (sin fijar)
// space-grotesk: assets/fonts/space-grotesk.woff2 → public/fonts/space-grotesk.woff2, wght 400–700
export async function subsetFont(spec:(typeof fonts)[number]):Promise<Uint8Array>; // subset-font, targetFormat woff2, con hinting (ver nota)
```
`scripts/optimize-images.ts` (nuevo):
```ts
export async function wordmarkVariants():Promise<{width:number;bytes:Uint8Array}[]>; // sharp: assets/brand/plot-wordmark.jpg → WebP q80 effort 6, un archivo por cada wordmarkWidths
```
Cada uno, al ejecutarse como script (`import.meta.url === pathToFileURL(process.argv[1]).href`), escribe en `public/`; las funciones exportadas no escriben, para que los tests las usen. `optimize-images.ts` importa `wordmarkWidths` de `src/brand.ts` (dueño único de los anchos).

Nota sobre el hinting: el subset lo conserva (la spec decía "sin hinting"). En Linux Chrome, incluido headless, el subset sin hinting redondea los avances de otra manera y el texto del cuerpo queda con espacios desparejos. Conservarlo cuesta poco: Inter 41 412 B + Space Grotesk 18 772 B = 60 184 B, bajo el techo de 61 440 B de CA-5.

`package.json`: devDependencies exactas `"subset-font": "2.10.0"` (T-1) y `"sharp": "0.35.0"` (T-3); scripts `"assets:fonts": "tsx scripts/optimize-fonts.ts"` (T-1), `"assets:images": "tsx scripts/optimize-images.ts"` y `"assets": "npm run assets:fonts && npm run assets:images"` (T-3). Actualizar `package-lock.json` con `npm install`.

## 3. Build (`scripts/build.ts`), orden
1. Las 9 llamadas a esbuild con `splitting` pasan a `metafile:true`; guardar cada `{metafile, entryOut}` (ej. `public/mobile-app.js`). Para cada una, `closures.set('/mobile-app.js', staticClosure(metafile,'public/mobile-app.js'))`. Excepción: `mobile-app` usa `initialClosure(metafile,'public/mobile-app.js',APP_STARTUP_INPUT)` porque su entrada solo hace `import('./mobile-main.js')` (issue #133) y la app vive en ese chunk.
2. Lo actual: tailwind, licencias, `cp public dist/web`, `app.html`/`index.html`.
3. **Dejar de copiar a `dist/public`** y de reescribir ahí (ninguna ruta lo sirve). Verificar con grep que nada lo use (`Dockerfile`, `scripts/`, `src/`); si algo lo usa, mantener la copia pero sin reescritura.
4. **Publicar**: recorrer `dist/web` recursivo, y para cada archivo con extensión publicable (`css js webp png jpg svg woff2 ttf avif ico`) que no esté bajo `chunks/` ni ya tenga hash, copiar a `hashedName(path,bytes)` y guardar en `Map`. Los CSS se publican **después** de reescribir sus `url()` (paso 5), porque su hash tiene que reflejar el contenido final: publicar primero no-CSS, luego reescribir CSS, luego publicar CSS. Los originales sin hash quedan.
5. **CSS**: para cada `.css` de `dist/web`, `rewriteCssUrls(css, webPath, p=>map.get(p))` y escribir en el original antes de publicarlo.
6. **HTML** (todo `.html` de `dist/web`, recursivo):
   - Etiquetas a inyectar: `modulePreloadTag` por cada chunk de `closures.get(src)` para cada `<script type="module" src="/x.js">`; en `index.html` y `landing.html` (la landing en `dist/web`), `imagePreloadTag(wordmarkImage(p=>map.get(p)!))`; en todo HTML con `<script type="module">`, `assetsMetaTag` con `brandAssetPaths` → nombres con hash.
   - `injectHead`, luego `rewriteHtmlRefs` (también reescribe el preload de Inter escrito a mano y el `imagesrcset`), luego `assertReleaseRefs(html, file, p=>existsSync('dist/web'+p))` (CA-22).
7. Los artefactos commiteados de `public/` (`*.js`, `chunks/`, `points-ui.css`, licencias) se regeneran como hoy y se commitean.

Orden de dependencias del dato: el meta usa nombres con hash de imágenes (paso 4); el preload de Inter usa el mismo `map` que `rewriteCssUrls` (CA-6); las clausuras salen del paso 1.

## 4. HTML y CSS fuente
- `public/landing.html`, `public/index.html`: agregar `<link rel="preload" href="/fonts/inter.woff2" as="font" type="font/woff2" crossorigin>` en `<head>`. Sacar `?v=english-1` y cualquier `?v=` manual (también en `streamer.html`, `shared-market-preview.html`, `operador/lol/index.html`).
- `public/{beta,privacy,bot-setup,waitlist-success,waitlist-error}.html`: `<img>` del logo → `/brand/plot-logo.webp` con `width="480" height="212"`.
- `public/bet-input-options.html`: `.ttf` → `.woff2` (Inter y Fraunces). `public/explorations/21st-concepts.css`: Fraunces → `fraunces.woff2`. `public/payout-showcase.css`: `/showcase-fonts/space-grotesk.ttf` → `/fonts/space-grotesk.woff2`.
- `@font-face`: `src/ui/theme.css` Inter `font-weight:400 800`; Space Grotesk `400 700` en `src/ui/plot.css`, `src/ui/resolution-card.css`, `public/mobile-app.css`. Mismas rutas de `url()`.
- `git mv` a `assets/brand/`: `plot-logo-transparent.png`, `plot-logo.jpg`, `mascot-watching.png`, `plot-wordmark.jpg`. A `assets/fonts/`: los originales `inter.woff2` y `space-grotesk.woff2` (antes de sobrescribir con el subset), `inter.ttf`, `fraunces.ttf`, `space-grotesk.ttf`. `public/showcase-fonts/space-grotesk.ttf` se borra (idéntico a `assets/fonts/space-grotesk.ttf`; verificar con `cmp` antes). Las licencias `.txt` no se mueven.
- Antes de mover cada archivo, `grep -rn` en `public/ src/ components/ tests/ scripts/` (excluye `docs/` históricos) para confirmar que no queda referencia; las que haya en tests se actualizan.

## 5. Despliegue seguro (equivalente a "migraciones")
No hay estado persistente. `plot-web` (Caddy + `dist/web`) se despliega en bloque. Casos de versiones mezcladas:

| Caso | Qué pasa | Resultado |
|---|---|---|
| HTML anterior a la PR (con `?v=`, en caché heurística del navegador) contra el origen nuevo | Las rutas sin hash existen; responden contenido nuevo con `REVALIDATE` | Funciona; nada se guarda un año bajo URL vieja. Una sola vez, en la transición |
| HTML nuevo contra el origen nuevo | Archivos con hash del mismo build | Caso normal (smoke lo verifica) |
| HTML nuevo en el navegador, rollback del origen | El navegador revalida (`max-age=0`) y recibe el HTML viejo, que usa rutas sin hash | Funciona |
| HTML en el edge (solo con Cache Rule opcional) apunta a hashes que el origen ya no tiene | 404 sin `IMMUTABLE` hasta que vence el HTML (≤ 60 s) | No mezcla contenido; se resuelve solo |
| Mismo hash en dos builds | Mismo contenido por definición | Seguro con caché de un año |

La API (`plot-api`) también lleva `dist/web` pero en producción el estático lo sirve Caddy; la política de Express es para paridad con E2E.

**Encolado:** sin pasos manuales necesarios (la Cache Rule es opcional, D-16) → la PR se encola con `gh pr merge <PR> --merge --auto`. La PR dice "Pasos manuales de despliegue: ninguno (Cache Rule de Cloudflare opcional, ver docs/deployment/plot-cash-20261129.md)".

## 6. Seguridad
- CSP y cabeceras de seguridad idénticas (CA-17). `modulepreload`, preloads e imágenes son del mismo origen (`'self'`). El `<meta plot-assets>` no es script: no necesita hash de CSP; su JSON se parsea con `JSON.parse` y solo se usan valores como URLs de `<img>`.
- `public` en el HTML es seguro: el HTML es igual para todos (sin `Set-Cookie` ni datos de usuario). `/api/*` y `/auth/*` mantienen `no-store` (Caddy no les pone cabecera; Express las define).
- Dependencias nuevas solo de desarrollo, versiones exactas, licencias BSD-3/MIT/Apache-2.0, no entran al bundle ni a la imagen.

## 7. Documentación
- `docs/performance.md`: presupuestos nuevos; medición de transferencia y LCP en producción con `npm run perf -- https://plot.cash/` (por qué el E2E no mide comprimido); sección "Caché de estáticos" con la tabla de §2.4/2.5 y la regla "todo asset referenciado lleva hash; el JS usa `assetUrl`".
- `docs/deployment/plot-cash-20261129.md`: sección "Caché" con la política y la Cache Rule opcional (CA-15).
- `DESIGN.md`: fila del wordmark (WebP 525/1050/1575, `srcset`), logo transparente → `plot-logo.webp` (línea ~40), cómo regenerar fuentes e imágenes.

## 8. Archivos a tocar
`scripts/build.ts`, `scripts/static-release.ts` (nuevo), `scripts/optimize-fonts.ts` y `scripts/optimize-images.ts` (nuevos), `package.json`, `package-lock.json`, `src/brand.ts`, `src/ui/components/balloon-wordmark.tsx`, `src/ui/components/balloon-renderer.ts`, `src/cloud/static-cache.ts` (nuevo), `src/cloud/app.ts`, `deploy/Caddyfile`, `deploy/smoke.sh`, `src/ui/theme.css`, `src/ui/plot.css`, `src/ui/resolution-card.css`, `public/mobile-app.css`, `public/payout-showcase.css`, `public/explorations/21st-concepts.css`, `public/landing.html`, `public/index.html`, `public/streamer.html`, `public/shared-market-preview.html`, `public/operador/lol/index.html`, `public/bet-input-options.html`, `public/{beta,privacy,bot-setup,waitlist-success,waitlist-error}.html`, `public/brand/*`, `public/fonts/*`, `public/showcase-fonts/space-grotesk.ttf`, `assets/brand/*`, `assets/fonts/*`, artefactos regenerados de `public/`, `tests/perf-budget.ts`, tests nuevos y actualizados (§9), `docs/performance.md`, `docs/deployment/plot-cash-20261129.md`, `DESIGN.md`.

## 9. CA → test

Archivos de test y su dueño (una tarea por archivo nuevo):
- `tests/static-assets.test.ts` (T-1 crea; T-3 agrega el bloque de imágenes): fuentes, caracteres, licencias, reproducibilidad.
- `tests/static-cache.test.ts` y `tests/static-cache.e2e.ts` (T-2): política y cabeceras.
- `tests/static-release.test.ts` y `tests/static-release.e2e.ts` (T-3; T-4 agrega los casos de release completo): funciones del build, `assetUrl`, HTML del release.

| CA | Tipo | Test o paso | Tarea |
|---|---|---|---|
| CA-1 | Medición manual post-deploy + CI parcial | Tras el deploy: `npm run perf -- https://plot.cash/`; comentar en la PR la columna "transferido" de `/` (≤ 250 KB). En CI lo traba CA-18 (fuente e imagen) | T-6 |
| CA-2 | Medición manual post-deploy | Misma corrida: LCP de `/` (4G lenta + CPU ×4) en el comentario de la PR, marcado "parcial"; `gh issue create` del seguimiento y enlace en la PR | T-6 |
| CA-3 | E2E | `tests/landing.e2e.ts` › `the wordmark is a webp srcset with size, dimensions and high priority, preloaded from the head` | T-3 |
| CA-4 | E2E | `tests/balloon-wordmark.e2e.ts` › `the wordmark downloads once and the texture uses the same image` (respuestas `plot-wordmark-*.webp` = 1), `a failed wordmark leaves the static state` (`page.route(…, r=>r.abort())`) y `the wordmark keeps its box at 320, 360, 768 and 1280 px` (bounding box medida en `main` antes de cambiar, ±1 px) | T-3 |
| CA-5 | Unitario | `tests/static-assets.test.ts` › `fonts for / and /app weigh less than 60 KB` (suma < 61 440 B) y `font faces declare 400 800 and 400 700 with swap` (lee los CSS fuente) | T-1 |
| CA-6 | E2E | `tests/static-release.e2e.ts` › `the inter preload matches its font-face url on / and /app` | T-3 |
| CA-7 | Unitario | `tests/static-assets.test.ts` › `OFL licenses are still published` (existen los mismos `.txt` en `public/fonts/` y `public/showcase-fonts/`) | T-1 |
| CA-8 | Unitario | `tests/static-assets.test.ts` › `every character the UI writes is in FONT_TEXT` (esbuild `transform` con minify sobre las fuentes de `/` y `/app`, sin comentarios; extrae no-ASCII) | T-1 |
| CA-9 | Unitario | `tests/static-assets.test.ts` › `subsetting the sources reproduces the committed fonts byte for byte` (T-1) y `wordmark variants have the declared widths` (sharp `metadata` de los WebP commiteados) (T-3) | T-1, T-3 |
| CA-10 | E2E + unitario | `tests/static-release.e2e.ts` › `app modulepreloads equal the initial closure of mobile-app.js` (el chunk `mobile-main` que importa la entrada con `import()` y los `import … from` estáticos que sirve el servidor, de la entrada y de ese chunk; ignora los demás `import()`), `app without a session downloads the mascot once, under its hashed name` (una sola respuesta `mascot-watching*.webp`, con hash; `brandAssetPaths` la incluye y la entrada lee `<meta plot-assets>` en línea) y `landing has no modulepreload`; `tests/static-release.test.ts` › `staticClosure follows only import-statement` | T-3 |
| CA-11 | E2E + unitario | `tests/static-release.e2e.ts` › `every asset referenced by / and /app has a hashed name` y `no release html contains ?v=` (T-3), `every hashed asset of / and /app is 200 and immutable` (incluye `url()` de sus CSS y el `<meta plot-assets>`) (T-4); `tests/static-release.test.ts` › `hashedName`, `rewriteCssUrls`, `rewriteHtmlRefs` (T-3) | T-3, T-4 |
| CA-12 | E2E | `tests/static-cache.e2e.ts` › `a missing hashed name is 404 without immutable` | T-2 |
| CA-13 | E2E | `tests/static-cache.e2e.ts` › `unhashed paths still exist and revalidate` (incluye `?v=viejo`) | T-2 |
| CA-14 | E2E + unitario | `tests/static-cache.e2e.ts` › `html routes revalidate and api keeps no-store` (`/`, `/app`, `/privacy`, overlay, `/operador/lol`, `/release.json`, `/api/health`); `tests/static-cache.test.ts` › `the Caddyfile carries the same pattern and policies` y `staticCacheControl classifies paths` | T-2 |
| CA-15 | Revisión manual | Review de `docs/deployment/plot-cash-20261129.md` contra la lista de CA-15 | T-5 |
| CA-16 | Smoke (CI) + E2E | `deploy/smoke.sh` en el job `images` de CI y en `release.yml` (local: `bash -n deploy/smoke.sh` y `shellcheck` si está; con docker, build de la imagen web y correrlo). Casos mezclados: CA-12 y CA-13 | T-4 |
| CA-17 | Unitario + E2E existentes | `tests/static-cache.test.ts` › `security headers in the Caddyfile are unchanged` (sha256 fijado del texto actual de las líneas `X-Content-Type-Options`, `Referrer-Policy`, `Permissions-Policy` y las dos `Content-Security-Policy`) y `the Caddyfile has no encode`; `tests/content-security-policy.e2e.ts` y `.test.ts` sin cambios | T-2 |
| CA-18 | E2E | `tests/perf.e2e.ts` con los límites nuevos de `tests/perf-budget.ts` | T-4 |
| CA-19 | Unitario + E2E | `tests/static-assets.test.ts` › `no ttf is published in public/fonts or public/showcase-fonts` (T-1); `tests/static-release.e2e.ts` › `heavy files are out of the release` (404 de las 8 rutas) y `showcases and static pages load without 404s` (`/bet-input-options.html`, `/payout-showcase.html`, `/explorations/21st-concepts.html`, `/pitch`, `/privacy`, `/beta`: ninguna respuesta ≥ 400 de mismo origen; `/privacy` no pide `.png` del logo) (T-4) | T-1, T-4 |
| CA-20 | E2E + capturas | `tests/design-system.e2e.ts` y `tests/brand.e2e.ts` actualizados en verde; capturas a 360 y 320 px de `/` y `/app` antes/después en `test-results/issue/`; CLS ≈ 0 en `npm run perf` contra el servidor local | T-4 |
| CA-21 | Unitario | `tests/static-release.test.ts` › `assetUrl returns the plain path without the meta` y `assetUrl reads the published name from the meta` (stub de `globalThis.document`; para reiniciar el memo, importar `src/brand.ts` con query distinta) | T-3 |
| CA-22 | Unitario | `tests/static-release.test.ts` › `assertReleaseRefs rejects ?v= and missing assets` | T-3 |
| CA-23 | Revisión manual | Review de `docs/performance.md` y `DESIGN.md` | T-5 |

Los E2E requieren `npm run build` antes (el servidor E2E sirve `dist/web`). Los unitarios no dependen de `dist/web` (en CI corren antes del build).
