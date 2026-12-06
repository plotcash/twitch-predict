# Presupuesto de rendimiento con Playwright y script de medición

## Problema
No hay ninguna medición de rendimiento en el repo: los E2E verifican comportamiento, no tiempos, peso ni cantidad de requests. Una regresión de latencia entra a `main` (y a plot.cash) sin que nada la frene, y los issues de la auditoría del 2026-12-06 no tienen una vara común para demostrar su mejora.

Línea de base medida ese día contra plot.cash con Playwright (Pixel 8, 360×740, sin sesión):

| Página | Red | TTFB | FCP | LCP | Requests | Transferido |
|---|---|---|---|---|---|---|
| `/` | sin límite | 120 ms | 252 ms | 332 ms | 11 | 604 KB |
| `/` | 4G lenta + CPU ×4 | 106 ms | 1188 ms | 3372 ms | 11 | 604 KB |
| `/app` | sin límite | 418 ms | 668 ms | 1016 ms | 43 | 796 KB |
| `/app` | 4G lenta + CPU ×4 | 191 ms | 2204 ms | 5260 ms | 43 | 816 KB |

API (TTFB con `curl`, 8 muestras): `/api/plot/v1/markets` 1,7–3,1 s con la caché fría y ~170 ms con la caché caliente; `/live` 105–190 ms; `/api/health` 190–265 ms.

## Resultado esperado
El repo tiene una medición repetible y un presupuesto que falla en CI cuando se rompe, más una forma de medir producción a mano.

## Criterios de aceptación
- [ ] Hay un E2E (`tests/perf.e2e.ts`) que corre contra el servidor de prueba y falla si se excede un presupuesto **determinista** (no depende de la velocidad de la máquina): cantidad de requests y bytes de JS, CSS, fuentes e imágenes hasta que `/` y `/app` terminan de cargar, a 360 px, sin sesión y con una sesión de fixture.
- [ ] Con sesión de fixture, cuenta los requests a `/api/**` de los primeros 30 s de `/app` (carga + polling) y falla si superan el presupuesto.
- [ ] Los presupuestos iniciales son los valores actuales con un margen chico, y viven en un solo archivo que los demás issues bajan al mejorar.
- [ ] Hay un script (`npm run perf -- <url>`) que mide una URL real con Playwright (TTFB, FCP, LCP, CLS, requests, bytes, con y sin red 4G simulada) y la latencia de los endpoints públicos de la API (p50 y p95 de N muestras), y lo imprime como tabla. No se corre en CI.
- [ ] `docs/` explica cómo correrlo y cómo actualizar el presupuesto.
- [ ] No cambia `.github/workflows/`: el E2E entra por el job Playwright que ya existe.

## Módulos y estado
De este issue: `tests/perf.e2e.ts`, el archivo de presupuestos, el script de medición, su doc y la entrada en `package.json`. No toca código de producto.

## Contexto
Auditoría de rendimiento del 2026-12-06. Objetivo general del dueño: bajar el tiempo de respuesta a la mitad y llevar la latencia al mínimo.

Depende de: ninguno

