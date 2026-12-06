---
task: issue-128-presupuesto-rendimiento
type: spec-funcional
fuente: ticket.md, 03-design-discussion-presupuesto-rendimiento.md
---

# Spec funcional: presupuesto de rendimiento y script de medición

## Qué cambia para quien desarrolla

1. `npx playwright test` (el job E2E de CI que ya existe) incluye `tests/perf.e2e.ts`. Ese test falla cuando `/` o `/app` piden más requests o más bytes de lo que permite el presupuesto, o cuando `/app` con sesión hace más requests a `/api/**` de lo permitido en sus primeros 30 s.
2. Todos los límites están en `tests/perf-budget.ts`. Un issue que mejora el rendimiento baja el número ahí, en la misma PR.
3. `npm run perf -- <url>` mide una URL real a mano e imprime tablas. CI no lo corre.
4. `docs/performance.md` explica cómo correr las dos cosas y cómo actualizar el presupuesto.

No hay cambios de producto. Para el usuario de plot.cash no cambia nada.

## Definiciones

- **Escenario de carga**: una página (`/` o `/app`) y un estado de sesión (sin sesión o con la sesión de fixture). Son cuatro: `landingAnon`, `landingSession`, `appAnon`, `appSession`.
- **Sesión de fixture**: sesión obtenida con el login real de Phantom falsa (`signIn` de `tests/fixtures/phantom.ts`). La medición se hace en una página nueva del mismo contexto, no en la que hizo el login.
- **Terminó de cargar**: `page.goto(path, {waitUntil: 'networkidle'})` resolvió y todas las respuestas observadas terminaron de leerse.
- **Requests de carga**: todo request que la página emite entre el inicio del `goto` y "terminó de cargar", también los fallidos y `POST /api/events`.
- **Bytes por tipo**: suma de los cuerpos de respuesta (sin comprimir, como los sirve el servidor E2E) de los requests de carga con `resourceType` `script`, `stylesheet`, `font` o `image`. Los demás tipos cuentan solo como requests.
- **Ventana de API**: requests con pathname `/api/**` emitidos por `/app` con sesión en el intervalo [0 ms, 30 000 ms) de reloj virtual, contando desde el inicio de la navegación. El tercer poll, que sale exactamente a los 30 000 ms, queda afuera.
- **Viewport**: Pixel 8 (isMobile, hasTouch, DPR 2.625) con viewport 360 × 740.

## Criterios de aceptación

### Presupuesto en E2E

**CA-1 (`/` sin sesión)**
Dado el servidor E2E levantado sobre un `npm run build` actual, viewport 360 × 740 y sin sesión,
cuando `tests/perf.e2e.ts` carga `/` hasta que termina de cargar,
entonces el test pasa si la cantidad de requests de carga y los bytes de `script`, `stylesheet`, `font` e `image` son menores o iguales que `perfBudget.load.landingAnon`, y falla si alguno es mayor.

**CA-2 (`/` con sesión)**
Dado lo mismo que en CA-1, pero con la sesión de fixture,
cuando el test carga `/` en una página nueva del contexto con sesión,
entonces compara contra `perfBudget.load.landingSession` con la misma regla que CA-1.

**CA-3 (`/app` sin sesión)**
Dado lo mismo que en CA-1,
cuando el test carga `/app` sin sesión,
entonces compara contra `perfBudget.load.appAnon` con la misma regla que CA-1.

**CA-4 (`/app` con sesión)**
Dado lo mismo que en CA-2,
cuando el test carga `/app` en una página nueva del contexto con sesión,
entonces compara contra `perfBudget.load.appSession` con la misma regla que CA-1. Los requests que salieron de la página de login no se cuentan.

**CA-5 (polling de `/app` en 30 s)**
Dado `/app` con la sesión de fixture y el reloj de Playwright pausado al inicio,
cuando el test avanza el reloj 10 000, 10 000 y 9 999 ms, y entre cada paso espera a que no quede ningún request en vuelo durante 500 ms reales,
entonces el test pasa si la cantidad de requests a `/api/**` en la ventana de API es menor o igual que `perfBudget.appSessionApiFirst30s`, y falla si es mayor.

**CA-6 (determinismo)**
Dado el mismo build y el mismo código,
cuando `tests/perf.e2e.ts` corre dos veces seguidas (`--repeat-each=2`) en cualquier máquina que pase el resto de los E2E,
entonces las dos corridas dan exactamente los mismos números en todos los escenarios. El test no compara ningún tiempo de reloj de pared (TTFB, FCP, LCP ni duración).

**CA-7 (mensaje de fallo útil)**
Dado un escenario que excede su presupuesto,
cuando el test falla,
entonces el mensaje muestra el escenario, la métrica excedida, el valor medido y el límite, más el JSON con todo lo medido en ese escenario. Si se exceden varias métricas de un escenario, se informan todas en la misma corrida (no se corta en la primera).

**CA-8 (un solo archivo de presupuestos)**
Dado el repo después de este issue,
cuando alguien quiere cambiar un límite,
entonces lo cambia solo en `tests/perf-budget.ts`. `tests/perf.e2e.ts` no tiene ningún límite numérico. Los valores iniciales son los de la sección "Valores iniciales". Si un escenario no tiene todas las métricas, `npm run typecheck` falla.

### Script manual

**CA-9 (uso y errores de argumentos)**
Dado `npm run perf` sin URL, con una URL que no es `http:` ni `https:`, o con un `--samples` que no es un entero entre 1 y 100,
cuando se ejecuta,
entonces imprime en stderr el motivo y la línea de uso, sale con código 2 y no abre ningún navegador ni hace requests.

**CA-10 (medición de página)**
Dado `npm run perf -- <url>` con una URL alcanzable,
cuando termina,
entonces imprime una tabla "Página" con una fila por perfil (`sin límite` y `4G lenta + CPU ×4`) y las columnas TTFB (ms), FCP (ms), LCP (ms), CLS, requests y transferido (KB). Cada perfil corre en un contexto nuevo, sin caché, Pixel 8 a 360 × 740. Una métrica que el navegador no reporta se muestra como `—`, no como 0.

**CA-11 (latencia de API)**
Dado el mismo comando, con `--samples N` (por defecto 8),
cuando termina,
entonces imprime una tabla "API" con una fila por endpoint (`/live`, `/api/health`, `/api/plot/v1/markets`, `/api/plot/v1/config`, sobre el origen de la URL), con las columnas endpoint, status, muestras, p50 (ms) y p95 (ms). El tiempo de cada muestra es el tiempo hasta recibir los headers, y las muestras se toman en serie. Los percentiles se calculan con nearest-rank.

**CA-12 (fallos durante la medición)**
Dado un endpoint que responde con un status que no es 2xx,
cuando se mide,
entonces su fila muestra ese status y los percentiles igual.
Dado un endpoint o una página que no responde (error de red o timeout de 30 s),
cuando se mide,
entonces su fila muestra `error` en status y `—` en las métricas, el resto de las filas se mide igual, y el script sale con código 1. Si todo se midió, sale con 0.

**CA-13 (fuera de CI)**
Dado el repo después de este issue,
cuando corre CI (`npm test` y `npx playwright test`),
entonces el script no se ejecuta contra la red: solo corren sus tests unitarios con dependencias falsas. `.github/workflows/` no tiene cambios.

### Documentación

**CA-14 (doc)**
Dado `docs/performance.md`,
cuando alguien lo lee,
entonces encuentra cómo correr el presupuesto en local (build previo y comando), qué hacer cuando falla, cómo actualizar el presupuesto (bajarlo en la PR que mejora; subirlo solo con el motivo escrito en la PR) y cómo medir producción con `npm run perf`, con la aclaración de que los bytes del E2E son sin comprimir y los del script son transferidos, y de que `/api/plot/v1/markets` tiene una caché de 3 s (la primera muestra suele ser fría).

## Valores iniciales (medido en el servidor E2E, con margen)

Bytes: medido × 1,05, redondeado hacia arriba al KB (1 KB = 1024 B). Requests: medido × 1,10, redondeado hacia arriba, con un mínimo de +1.

| Escenario | requests | script | stylesheet | font | image |
|---|---|---|---|---|---|
| `landingAnon` | 10 | 259 KB | 81 KB | 217 KB | 294 KB |
| `landingSession` | 10 | 259 KB | 81 KB | 217 KB | 294 KB |
| `appAnon` | 33 | 741 KB | 145 KB | 217 KB | 61 KB |
| `appSession` | 37 | 741 KB | 145 KB | 217 KB | 18 KB |
| `appSessionApiFirst30s` | 15 | | | | |

Si al implementar la medición da distinto que en la tabla de la decisión 1 del design discussion (por ejemplo, porque cambió el build en `main`), se recalcula con la misma regla y se anota en la PR.

## UI y anchos de pantalla

No hay UI nueva. 360 × 740 es el viewport de medición que pidió el ticket y `AGENTS.md`. No se mide a 320 px, ni en tablet ni en desktop: los bytes y requests no dependen del ancho (lo verificó el prototipo con y sin emulación).

## Qué queda afuera

- Presupuestos de tiempo (TTFB, FCP, LCP, CLS) en CI.
- Compresión en el servidor o en Caddy, y cualquier cambio de producto.
- Cambios en `.github/workflows/` o en `playwright.config.ts`.
- Otras páginas fuera de `/` y `/app`, y el popup de la extensión.
- Regeneración automática del presupuesto e historial de mediciones.
- Endpoints con auth o que llaman a terceros en el script (`/api/twitch/search`, `/api/account/me`, etc.).
