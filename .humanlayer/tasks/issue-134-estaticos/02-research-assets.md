---
type: research
topic: imágenes y fuentes
git_commit: f7241d2
---
# Research: imágenes y fuentes (Q1–Q4)

Medido con un build de `landing` y `mobile-app` en scratchpad (mismos tamaños que los versionados), servidor estático y Chromium 1248, DPR 1. `/app` medido sin sesión (login).

## Q1. Quién referencia cada archivo
- `brand/plot-logo.webp` (17.554 B): `src/brand.ts:2`, `PlotLogo` (`src/ui/components/plot.tsx:7`), `brand-ui.js`. Cargan `/`, `/app`, streamer, catalog, navbar-options, payout-showcase, resolution.
- `brand/plot-wordmark.jpg` (269.123 B): `balloon-wordmark.tsx:12` (`<img>`) y `balloon-renderer.ts:106` (textura WebGL, `new Image()`). Cargan `/` y `components.html`.
- `brand/plot-logo-transparent.png` (821.813 B, 1888×833): `<img>` en `beta`, `privacy`, `bot-setup`, `waitlist-success`, `waitlist-error`; `brand-ui.js` le cambia el `src` a `plot-logo.webp` en las que lo cargan, pero el PNG se pide igual (dato a verificar por el implementador).
- `brand/mascot-watching.webp` (41.500 B): fondo de `.plot-mascot` (`src/ui/plot.css` → `points-ui.css`). `mascot-waiting.png` (155.208 B) y `mascot-celebrating.png` (219.207 B): fondos de `.mood-doubt`/`.mood-reaction` (`PlotMascot` en `auth-gate.tsx:63`, `EmptyState` `plot.tsx:28`).
- Sin referencias en HTML/CSS/JS (solo docs, `docs/deployment/plot-exclamation-mascot-receipt.json:23-34`): `plot-logo.jpg`, `plot-icon-16/32/48.png`, `plot-logo-128.png`, `mascot-watching.png`, `exclamation-fade.svg`, `gradient-grain.svg`.
- `brand/chameleon-poses.png` (1.282.943 B): solo `public/explorations/21st-concepts.css` y `docs/brand-selection.json:9`.
- `fonts/inter.woff2`: `src/ui/theme.css:4` (→ `points-ui.css`), `beta.css`, `resolution.css`, `navbar-options.css:1`, `payout-showcase.css:1`.
- `fonts/space-grotesk.woff2`: `src/ui/plot.css:1`, `src/ui/resolution-card.css:22`, `public/mobile-app.css:1`, `resolution.css`, `points-ui.css`.
- `fonts/fraunces.woff2`: solo `navbar-options.css:2` y `payout-showcase.css:2`.
- `.ttf` de `public/fonts`: `inter.ttf` solo `bet-input-options.html:9`; `fraunces.ttf` en `bet-input-options.html:10` y `explorations/21st-concepts.css`; `space-grotesk.ttf` nadie.
- `showcase-fonts/`: `archivo-black.ttf` y `space-grotesk.ttf` solo en `payout-showcase.css:16-17` (el `space-grotesk.ttf` es idéntico al de `public/fonts`).
- `public/pitch/index.html` (836.293 B): autocontenido (21 `<img>`, 2 `@font-face`, data URIs); no referencia `brand/` ni `fonts/`. `public/operador/lol`: solo `points-ui.css` y `lol-operator.css`.

## Q2. Imagen de la landing
- `landing.html` (L8-17): solo `<div id="landing-root">`; sin `<img>` ni preload. Sin preload ni `Link` header en Caddyfile, `src/cloud/*.ts` ni `build.ts`.
- `<img src="/brand/plot-wordmark.jpg" width=1792 height=1008 decoding="async">` lo inserta React (`landing.tsx:63`, `balloon-wordmark.tsx:12`): el pedido nace tras ejecutar `landing.js`. Sin `loading` ni `fetchpriority`. `balloon-renderer.ts:106` lo vuelve a pedir para la textura WebGL.
- Intrínseco 1792×1008 (269.123 B). Con `data-renderer=balloon` el `<img>` queda `opacity:0` y se ve el canvas (`landing.css:35`). Wrapper `min(100%,400px)` (`landing.css:30`); `<img>` al 160 % del wrapper con `overflow:hidden` (`landing.css:31`).

| Viewport | Wrapper visible | `<img>` CSS |
|---|---|---|
| 320 | 288×76 | 460,8×259,2 |
| 360 | 328×76 | 524,8×295,2 |
| 768 | 400×128 | 640×360 |
| 1024/1280 | 400×160 | 640×360 |

- Otras imágenes en `/`: logo header (`plot-logo.webp`, 480×212 intrínseco, 104×45,9 CSS) y footer (86×38 CSS). En `/app` sin sesión: logo 84×37,1 CSS y `mascot-watching.webp` (511×511) como fondo a 128×128 CSS.

## Q3. Fuentes
- Inter: una `@font-face` variable en `src/ui/theme.css:4` (→ `points-ui.css`), woff2 210.992 B, `font-weight:100 900`, `font-display:swap`, ruta `./fonts/inter.woff2`. TTF con ejes `opsz 14..32`, `wght 100..900`, 2933 glifos / 2849 codepoints.
- Space Grotesk: 2 `@font-face` en `points-ui.css` (de `plot.css:1` y `resolution-card.css:22`, duplicadas), 1 en `mobile-app.css:1` (ruta absoluta `/fonts/`) y 1 en `resolution-card.css` copiado a `public/`. woff2 44.344 B, `300 700`, swap, `wght 300..700`, 1001 glifos / 735 codepoints.
- Fraunces (woff2 191.408 B): no se carga en `/` ni `/app` (0 apariciones en `points-ui.css`, `mobile-app.css`, `landing.css`, `funding.css`, `landing.js`, `mobile-app.js`).
- `/`: solo Inter; `landing.css` pesos 400, 500, 550, 650; `points-ui.css` pesos 300–800 y un `font-style:italic`.
- `/app`: `mobile-app.css` usa Inter, y Space Grotesk en `.phone-wordmark` (700), `.phone-jade-odds strong` (500), `.detail-side-content>strong` (500), `.manager-*` (600), `.phone-incentive-*`. Pesos 400, 500, 600, 650, 700, 800.
- `document.fonts` cargadas en Chromium: solo Inter 100–900 (210.992 B) en `/` (todos los anchos) y `/app` sin sesión. Space Grotesk no se pidió.
- Caracteres en el código de `/` y `/app`: ASCII (94–96 distintos) más `· ’ “ ” … → − — – × á í ó` (además `θ √` y superíndices en comentarios de `glass-refraction.ts`). Inter y Space Grotesk los tienen; Fraunces no tiene `→`. Texto de usuario (canales, títulos) no revisado.

## Q4. Herramientas
- Imágenes: `sharp` 0.35.0 en `node_modules` (libvips 8.18.3, aom 3.14.1, heif 1.23.0, webp 1.6.0, mozjpeg); jpeg/png/webp/tiff/gif/heif; AVIF de prueba generado sin error. NO está en `package.json`: transitiva vía `@crossmint/client-sdk-react-ui` > `@dynamic-labs/sdk-react-core` > `@dynamic-labs/iconic` (`package-lock.json:1749`, `npm ls sharp`).
- No hay: cwebp, avifenc, convert/magick, pngquant, optipng, cjpeg, vips CLI. Subset de fuentes: no hay pyftsubset, fonttools, glyphhanger, subset-font, fontkit ni harfbuzz-wasm; Python3 sin fontTools/brotli/PIL. No se instaló nada.
- CI (`ci.yml`): ubuntu-24.04, Node 24, `npm ci`, `npm run build`. `Dockerfile`: `npm ci` en `node:24-bookworm-slim` y luego `npm run build`; sin apt de herramientas de imagen/fuente en la etapa build (`apt-get` de `Dockerfile:25` instala solo ffmpeg en la imagen final).
- Licencias OFL 1.1: `public/fonts/` (`OFL.txt` Inter, `Fraunces-OFL.txt`, `spacegrotesk-OFL.txt`) y `public/showcase-fonts/` (`archivoblack-OFL.txt`, `spacegrotesk-OFL.txt`), servidas como estáticos junto a las fuentes. Origen: `docs/history/plot-design-system.md:17`.

## Code References
`scripts/build.ts:9,13,18,23,36-37`; `src/ui/theme.css:4`; `src/ui/plot.css:1`; `src/ui/resolution-card.css:22`; `src/ui/components/balloon-wordmark.tsx:12`; `src/ui/components/balloon-renderer.ts:106`; `src/ui/components/plot.tsx:7,12-13,28`; `src/brand.ts:2`; `src/ui/landing.tsx:49,53,58,63`; `public/landing.css:29-31,35`; `public/mobile-app.css:67`; `Dockerfile:1-12`; `.github/workflows/ci.yml:26-31`.

## Open Questions
- Fuentes y pesos de las vistas con sesión de `/app`.
- Alfabetos/símbolos del texto dinámico (canales, títulos de mercado).
- Resolución necesaria de la textura WebGL del wordmark (el mismo JPG alimenta `<img>` y canvas).
- `sharp` es transitiva y no declarada.
