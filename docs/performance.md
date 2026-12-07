# Presupuesto de rendimiento

Dos herramientas, con objetivos distintos:

- **Presupuesto en E2E** (`tests/perf.e2e.ts`): falla si `/` o `/app` piden más requests o más bytes que los límites de [`tests/perf-budget.ts`](../tests/perf-budget.ts), o si `/app` con sesión hace demasiados requests a `/api/**` en sus primeros 30 s. Corre en CI con el resto de los E2E.
- **`npm run perf`** (`scripts/perf.ts`): mide a mano una URL real (por ejemplo, producción) e imprime tiempos de página y latencia de API. No corre en CI.

Se mide en Pixel 8 con viewport 360 × 740, igual que el resto de la UI mobile-first.

## Correr el presupuesto

Necesita el build previo, porque el servidor E2E sirve `dist/web`:

```bash
npm run build
bash scripts/with-postgres.sh npx playwright test tests/perf.e2e.ts
bash scripts/with-postgres.sh npx playwright test tests/perf.e2e.ts --repeat-each=2   # chequear determinismo
```

El archivo cubre cinco casos: `landing sin sesión`, `landing con sesión`, `app sin sesión`, `app con sesión` y `app con sesión: /api/** en los primeros 30 s`. Los cuatro de carga cuentan los requests y los bytes de `script`, `stylesheet`, `font` e `image`. El quinto avanza un reloj virtual 29 999 ms (10 000, 10 000 y 9 999) y cuenta los requests a `/api/**`: el tercer poll sale a los 30 000 ms exactos y queda afuera de la ventana. El test no compara tiempos de reloj de pared, así que da los mismos números en cualquier máquina.

Usa el puerto 1358, como los demás E2E: no se puede correr al mismo tiempo que otra corrida de Playwright.

## Cuando falla

El mensaje dice el escenario, la métrica, lo medido, el límite y el JSON con todo lo medido en ese escenario. Si se exceden varias métricas, salen todas en la misma corrida:

```text
appSession bytes.script: medido 800000 > presupuesto 758784
appSession {"requests":37,"bytes":{"script":800000,...}}
```

1. Corré `npm run build` de nuevo: un `dist/web` viejo da números viejos.
2. Mirá qué agregó la rama: un chunk nuevo de JS, una imagen sin optimizar, una fuente extra o un request nuevo al cargar.
3. Si el aumento es un error, arreglalo. Si es el costo de una feature, ver "Actualizar el presupuesto".

## Actualizar el presupuesto

Los límites viven solo en `tests/perf-budget.ts`; `tests/perf.e2e.ts` no tiene números.

- **Bajarlos**: la PR que mejora el rendimiento baja el límite en el mismo cambio, para que la mejora no se pierda.
- **Subirlos**: solo con el motivo escrito en la PR (qué feature lo causa y por qué no se puede evitar).
- **Escenario nuevo**: agregalo a `Scenario` y a `perfBudget.load`; `npm run typecheck` falla si falta alguna métrica.

Regla de los valores iniciales, medidos en el servidor E2E: bytes = medido × 1,05, redondeado hacia arriba al KB (1 KB = 1024 B); requests = medido × 1,10, redondeado hacia arriba, con un mínimo de +1. Para recalcular, corré el test con el límite en 1 y leé el JSON del mensaje.

Los bytes del E2E son los cuerpos de respuesta **sin comprimir**, tal como los sirve el servidor E2E. No son lo que baja el usuario en producción.

### Presupuestos de fuente e imagen (issue #134)

El issue #134 bajó dos presupuestos en `tests/perf-budget.ts`: `font` (los cuatro escenarios de carga) e `image` de la landing (`landingAnon` y `landingSession`). Los valores salen de la regla de arriba aplicada a lo medido tras el cambio: las fuentes son subsets WOFF2 de Inter y Space Grotesk, y el wordmark es un WebP con `srcset`. `image` de `/app`, `script`, `stylesheet` y `requests` no cambiaron.

- Si un límite de `font` se pasa, primero mirá si alguien agregó caracteres, pesos o ejes al subset. Se regenera con `npm run assets` (ver "Fuentes e imágenes optimizadas"); no se copia una fuente completa a `public/fonts/`.
- Si el de `image` de la landing se pasa, mirá si el wordmark volvió a pesar más (una variante nueva en `public/brand/` o un `srcset` que ya no coincide con el preload).
- Los números no se repiten en este documento: la única fuente es `tests/perf-budget.ts`.

### Requests de `/app` en 30 s (issue #135)

El issue #135 bajó `appSessionApiFirst30s` con la regla de arriba aplicada a lo medido tras el cambio. Bajó por dos motivos:

- El feed llega por `GET /api/plot/v1/markets/stream` (SSE): una sola conexión por pestaña visible reemplaza los `GET /markets` cada 10 s. Si el stream falla, la app vuelve al polling de 10 s y pide lo mismo que antes.
- La sesión (`GET /api/account/me`) se pide cada 60 s y ante un 401, no cada 10 s (ver `docs/account-sessions.md`).

`tests/perf.e2e.ts` ignora los requests de tipo `eventsource` al esperar que la red quede quieta, porque el stream nunca termina. Igual cuenta como un request en el presupuesto y en `appSession.requests`.

### Fuentes e imágenes optimizadas

Los originales viven en `assets/fonts/` y `assets/brand/` y no se publican. `npm run assets` regenera, a mano, lo que sí se publica (`public/fonts/inter.woff2`, `public/fonts/space-grotesk.woff2` y `public/brand/plot-wordmark-{525,1050,1575}.webp`) y esa salida se commitea. Un test vuelve a generar las fuentes y exige bytes idénticos a lo commiteado, y otro verifica los anchos de las variantes del wordmark.

## Caché de estáticos

La política vive en `src/cloud/static-cache.ts` (Express, para paridad con los E2E) y se repite literalmente en `deploy/Caddyfile` (producción: Caddy sirve `dist/web`). Un test unitario exige que el `Caddyfile` contenga las mismas cadenas y el mismo patrón. Caddy no comprime (`encode` no está): la compresión (brotli o zstd) la hace Cloudflare.

| Qué | Dónde se reconoce | `Cache-Control` |
|---|---|---|
| Archivo con hash | `*.<12 hex>.<ext>` y `/chunks/*-XXXXXXXX.js` | `public, max-age=31536000, immutable` |
| HTML y resto de lo estático sin hash (`/landing.js`, `/mobile-app.js`, `/points-ui.css`, `/fonts/inter.woff2`, `/release.json`, redirects estáticos) | cualquier ruta que no sea de las de abajo ni con hash | `public, max-age=0, must-revalidate, s-maxage=60` |
| `/api/*`, `/auth/*`, `/live`, `/waitlist`, `/downloads/*` | sin cambios respecto de antes de #134 | exactamente las que ya tenían |
| Nombre con hash que no existe | 404 | sin `immutable` (Express conserva `no-store`; Caddy no le pone cabecera de un año) |

Las rutas sin hash siguen existiendo: un HTML anterior (con `?v=`) o un rollback pide rutas sin hash y recibe el contenido actual con revalidación, así que nunca se guarda un año contenido bajo una URL vieja.

**Regla: todo asset referenciado lleva hash en el nombre; el JS usa `assetUrl`.** `npm run build` copia cada archivo referenciado a un nombre con hash (`/fonts/inter.3f2a9c0d1b4e.woff2`), reescribe los `href`/`src` de los HTML y los `url()` de los CSS, y declara en `<meta name="plot-assets">` los nombres vigentes. El HTML, que es lo único que se revalida, es el dueño de qué versión es la actual. Por eso:

- Un HTML o CSS nuevo no lleva `?v=` a mano: el build falla si queda alguno, o si un `href`/`src` absoluto apunta a un archivo que no existe en `dist/web`.
- El JS no escribe rutas de assets de marca: pide `assetUrl('/brand/plot-logo.webp')` (`src/brand.ts`). Sin build (Node, `public/` servido directo, harness de E2E) no hay `<meta>` y `assetUrl` devuelve la ruta sin hash, que existe.
- Un archivo nuevo que el JS pida por ruta tiene que agregarse a `brandAssetPaths` para que el build lo publique en el `<meta>`.
- `deploy/smoke.sh` verifica sobre la imagen real que `/` y `/app` responden con la política de HTML y que cada `href`/`src` con hash de ambas páginas responde 200 `immutable`.

Cloudflare: con la política de arriba el HTML sigue `DYNAMIC` en el edge hasta que se cree la Cache Rule opcional; ver "Caché" en [`docs/deployment/plot-cash-20261129.md`](deployment/plot-cash-20261129.md).

## Medir producción

```bash
npm run perf -- https://plot.cash/app
npm run perf -- https://plot.cash/app --samples 3
```

`--samples N` (entero entre 1 y 100, por defecto 8) es la cantidad de muestras por endpoint de API. Imprime dos tablas:

- **Página**: una fila por perfil (`sin límite` y `4G lenta + CPU ×4`), cada uno en un contexto nuevo y sin caché, con TTFB, FCP, LCP, 1er /api, CLS, requests y KB transferidos. `1er /api` es el instante, desde el inicio de la navegación, en que sale el primer request del mismo origen a `/api/**` (el más temprano de los `resource` timing). Una métrica que el navegador no reporta sale como `—`.
- **API**: una fila por endpoint (`/live`, `/api/health`, `/api/plot/v1/markets`, `/api/plot/v1/config`, sobre el origen de la URL) con status, muestras, p50 y p95 (nearest-rank). Las muestras se toman en serie y el tiempo es hasta recibir los headers.

Sale con 0 si midió todo, 1 si alguna fila es `error` (red caída o timeout de 30 s; el resto se mide igual) y 2 si los argumentos son inválidos (no abre el navegador).

Para probarlo contra el servidor E2E local, levantalo (`bash scripts/with-postgres.sh npx tsx scripts/e2e-server.ts`) y usá el host `twitch-predict.localhost`, no la IP: con `127.0.0.1` el servidor responde 403 `Origin not allowed`.

```bash
npm run perf -- http://twitch-predict.localhost:1358/app --samples 3
```

Cómo leer los números:

- **Bytes transferidos, no sin comprimir.** El script suma lo que viajó por la red (cuerpo comprimido más headers), así que es menor que los bytes del E2E. No los compares entre sí.
- **`/api/plot/v1/markets` tiene una caché de 3 s.** La primera muestra suele ser fría (más lenta) y las siguientes, si salen dentro de esos 3 s, pegan en la caché. Con pocas muestras el p95 refleja la fría; mirá también el p50.
- Los tiempos dependen de tu red y de tu máquina. Sirven para comparar antes y después desde el mismo lugar, no como límite.

### Transferencia y LCP de la landing en producción

```bash
npm run perf -- https://plot.cash/
```

Es la medición que cierra los criterios de peso y LCP de la landing del issue #134 (transferido de `/` de 250 KB o menos; LCP de `/` en el perfil `4G lenta + CPU ×4`, que se reporta contra la medición anterior). Se corre después del deploy y el resultado va en un comentario de la PR. Mirá la fila `4G lenta + CPU ×4` para el LCP y la columna "transferido" para el peso. El LCP de la landing lo sigue marcando `landing.js`, que este issue no toca.

**Por qué el E2E no mide esto.** `tests/perf.e2e.ts` suma cuerpos de respuesta sin comprimir y el servidor E2E no comprime; en producción Cloudflare entrega brotli o zstd, con un nivel que no controlamos. Una estimación local de brotli daría números que no son los de producción. Por eso en CI los presupuestos por tipo traban lo que #134 reduce (`font` e `image` de la landing), y la transferencia comprimida y el LCP se miden con `npm run perf` contra `https://plot.cash/`. No compares una cifra con la otra.

## Mediciones #133

`/app` sin sesión, perfil `4G lenta + CPU ×4`, comando `npm run perf -- http://twitch-predict.localhost:1358/app --samples 3` contra el servidor E2E (`scripts/e2e-server.ts`, un servidor por vez). "Antes" es `origin/main` anterior a esta rama (`7e5ee38`) y "después" es esta rama. Las dos filas locales se midieron con el mismo `scripts/perf.ts` de esta rama (el de `main` no tiene la columna "1er /api"), apuntado a cada servidor. La mediana es de 3 corridas válidas.

| Escenario | FCP | LCP | 1er /api | requests | KB transferidos |
|---|---|---|---|---|---|
| local antes | 6944 ms | 8636 ms | 6848 ms | 30 | 1141,3 (978,4 en una corrida) |
| local después | 5264 ms | 5292 ms | 2000 ms | 21 | 717,6 |
| plot.cash antes (ticket #133) | 2,2 s | 5,3 s | 4,8 s | — | — |

Sin límite de red, local pasa de FCP 220 ms / LCP 296 ms / 1er /api 185 ms (30 requests) a FCP 112-196 ms / LCP 132-228 ms / 1er /api 33-95 ms (21 requests).

Cómo leerla:

- **Local no es plot.cash.** El servidor E2E no tiene Crossmint (no hay `clientApiKey` válida, así que no hay precarga ni chunk del SDK) y sirve los assets sin comprimir. Con la 4G lenta eso pesa mucho más que en producción, que comprime y está detrás de CDN. Por eso los FCP y LCP locales son más altos que los de plot.cash y solo sirven para comparar antes y después desde la misma máquina.
- **Variación.** Entre corridas, "antes" quedó dentro de ±1 % en los tiempos y "después" dentro de ±7 % (una corrida dio FCP 5640 ms, LCP 5652 ms, 1er /api 2258 ms). Una corrida del "antes" cargó solo 25 requests y no reportó FCP ni LCP, y se descartó. Los KB de "antes" varían entre 978 y 1141 por la carga de imágenes y fuentes durante la ventana de medición.
- **Meta en plot.cash.** LCP ≤ 2,5 s y 1er /api < 1,5 s. No se puede comprobar en local: se mide con `npm run perf -- https://plot.cash/app --samples 3` tras el despliegue y el resultado se comenta en el issue #133.

## CI

`npm test` solo corre los tests unitarios del script (`tests/perf-script.test.ts`), con dependencias falsas y sin red. El presupuesto corre dentro del job `Playwright` de `ci.yml`. `npm run perf` nunca corre en CI.
