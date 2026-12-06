---
type: research
topic: build, grafo de módulos y HTML
git_commit: f7241d2
---
# Research: build y módulos (Q5–Q7)

Análisis hecho con `npm run build` (21 s, `git status` limpio) y esbuild con `metafile:true` y las mismas opciones (salida idéntica byte a byte). Metafiles: `/tmp/claude-1001/-home-agents--t3-worktrees-twitch-predict-agent-issue-134-estatic-66ab653cfa702d92/ceb9b0c9-90f8-4a59-9709-6324b10d6cae/scratchpad/m/{mobile-app,landing}/meta.json`.

## Q5. `scripts/build.ts` (47 líneas)
- Borra `public/chunks` (L6). 10 llamadas esbuild con `outdir:'public'`, `bundle`, `format:'esm'`, `minify` (L8-17). `lol-operator` (L8) sin `splitting`; las otras 9 (`landing`, `brand-ui`, `streamer-ui`, `shared-market-preview`, `mobile-app`, `navbar-options`, `catalog`, `resolution`, `payout-showcase`) con `splitting:true`, `chunkNames:'chunks/[name]-[hash]'`. Cada llamada es un build aparte: los chunks solo se comparten dentro de una entrada (hash de contenido). Resultado: 155 archivos en `public/chunks` (9,9 MB).
- Tailwind genera `public/points-ui.css` (L18); copia 4 licencias a `public/brand/` (L19-22) y `resolution-card.css` a `public/` (L23).
- `rm dist`, `dist/server.js` (L27), `cp public dist/public` (L28), `dist/cloud/{server,worker,probe}.js` (L30).
- `cp public dist/web` (L32) copia TODO sin filtrar (`public`, `dist/public`, `dist/web` pesan 19 MB cada uno). Verifica `privacy.html` (L34-35). `public/index.html`→`dist/web/app.html` (L36), `public/landing.html`→`dist/web/index.html` (L37).
- Reescritura de `?v=` (L39-47): recorre solo `.html` de primer nivel de `dist/web` y `dist/public`; regex `(href|src)="/…\.(css|js)(?:\?v=…)?"`; pone los primeros 12 hex del sha256 del archivo en `dist/web/<asset>`; si el archivo no existe deja el link intacto. No reescribe páginas en subcarpetas (`dist/web/operador/lol/index.html` conserva `?v=5`/`?v=6`) ni rutas sin `/` inicial. Solo cubre `.css`/`.js` (no imágenes ni fuentes).
- Quién sirve: `Dockerfile:20` copia `dist/web` a `/srv` de Caddy, `Dockerfile:31` a la imagen Node; `src/cloud/app.ts:53` usa `dist/web` si existe `app.html`. `dist/public` no lo consume ninguna ruta encontrada. No hay test de `build.ts`.
- Diferencias `public/` vs `dist/web`: solo `app.html` extra y HTML reescritos.

## Q6. Grafo de imports
- `landing.js`: 251.998 B (gzip 81.957, br 71.551), 0 imports estáticos/dinámicos, sin chunks. 1 nivel.
- `mobile-app.js`: 240.443 B, 19 `import ... from "./chunks/..."` directos (todos en nivel 1). Clausura estática: 20 archivos, 722.425 B (gzip 230.780, br 199.114). Los chunks se importan entre sí (31 aristas) pero todos ya están en el nivel 1: descubrimiento estático = 2 niveles (entrada + 19 chunks en paralelo). Grandes: `chunk-IBQ2732Y` 206.259 B (@solana/web3.js, bn.js), `chunk-3VSZ7OCX` 135.547 B (react-dom), `chunk-FDIDF4DP` 32.714 B (tweetnacl), `chunk-UTTEKRL2` 28.177 B, `chunk-AWFP3RCK` 27.913 B.
- Único `import()` en `src`: `import('./crossmint-runtime.js')` con timeout de 8 s (`src/ui/managed-wallet-provider.tsx:32`, tipo L16); en el bundle `import("./chunks/crossmint-runtime-R3FZPG6P.js")`. El runtime pesa 702.405 B y arrastra 8 chunks estáticos (206.532 B): 9 archivos / 908.937 B en 2 niveles. Este es el tercer nivel que ve el navegador (los "otros 9" del ticket). Subgrafo diferido completo: 132 archivos, 9,48 MB; 51 chunks `Ph*` de iconos (158.579 B) cuelgan de un import dinámico fuera de la clausura estática.
- `scripts/build.ts` no activa `metafile`; se puede obtener replicando sus opciones.
- Contenido propio de `mobile-app.js`: `src/ui/mobile-app.tsx` + tailwind-merge (27.515 B) + `@paper-design/shaders` (11.398 B) + paneles; `src/ui/mobile-entry.tsx:3-10`.

## Q7. HTML
- `public/landing.html`→`dist/web/index.html` y queda también `landing.html` (servido en `/`, `app.ts:257`). `public/index.html`→`dist/web/app.html`. Caddy mapea `/`→`index.html`, `/app`→`/app.html`.
- Head landing (`public/landing.html:9-11,16`): 3 `<link rel=stylesheet>` (`points-ui.css`, `landing.css`, `exclamation-fade.css`) y `<script type=module src=/landing.js?v=english-1>` al final del body. Sin preload/modulepreload/preconnect/rel=icon, sin `<img>` ni `<link>` de fuentes.
- Head app (`public/index.html:1`, 522 B en una línea): `points-ui.css?v=loading-20261204`, `mobile-app.css?v=loading-20261204`, `funding.css?v=one-purchase-7`, `mobile-app.js?v=loading-20261204`. Sin preload, fuentes ni imágenes.
- Tras build (`dist/web`): `points-ui.css?v=24febedfc991`, `landing.css?v=80d9055d02d9`, `exclamation-fade.css?v=7048ba33ad5e`, `landing.js?v=a109917db13d`; app: `mobile-app.css?v=6e3520220083`, `funding.css?v=bbff3928af5e`, `mobile-app.js?v=000be500336b`.
- Versiones manuales en `public/`: `landing.html:16` (`english-1`), `index.html:1`, `streamer.html:2`, `shared-market-preview.html:1`; todas se sobrescriben en `dist/web`. `operador/lol/index.html:2` (`?v=5`, `?v=6`) no. `optimistic-incentive-options.html` (rutas relativas) y `explorations/21st-concepts.html` no entran en la regex.
- `<img src=/brand/plot-logo-transparent.png width=1888 height=833>` en `beta`, `bot-setup`, `privacy`, `waitlist-error`, `waitlist-success`. `pitch/index.html` usa imágenes `data:`. `wallet.html` y `plot-markets.html` con head mínimo.

## Open Questions
- Qué dispara el `import()` de Crossmint en runtime (fuera de las preguntas).
- Si `dist/public` lo usa algo fuera de `src/server.ts`.
