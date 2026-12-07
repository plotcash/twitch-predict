---
task: issue-134-estaticos
type: spec-funcional
fuente: ticket.md, 03-design-discussion-estaticos.md (Q1 resuelta en A)
---

# Spec funcional: estáticos más livianos y caché escrita en el repo (issue #134)

## Objetivo
La primera visita a `/` y `/app` baja menos bytes, las siguientes no vuelven al origen por archivos que no cambiaron, y la política de caché queda escrita en el repo (`deploy/Caddyfile` y el servidor de prueba). La UI no cambia a la vista.

Convenciones: KB = 1024 B (la de `docs/performance.md`). "Con hash" = nombre `*.<12 hex>.<ext>` o chunk `/chunks/*-XXXXXXXX.js`. `IMMUTABLE` = `public, max-age=31536000, immutable`. `REVALIDATE` = `public, max-age=0, must-revalidate, s-maxage=60`.

## Criterios de aceptación

### Peso y LCP de la landing (ticket, criterio 1)

**CA-1 · La landing transfiere 250 KB o menos en la primera visita.**
Dado el deploy de esta PR en plot.cash, cuando se corre `npm run perf -- https://plot.cash/` (perfil móvil de `scripts/perf.ts`), entonces la columna "transferido" de `/` es ≤ 250 KB (hoy 604 KB; esperado ≈ 166 KB). En CI lo traban los presupuestos de CA-18 (fuente e imagen); la cifra de transferencia comprimida solo se mide en producción porque el servidor E2E no comprime.

**CA-2 · LCP de la landing: medido y reportado, criterio parcial.**
Dado el deploy, cuando se corre la misma medición en 4G lenta + CPU ×4, entonces el LCP se publica en un comentario de la PR junto al de hoy (3,4 s). No se exige ≤ 2,0 s en este issue (Q1, opción A): el piso lo pone `landing.js`, fuera de alcance. El criterio del ticket queda marcado como "parcial" y existe un issue de seguimiento abierto y enlazado desde la PR para el camino crítico de `landing.js`.

### Imagen LCP (ticket, criterio 2)

**CA-3 · El wordmark se sirve en WebP, al tamaño en que se muestra y con densidades.**
Dado `/` en un móvil de 360 px, cuando el navegador pinta el wordmark "Plot!", entonces la `<img>` tiene:
- `srcset` con tres candidatas WebP de 525w, 1050w y 1575w (1×, 2× y 3× del ancho mostrado a 360 px);
- `sizes="(min-width: 432px) 640px, calc(160vw - 51px)"`;
- `width="1575"` y `height="886"`;
- `fetchpriority="high"`.

Además, el `<head>` del HTML de `/` contiene `<link rel="preload" as="image" imagesrcset=… imagesizes=… fetchpriority="high">` con el mismo `srcset` y `sizes` que la `<img>`. El JPG de 264 KB ya no se pide.

**CA-4 · El wordmark se descarga una sola vez y sin mover el layout.**
Dado `/` cargando, cuando el renderer WebGL sube la textura del wordmark, entonces usa la misma `<img>` que pintó React: hay exactamente una respuesta de imagen `plot-wordmark-*.webp` en la carga. Si la imagen falla, el wordmark queda en su estado de error actual (sin animación) y no se rompe la página. El wordmark ocupa el mismo lugar y tamaño que hoy a 320, 360, 768 y 1280 px de ancho.

### Fuentes (ticket, criterio 3)

**CA-5 · Las fuentes de `/` y `/app` pesan menos de 60 KB en total.**
Dado el release, cuando se suman `fonts/inter.woff2` y `fonts/space-grotesk.woff2`, entonces el total es < 60 KB (esperado 58,7 KB: Inter ≈ 41,5 KB, Space Grotesk ≈ 18,6 KB). Los `@font-face` declaran `font-weight: 400 800` (Inter) y `400 700` (Space Grotesk) y mantienen `font-display: swap`. Si el tope se pasa, falla un test (la salida documentada es fijar `opsz` en 14).

**CA-6 · Inter se precarga en `/` y `/app` y coincide con su `@font-face`.**
Dado el HTML de `/` o de `/app`, cuando se lee el `<head>`, entonces hay un `<link rel="preload" as="font" type="font/woff2" crossorigin>` a Inter, y su URL es exactamente la URL del `url()` de Inter en el CSS que carga la página (el navegador la baja una vez). Space Grotesk no se precarga.

**CA-7 · Las licencias OFL siguen publicadas.**
Dado el release, cuando se piden los `.txt` de licencia que hoy están en `/fonts/` y `/showcase-fonts/`, entonces responden 200 en las mismas rutas.

**CA-8 · El subset cubre todo el texto que la UI escribe.**
Dado el código de `/` y `/app` (`src/ui`, `components`, sus CSS y HTML, sin comentarios), cuando se extraen sus caracteres no ASCII, entonces todos están en el juego de caracteres del subset (`FONT_TEXT`). Lo que quede fuera del subset (otros alfabetos, emoji en títulos de streamers) se dibuja con la fuente de respaldo `system-ui`, glifo por glifo, sin cuadros vacíos atribuibles al subset.

**CA-9 · Las fuentes e imágenes optimizadas son reproducibles.**
Dado `assets/fonts/` y `assets/brand/` con los originales, cuando se corre `npm run assets`, entonces se regeneran `public/fonts/inter.woff2`, `public/fonts/space-grotesk.woff2` y `public/brand/plot-wordmark-{525,1050,1575}.webp`; las fuentes quedan idénticas byte a byte a las commiteadas y las imágenes tienen los anchos declarados.

### Módulos (ticket, criterio 4)

**CA-10 · `/app` declara su JS inicial desde el HTML.**
Dado el HTML de `/app` del release, cuando se lee el `<head>`, entonces tiene un `<link rel="modulepreload">` por cada chunk del JS inicial de `mobile-app.js` y ninguno más; el navegador pide esos chunks en la misma tanda que `mobile-app.js`. El JS inicial es la clausura estática de la entrada más el chunk `mobile-main` (que la entrada, diminuta desde el issue #133, importa con un `import()` incondicional y que contiene la app) y la clausura estática de ese chunk. El HTML de `/` no tiene `modulepreload` (la landing no tiene chunks estáticos). Los chunks de `import('./crossmint-runtime.js')` y `import('./plot-market-panel.js')` (condicionales) no se precargan: Crossmint se sigue bajando cuando la app lo pide. Lo mismo vale para todo HTML del release con un `<script type="module">` de una entrada con chunks.

### Caché de archivos versionados (ticket, criterio 5)

**CA-11 · Todo lo que el HTML referencia lleva hash en el nombre y responde `IMMUTABLE`.**
Dado el release, cuando se piden los CSS, JS de entrada, imágenes, fuentes y chunks que referencian el HTML de `/` y `/app` (y los `url()` de sus CSS), entonces cada URL tiene hash en el nombre, responde 200 y `Cache-Control: IMMUTABLE`. Ningún HTML del release contiene `?v=`. El JS (logo, wordmark, mascota) pide las mismas URLs con hash que declara el HTML.

**CA-12 · Un nombre con hash que no existe no se guarda.**
Dado un pedido a `/fonts/inter.000000000000.woff2` (o un chunk inexistente), cuando el servidor responde 404, entonces la respuesta no lleva `IMMUTABLE` (en Express conserva `no-store`; en Caddy, sin `Cache-Control` de un año).

**CA-13 · Las rutas sin hash siguen existiendo y se revalidan.**
Dado el release, cuando se pide `/landing.js`, `/mobile-app.js`, `/points-ui.css`, `/fonts/inter.woff2` o `/brand/plot-logo.webp` (con o sin `?v=` heredado), entonces responden 200 con el contenido actual y `Cache-Control: REVALIDATE`, nunca `IMMUTABLE`.

### Política del HTML (ticket, criterio 6)

**CA-14 · El HTML tiene política explícita y lo demás de la API no cambia.**
Dado `/`, `/app`, `/privacy`, el overlay `/overlay/twitch/<login>`, `/operador/lol`, `/release.json` y los redirects estáticos (`/onboarding`, `/s/twitch/<x>`), cuando responden, entonces llevan `Cache-Control: REVALIDATE` (también en el 304). `/api/*`, `/auth/*`, `/live`, `/waitlist` y `/downloads/*` conservan exactamente las cabeceras de caché de hoy.

**CA-15 · Cloudflare está documentado como paso opcional.**
Dado `docs/deployment/plot-cash-20261129.md`, cuando alguien lo lee, entonces encuentra: la política de caché del repo (la tabla de CA-11 a CA-14), que sin Cache Rule el HTML sigue `DYNAMIC` y todo funciona, y la Cache Rule **opcional** para cachear el HTML 60 s en el edge (expresión, Eligible for cache, Edge TTL según origen, Browser TTL "Respect origin", riesgo de la ventana de 60 s y verificación con `cf-cache-status: HIT`).

### Despliegue (ticket, criterio 7)

**CA-16 · Un despliegue se ve en la siguiente carga sin mezclar versiones.**
- Dado un navegador con el HTML nuevo, cuando se despliega otra versión, entonces la siguiente carga revalida el HTML y pide solo los archivos con hash de la versión nueva.
- Dado un HTML anterior a esta PR (con `?v=`), cuando pide sus archivos al origen nuevo, entonces las rutas sin hash existen y responden `REVALIDATE` (no se guarda un año contenido bajo una URL vieja).
- Dado un HTML que pide un archivo con hash que el origen ya no tiene (rollback, o el edge con el HTML anterior durante 60 s si se activa la regla opcional), entonces recibe 404 sin `IMMUTABLE`; nunca contenido de otra versión.
- `deploy/smoke.sh` verifica sobre la imagen web real: `/` y `/app` con `REVALIDATE`, y cada `href`/`src` con hash de `/` y `/app` con 200 e `IMMUTABLE`, además de lo que ya verificaba.

### Seguridad (ticket, criterio 8)

**CA-17 · Cabeceras de seguridad y CSP sin cambios.**
Dado el `Caddyfile` y `src/content-security-policy.ts`, cuando se comparan con `main`, entonces `X-Content-Type-Options`, `Referrer-Policy`, `Permissions-Policy` y las dos `Content-Security-Policy` son idénticas. `tests/content-security-policy.e2e.ts` y `tests/content-security-policy.test.ts` pasan sin cambios. Precargas y `modulepreload` son del mismo origen. No se agrega compresión en Caddy (la sigue haciendo Cloudflare con brotli/zstd).

### Presupuestos y test de cabeceras (ticket, criterio 9)

**CA-18 · Bajan los presupuestos de bytes.**
Dado `tests/perf-budget.ts`, entonces `font` baja de 217 KB a ≈ 43 KB en `landingAnon`, `landingSession`, `appAnon` y `appSession`, e `image` de la landing (anon y sesión) baja de 294 KB a ≈ 34 KB, con los valores exactos fijados por la regla de `docs/performance.md` (medido × 1,05, hacia arriba al KB). El resto queda igual. `tests/perf.e2e.ts` pasa.

(El test de cabeceras del criterio 9 está en CA-11 a CA-14 y CA-16.)

### Archivos pesados fuera del release (ticket, criterio 10)

**CA-19 · Lo que ninguna página pública usa sale de `dist/web`.**
Dado el release, entonces no contiene `brand/plot-logo-transparent.png`, `brand/plot-logo.jpg`, `brand/mascot-watching.png`, `brand/plot-wordmark.jpg`, `fonts/inter.ttf`, `fonts/fraunces.ttf`, `fonts/space-grotesk.ttf` ni `showcase-fonts/space-grotesk.ttf`. Los originales están en `assets/brand/` y `assets/fonts/` (no se borran). Las páginas estáticas (`/beta`, `/privacy`, `/bot-setup`, `/waitlist-success`, `/waitlist-error`) muestran el logo desde `plot-logo.webp` sin pedir el PNG. Los showcases (`bet-input-options.html`, `payout-showcase`, `explorations/21st-concepts`) y `/pitch` cargan sin requests 404 de fuentes ni imágenes.

### Mobile-first y sin cambio visual

**CA-20 · Mismo aspecto a 360 y 320 px.**
Dado `/` y `/app` a 360 px y a 320 px (y después 768 y 1280 px), cuando se comparan con `main`, entonces titular, wordmark, textos y cifras se ven igual: mismos pesos tipográficos (400 a 800), cifras tabulares, sin cuadros de glifo faltante y sin salto de layout al llegar la fuente (CLS de la landing ≈ 0). Las capturas antes/después a 360 y 320 px van en la PR (`test-results/issue/`).

### Desarrollo y documentación

**CA-21 · Sin build, todo sigue funcionando.**
Dado un HTML sin `<meta name="plot-assets">` (Express sirviendo `public/`, harness de E2E, Node), cuando el JS pide el logo o el wordmark, entonces usa la ruta sin hash, que existe en `public/`.

**CA-22 · El build falla ante referencias rotas.**
Dado un HTML de `dist/web` con un `?v=` remanente, o con un `href`/`src` absoluto a un asset que no existe en `dist/web`, cuando corre `npm run build`, entonces termina con error y nombra el archivo y la referencia.

**CA-23 · La documentación explica cómo mantenerlo.**
`docs/performance.md` explica los presupuestos nuevos, cómo se mide la transferencia en producción (`npm run perf`) y la política de caché. `DESIGN.md` actualiza la fila del wordmark y del logo transparente y dice cómo regenerar fuentes e imágenes (`npm run assets`, `assets/`).

## Errores y estados vacíos
- Fuente que no llega: se ve `system-ui` (fallback actual) por `font-display: swap`.
- Wordmark que no carga: estado de error actual del componente, sin animación (CA-4).
- Archivo con hash inexistente: 404 sin caché larga (CA-12, CA-16).
- Carácter fuera del subset: glifo de `system-ui` (CA-8).

## Fuera de alcance
- Bajar el LCP a ≤ 2,0 s achicando o difiriendo `landing.js` (issue de seguimiento, CA-2).
- Orden de arranque de la app y cuándo se carga Crossmint; peso de `landing.js`, `mobile-app.js` y sus chunks.
- `encode` en Caddy.
- `mascot-waiting.png`, `mascot-celebrating.png`, `srcset` de `plot-logo.webp`/`mascot-watching.webp`, `chameleon-poses.png`, `archivo-black.ttf`, subset de Fraunces.
- Crear la Cache Rule de Cloudflare (solo se documenta) y cualquier cambio en `.github/workflows/`.
- Medidor de bytes comprimidos en el E2E.
- Diseño del popup de la extensión.
