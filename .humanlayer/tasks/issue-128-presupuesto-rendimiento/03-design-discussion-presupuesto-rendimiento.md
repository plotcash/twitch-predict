---
task: issue-128-presupuesto-rendimiento
type: design-discussion
repo: twitch-predict
branch: agent/issue-128-presupuesto-de-rendimiento-con-playwrigh-1ykz
sha: 7c319655570a2e84684df8a4132b97f659616e46
---

# Design discussion: presupuesto de rendimiento con Playwright y script de medición

## Summary of change request

Agregar (1) un E2E `tests/perf.e2e.ts` que falle en CI cuando `/` o `/app` piden más requests o más bytes de JS, CSS, fuentes o imágenes que un presupuesto, y cuando `/app` con sesión hace más requests a `/api/**` de los permitidos en sus primeros 30 s; (2) un solo archivo de presupuestos que los issues de la auditoría bajan al mejorar; (3) `npm run perf -- <url>`, un script manual que mide una URL real (TTFB, FCP, LCP, CLS, requests, bytes, con y sin 4G lenta simulada) y la latencia p50/p95 de los endpoints públicos; (4) una doc en `docs/`. No cambia código de producto ni `.github/workflows/`.

## Current State

- Ninguna prueba mira peso, cantidad de requests ni tiempos. Una regresión (un chunk más, una imagen más pesada, un polling más frecuente) entra a `main` y llega a plot.cash sin que nada la frene.
- La única línea de base es la tabla del ticket, medida a mano contra producción. Producción y el servidor E2E sirven distinto (el E2E no comprime y tiene un proveedor falso), así que esa tabla no sirve como presupuesto.
- `/app` con sesión hace polling cada 10 s (`account/me`, `plot/v1/account`, `plot/v1/markets`).

## Desired End State

- `npx playwright test` (el job de CI que ya existe) corre `tests/perf.e2e.ts`, que tarda unos segundos y da el mismo resultado en cualquier máquina. Si falla, el mensaje muestra lo medido junto al presupuesto, para que quien lo lea sepa si es una regresión o si tiene que actualizar el número.
- `tests/perf-budget.ts` es el único lugar con números. Un issue que mejora el rendimiento baja ahí el número correspondiente en la misma PR.
- `npm run perf -- https://plot.cash/app` imprime dos tablas, una de la página (sin límite y con 4G lenta) y otra de la API. Corre solo a mano.
- `docs/performance.md` explica cómo correr las dos cosas y cómo actualizar el presupuesto.

## What we're not doing

- No ponemos presupuesto de tiempos (TTFB, FCP, LCP) en CI: dependen de la máquina. Solo los mide el script manual.
- No agregamos compresión al servidor ni cambiamos código de producto, aunque los bytes sin comprimir dejen a la vista lo que gana `encode` en Caddy (eso es para otro issue).
- No cambiamos `.github/workflows/` ni `playwright.config.ts`.
- No medimos el popup de la extensión (en retiro, según `AGENTS.md`) ni páginas fuera de `/` y `/app`.
- No hay modo automático para regenerar el presupuesto (`PERF_UPDATE=1` o similar): con un archivo de diez números alcanza con editarlo a mano.
- No guardamos un historial de mediciones.

## Proposed End State Architecture

### Forma de los datos (primero)

El cambio cruza un límite: los números (presupuesto) los editan otros issues, y la medición vive en el test. Comparamos dos formas.

**Forma A, presupuesto anidado por escenario (elegida)**

```ts
// tests/perf-budget.ts — único dueño de los límites
export type AssetKind='script'|'stylesheet'|'font'|'image';
export type LoadBudget={requests:number;bytes:Record<AssetKind,number>};
export type Scenario='landingAnon'|'landingSession'|'appAnon'|'appSession';
const kb=(n:number)=>n*1024;
export const perfBudget={
  load:{landingAnon:{requests:10,bytes:{script:kb(259),stylesheet:kb(81),font:kb(217),image:kb(294)}}, …} satisfies Record<Scenario,LoadBudget>,
  appSessionApiFirst30s:15,
};

// tests/perf.e2e.ts — único dueño de la medición
type LoadMeasure=LoadBudget; // misma forma: lo medido se compara campo a campo
async function measureLoad(page:Page,path:'/'|'/app'):Promise<LoadMeasure>;
async function countApiRequests(page:Page,windowMs:number):Promise<string[]>;
```

**Forma B, lista plana de reglas**

```ts
export const rules=[{page:'/',session:false,metric:'bytes.script',max:265216},{page:'/app',session:true,metric:'api30s',max:15},…];
```

Elegimos A. En A, quien llama solo recorre `Object.entries(perfBudget.load)` y compara dos objetos con la misma forma, y TypeScript obliga a que cada escenario tenga todas las métricas. En B, el test tiene que interpretar strings de métrica (`'bytes.script'`) y cuidar que no haya reglas duplicadas o faltantes. El estado (los límites) queda con un solo dueño, el archivo de presupuesto. La medición (cómo se cuenta) queda con otro, el test. El script manual no importa el presupuesto: mide otra cosa (producción, con tiempos).

### Flujo del E2E

```mermaid
flowchart LR
  A[contexto 360x740 Pixel 8] --> B{escenario}
  B -- anon --> C[page nueva]
  B -- session --> D[signIn en page 1, cerrarla] --> C2[page nueva en el mismo contexto]
  C --> E["on('request') + goto(path, networkidle)"]
  C2 --> E
  E --> F[agrupar por resourceType, bytes = body().length] --> G[expect medido <= perfBudget.load]
  D --> H[page nueva + clock.install + pauseAt t0] --> I["goto /app networkidle; runFor 10000, 10000, 9999 con networkQuiet entre medio"] --> J[contar /api/** <= appSessionApiFirst30s]
```

### Script manual

`scripts/perf.ts` (tsx), con el patrón `main(argv, deps)` exportado que devuelve el código de salida (`scripts/byte-ambiguous.ts`). Exporta funciones puras (`percentile`, `formatTable`, `parseArgs`) que se testean en `tests/perf-script.test.ts`. Usa `chromium` de `@playwright/test` como librería (`scripts/plot-live-login.ts`) y CDP para la red y la CPU.

## Decisiones tomadas

1. **Los presupuestos salen de lo medido en el servidor E2E, no de la tabla del ticket.** Evidencia (prototipo en el scratchpad con `scripts/with-postgres.sh` y una config de Playwright aparte, 3 corridas): `/` tiene 9 requests en el E2E y 11 en producción. Los bytes son sin comprimir (no hay `compression` ni `encode`) y coinciden con los tamaños de archivo del research. Lo medido:

   | Escenario | Requests | script | stylesheet | font | image |
   |---|---|---|---|---|---|
   | `/` anon | 9 | 251 998 | 78 926 | 210 992 | 286 677 |
   | `/` con sesión | 9 | igual | igual | igual | igual |
   | `/app` anon | 30 | 722 465 (20) | 140 754 | 210 992 | 59 054 |
   | `/app` con sesión | 33 | 722 465 | 140 754 | 210 992 | 17 554 |
   | `/app` con sesión, `/api/**` en [0, 30 s) | 13 | | | | |

2. **Los bytes y los requests son deterministas.** Evidencia: en 3 corridas con reloj real, cada escenario dio los mismos bytes al byte, y en 2 corridas más dio lo mismo con `devices['Pixel 8']` (isMobile, DPR 2.625) que con solo `setViewportSize`. Hubo una excepción: en una corrida, `/app` con sesión contó 34 requests en lugar de 33, por un `/api/plot/v1/config` que había salido de la página de `signIn` y terminó después de engancharse el listener. Por eso se decidió el punto 4.
3. **"Hasta que termina de cargar" = `page.goto(path,{waitUntil:'networkidle'})` con el reloj real.** Evidencia: `/` y `/app` (anon y con sesión) llegan a networkidle en menos de 1 s, y el primer poll sale a los 10 s, así que nunca entra en la carga. La bandera es la que trae Playwright, sin heurísticas propias. Se cuenta con `page.on('request')`, que incluye también los requests fallidos, y los bytes con `response.body().length`, que es independiente de `Content-Encoding`.
4. **Sesión de fixture = `signIn(page)` real de `tests/fixtures/phantom.ts`, y después una página nueva del mismo contexto** (el `localStorage.pointsToken` se comparte). Motivo: el criterio pide medir el polling real, y con `page.route` simulado contaríamos lo que nosotros mismos respondemos. La página nueva evita que se cuelen requests de la página de login. Evidencia: con página nueva, 3 de 3 corridas dieron 33 requests de carga.
5. **La ventana de 30 s usa el reloj falso de Playwright (`page.clock`).** Se pausa en t0 antes del `goto`, después `runFor(10000)`, `runFor(10000)`, `runFor(9999)`, y entre cada paso se espera a que la red quede quieta. Ojo: `waitForLoadState('networkidle')` vuelve enseguida si la página ya llegó a ese estado una vez, y en el prototipo funcionó gracias a un `waitForTimeout(600)` extra. Por eso el test usa un helper propio, `networkQuiet(page)`: lleva la cuenta de requests en vuelo (`request` / `requestfinished` / `requestfailed`) y resuelve cuando hay 0 durante 500 ms reales, que es la misma regla que networkidle. Evidencia: 3 de 3 corridas dieron 13 requests a `/api/**` (7 de carga y 2 polls de 3), con la UI renderizada y unos 2,6 s de reloj de pared. Un `runFor(1)` más lleva el total a 16: el tercer poll cae exactamente en 30 000 ms virtuales. Por eso la ventana es [0, 30 s) y queda fuera de los 30 s. Con reloj real, el tercer poll caía entre 30,2 y 30,5 s, a ~200 ms del corte, y bastaba un CI lento para que contara o no.
6. **Margen chico.** Bytes: lo medido × 1,05, redondeado hacia arriba al KB (1024). Requests: lo medido × 1,10, redondeado hacia arriba (mínimo +1). Quedan así: `/` 10 req, script 259 KB, css 81 KB, font 217 KB, image 294 KB. `/app` anon 33 req, script 741 KB, css 145 KB, font 217 KB, image 61 KB. `/app` con sesión 37 req, image 18 KB (el resto, igual que anon). API en 30 s: 15. Motivo: como la medición es determinista, el margen no absorbe ruido. Solo deja pasar cambios chicos legítimos sin dejar pasar un chunk o una imagen nueva.
7. **Viewport:** `test.use({...devices['Pixel 8'],viewport:{width:360,height:740}})`. Motivo: es lo que midió el ticket y lo que pide `AGENTS.md` (360 px). Medido arriba, da lo mismo que sin emulación.
8. **Un solo archivo: `tests/perf-budget.ts`, en TS y no en JSON.** Motivo: el tipo `satisfies Record<Scenario,LoadBudget>` obliga a que cada escenario tenga todas las métricas, `tsconfig` ya incluye `tests/**/*.ts` y no se recoge como test porque Playwright busca `*.e2e.ts` y `npm test` busca `*.test.ts`.
9. **Escenarios:** los cuatro de la tabla (`/` y `/app`, anon y con sesión) más la ventana de API, todos en `tests/perf.e2e.ts`. El mensaje de fallo incluye lo medido y el presupuesto (`expect(measure,…).toEqual`/`toBeLessThanOrEqual` por campo, con un mensaje que trae el JSON medido). Motivo: así el siguiente issue copia el número sin volver a medir.
10. **Script `npm run perf -- <url>`:** `"perf":"tsx scripts/perf.ts"`. La URL es obligatoria, y sin ella sale `console.error` con el uso y exit 2. Opción `--samples N` (por defecto 8, como el ticket; el rate limit de 1200/min lo permite). Endpoints, sobre el origen de la URL: `/live`, `/api/health`, `/api/plot/v1/markets`, `/api/plot/v1/config`. Son públicos y no llaman a terceros (se descarta `/api/twitch/search`). Percentil por nearest-rank. Salida en texto plano con `padEnd` (`scripts/lol-next-game.ts`). La doc avisa que `/markets` tiene una caché de 3 s: la primera muestra suele ser fría y el resto calientes.
11. **4G lenta = el throttling devtools de Lighthouse para mobile:** latencia 562,5 ms, bajada 1474,56 kbps (184 320 B/s), subida 675 kbps (84 375 B/s), CPU ×4, aplicado con `Network.emulateNetworkConditions` y `Emulation.setCPUThrottlingRate` por CDP. Motivo: es la definición pública más común de "4G lenta + CPU ×4", que es lo que dice el ticket. Cada perfil corre en un contexto nuevo (sin caché) con Pixel 8 a 360×740. Métricas: TTFB (`navigation.responseStart`), FCP (`paint`), LCP y CLS (`PerformanceObserver` buffered, registrado con `addInitScript`; CLS sin `hadRecentInput`), requests y bytes transferidos (`request.sizes()`, porque en producción interesa el peso comprimido).
12. **Tests del script:** solo las funciones puras (`parseArgs`, `percentile`, `formatTable`) en `tests/perf-script.test.ts` (`npm test`). La parte de Playwright contra la red real no se testea en CI, porque el ticket dice que no corre ahí.
13. **CI:** el E2E entra solo por el job existente (`testMatch:'*.e2e.ts'`) y cumple el check `PR demo` (`scripts/pr-demo.mjs:8`). No toca workflows. El job ya hace `npm run build` antes.
14. **Doc:** `docs/performance.md`, en español, con las secciones "Correr el presupuesto", "Cuando falla", "Actualizar el presupuesto" (bajar el número en la PR que mejora; subirlo solo con motivo escrito en la PR) y "Medir producción" (`npm run perf`), siguiendo `docs/bombadil.md`.

## Design Questions

Ninguna. Es tooling de tests: no toca producto, dinero, datos, permisos ni seguridad. Las dudas técnicas se resolvieron con prototipo o a partir del repo.

## Resolved Design Questions

(vacío)

## Patterns to follow

Sesión real (actual, `tests/fixtures/phantom.ts:18`):
```ts
export async function signIn(page:Page){const wallet=await phantomProvider(page);await page.goto('/app');await page.getByRole('button',{name:'Continue with Phantom',exact:true}).click();await page.waitForURL('**/app#markets');return wallet;}
```

Propuesto, medición de carga aislada (lo que se validó en el prototipo):
```ts
await signIn(page); await page.close();
const p=await context.newPage();
const pending:Promise<void>[]=[]; const rows:{kind:string;bytes:number}[]=[];
p.on('request',r=>pending.push((async()=>{const res=await r.response();rows.push({kind:r.resourceType(),bytes:res?(await res.body().catch(()=>Buffer.alloc(0))).length:0});})()));
await p.goto('/app',{waitUntil:'networkidle'}); await Promise.all(pending);
```

Propuesto, ventana de API determinista:
```ts
await p.clock.install({time:T0}); await p.clock.pauseAt(T0);
await p.goto('/app',{waitUntil:'networkidle'});
for(const step of [10_000,10_000,9_999]){await p.clock.runFor(step);await networkQuiet(p);} // 0 en vuelo durante 500 ms reales
expect(api.length).toBeLessThanOrEqual(perfBudget.appSessionApiFirst30s);
```

Script con exit code testeable (actual, `scripts/byte-ambiguous.ts:17,50-52`): `export async function main(argv,env,deps):Promise<number>` y `if(import.meta.url===pathToFileURL(process.argv[1]).href)process.exit(await main(...))`.
