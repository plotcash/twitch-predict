# #134 Estáticos: bajar el peso de imágenes y fuentes y fijar la caché en el repo

## Problema
Los archivos estáticos pesan más de lo necesario y su política de caché depende de los defaults de Cloudflare, no del repo. Medido contra plot.cash el 2026-12-06:

**Peso**
- `/brand/plot-wordmark.jpg`: **264 KB** y es el LCP de la landing (3,4 s en 4G lenta; la imagen sola tarda 2,2 s).
- `/fonts/inter.woff2`: **207 KB** (variable completa, sin subset). Se descubre tarde, desde el CSS, y en `/app` compite con el JS: 2,0 s en 4G lenta. `mobile-app.css` además declara Space Grotesk.
- La landing transfiere 604 KB en 11 requests; el 78 % son esa imagen y esa fuente.
- En `public/brand/` quedan PNG de 0,8 y 1,3 MB (`plot-logo-transparent.png`, `chameleon-poses.png`) y `public/fonts` y `public/showcase-fonts` incluyen `.ttf` de hasta 877 KB; hay que confirmar qué páginas públicas los sirven.

**Cascada de módulos**
- `/app` carga `mobile-app.js` y recién al ejecutarlo descubre 19 chunks más (y después otros 9): tres niveles de descubrimiento sin `modulepreload`. Son 28 requests de JS con muchos chunks de 1–3 KB.

**Caché**
- `deploy/Caddyfile` no define `Cache-Control` para estáticos ni compresión; lo que llega al navegador (`max-age=14400`, brotli) lo agrega Cloudflare. Los chunks tienen hash en el nombre y los CSS/JS de entrada llevan `?v=<hash>` (`scripts/build.ts`), pero se revalidan cada 4 horas en vez de ser inmutables.
- Imágenes y fuentes no llevan versión en la URL, así que no pueden tener caché larga sin riesgo.
- El HTML no tiene política explícita (Cloudflare lo marca `DYNAMIC`): el TTFB de `/app` varió entre 175 y 420 ms según la muestra.
- `landing.html` referencia `/landing.js?v=english-1` a mano; el build lo reescribe, pero es el único con versión manual en el fuente.

## Resultado esperado
La primera visita baja menos bytes y las siguientes no vuelven al origen por nada que no cambió; la política de caché está escrita en el repo.

## Criterios de aceptación
- [ ] La landing transfiere 250 KB o menos en la primera visita (hoy 604 KB) y su LCP en 4G lenta + CPU ×4 es 2,0 s o menos (hoy 3,4 s).
- [ ] La imagen LCP de la landing se sirve en un formato moderno, al tamaño en que se muestra a 360 px y con densidades mayores por `srcset`, con `width`/`height` para no mover el layout, y con prioridad alta.
- [ ] Las fuentes que usan `/` y `/app` pesan menos de 60 KB en total (subset de los caracteres y pesos que se usan), se precargan las que hacen falta para el primer render y se mantiene `font-display: swap`. Las licencias OFL siguen publicadas.
- [ ] El HTML de `/app` y `/` declara `modulepreload` de los chunks que su entrada importa estáticamente, generado por el build; el JS inicial de `/app` no tiene tres niveles de descubrimiento.
- [ ] Todo archivo con hash de contenido en el nombre o en `?v=` responde `Cache-Control: public, max-age=31536000, immutable`; imágenes y fuentes pasan a tener versión por contenido para poder entrar en esa regla.
- [ ] El HTML responde con una política explícita que deja ver un despliegue enseguida (revalidación) y permite a Cloudflare servirlo sin ir al origen en cada visita; se documenta qué hay que configurar en Cloudflare, si algo, como paso manual.
- [ ] Un despliegue nuevo se sigue viendo en la siguiente carga, sin mezclar HTML nuevo con chunks viejos ni al revés (`deploy/smoke.sh` lo sigue verificando).
- [ ] Las cabeceras de seguridad y la CSP del Caddyfile no cambian; `tests/content-security-policy.e2e.ts` sigue pasando.
- [ ] Bajan los presupuestos de bytes de `tests/perf.e2e.ts` y un test verifica las cabeceras de caché que sirve el servidor de prueba o el Caddyfile.
- [ ] Los archivos pesados que ninguna página pública usa salen del release web (`dist/web`), sin romper showcases ni `/pitch`.

## Módulos y estado
De este issue: `scripts/build.ts`, `deploy/Caddyfile`, `public/*.html` en lo que hace a `<head>`, `public/brand/`, `public/fonts/`, los `@font-face` de `src/ui/theme.css` y `public/*.css`, y el `express.static` de `src/cloud/app.ts:259` (solo sus opciones de caché).

No toca: el orden de arranque de la app ni cuándo se carga Crossmint (issue del arranque), ni `.github/workflows/`.

## Contexto
Auditoría de rendimiento del 2026-12-06. Si la PR necesita un cambio en el panel de Cloudflare, es un paso manual de despliegue: listarlo y no encolar.

## Qué está medido y qué es hipótesis
- **Medido:** pesos, cabeceras de caché y tiempos de cada archivo contra plot.cash.
- **Sin confirmar:** qué páginas públicas usan los PNG y `.ttf` pesados, y qué reglas de caché hay configuradas en el panel de Cloudflare (solo se vieron las cabeceras resultantes). Los objetivos de 250 KB y 60 KB son metas propuestas.

Depende de: #128

