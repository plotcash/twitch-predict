---
task: issue-128-presupuesto-rendimiento
type: spec-tecnica
fuente: 04-spec-funcional.md, 03-design-discussion-presupuesto-rendimiento.md
---

# Spec técnica: presupuesto de rendimiento y script de medición

## Archivos

| Archivo | Acción | Dueño de |
|---|---|---|
| `tests/perf-budget.ts` | nuevo | los límites (único lugar con números) |
| `tests/perf.e2e.ts` | nuevo | cómo se mide en el servidor E2E |
| `scripts/perf.ts` | nuevo | medición manual de una URL real |
| `tests/perf-script.test.ts` | nuevo | tests unitarios del script (sin red ni navegador) |
| `package.json` | editar: agregar `"perf": "tsx scripts/perf.ts"` a `scripts` | |
| `docs/performance.md` | nuevo | doc |

No se tocan `src/`, `components/`, `lib/`, `public/`, `playwright.config.ts`, `scripts/e2e-server.ts` ni `.github/workflows/`. `tsconfig` ya incluye `tests/**/*.ts` y `scripts/**/*.ts`, y `npm run lint` ya cubre `tests` y `scripts`. `perf-budget.ts` no lo toma ningún runner: Playwright busca `*.e2e.ts` y `npm test` busca `tests/*.test.ts`.

## Forma de los datos

El límite que cruza el cambio está entre los números (que van a editar otros issues) y la medición (el test). Se evaluaron dos formas:

**A. Presupuesto anidado por escenario (elegida)**

```ts
export type AssetKind='script'|'stylesheet'|'font'|'image';
export type LoadBudget={requests:number;bytes:Record<AssetKind,number>};
export type Scenario='landingAnon'|'landingSession'|'appAnon'|'appSession';
export const perfBudget={load:{…} satisfies Record<Scenario,LoadBudget>, appSessionApiFirst30s:15};
```

**B. Lista plana de reglas**

```ts
export const rules=[{page:'/',session:false,metric:'bytes.script',max:265216}, …];
```

Se elige A. Lo medido (`LoadMeasure = LoadBudget`) tiene la misma forma que el límite, así que el test compara campo a campo sin interpretar strings, y `satisfies Record<Scenario,LoadBudget>` hace que el typecheck falle si falta un escenario o una métrica. Con B, el test tendría que parsear `'bytes.script'` y detectar reglas duplicadas o faltantes en runtime. Con A, el estado (los límites) tiene un solo dueño, `perf-budget.ts`, y quien llama solo recorre `Object.entries`. El script manual no importa el presupuesto: mide producción, con tiempos, y no compara contra límites.

Para el script, la forma es `main(argv, deps)` con las dependencias de red y navegador inyectadas (patrón de `scripts/byte-ambiguous.ts`), así `tests/perf-script.test.ts` prueba la salida completa con dependencias falsas.

## `tests/perf-budget.ts`

```ts
export type AssetKind='script'|'stylesheet'|'font'|'image';
export const assetKinds:readonly AssetKind[]=['script','stylesheet','font','image'];
export type LoadBudget={requests:number;bytes:Record<AssetKind,number>};
export type Scenario='landingAnon'|'landingSession'|'appAnon'|'appSession';
const kb=(n:number)=>n*1024;
export const perfBudget={
  load:{
    landingAnon:{requests:10,bytes:{script:kb(259),stylesheet:kb(81),font:kb(217),image:kb(294)}},
    landingSession:{requests:10,bytes:{script:kb(259),stylesheet:kb(81),font:kb(217),image:kb(294)}},
    appAnon:{requests:33,bytes:{script:kb(741),stylesheet:kb(145),font:kb(217),image:kb(61)}},
    appSession:{requests:37,bytes:{script:kb(741),stylesheet:kb(145),font:kb(217),image:kb(18)}},
  } satisfies Record<Scenario,LoadBudget>,
  /** Requests a /api/** de /app con sesión en [0, 30 s) de reloj virtual (carga + polling). */
  appSessionApiFirst30s:15,
} as const;
```

Comentario de cabecera: "Único lugar con límites. Bajalos en la PR que mejora; subirlos requiere motivo en la PR. Ver docs/performance.md". Los valores salen de la tabla de la spec funcional ("Valores iniciales").

## `tests/perf.e2e.ts`

Configuración: `test.use({...devices['Pixel 8'], viewport:{width:360,height:740}})`. Sin `page.route`: todo pega al servidor E2E real.

Helpers locales (no se exportan):

```ts
type LoadMeasure=LoadBudget;
/** Nueva página en `context`; registra listeners ANTES del goto. */
async function measureLoad(context:BrowserContext,path:'/'|'/app'):Promise<LoadMeasure>;
/** Resuelve cuando hay 0 requests en vuelo durante 500 ms reales. Cuenta con request / requestfinished / requestfailed. */
function trackInFlight(page:Page):{quiet():Promise<void>};
/** Contexto nuevo con sesión: signIn(page) en una página, la cierra y devuelve el contexto (pointsToken queda en localStorage). */
async function sessionContext(browser:Browser):Promise<BrowserContext>;
function assertWithin(scenario:Scenario,measure:LoadMeasure):void;
```

`measureLoad`:
1. `const page=await context.newPage()`.
2. `page.on('request', r => pending.push(...))`: por cada request, `requests++`. Si `r.resourceType()` está en `assetKinds`, espera `r.response()` y suma `(await res.body().catch(()=>Buffer.alloc(0))).length` al tipo. Un request fallido o sin respuesta cuenta como request con 0 bytes.
3. `await page.goto(path,{waitUntil:'networkidle'})`, después `await Promise.all(pending)`, y `page.close()`.

`assertWithin`: por cada campo, `expect.soft(medido, \`${scenario} ${métrica}: medido ${m} > presupuesto ${b}\n${JSON.stringify(measure)}\`).toBeLessThanOrEqual(límite)`. Con `expect.soft` se informan todas las métricas excedidas (CA-7).

Tests (un `test` por CA, para que el reporte diga cuál falló):

| test | Pasos |
|---|---|
| `landing sin sesión` | contexto nuevo, `measureLoad(ctx,'/')`, `assertWithin('landingAnon',…)` |
| `landing con sesión` | `sessionContext`, `measureLoad(ctx,'/')`, `assertWithin('landingSession',…)` |
| `app sin sesión` | contexto nuevo, `measureLoad(ctx,'/app')`, `assertWithin('appAnon',…)` |
| `app con sesión` | `sessionContext`, `measureLoad(ctx,'/app')`, `assertWithin('appSession',…)` |
| `app con sesión: /api/** en los primeros 30 s` | ver abajo |

Los contextos se crean con `browser.newContext({...devices['Pixel 8'],viewport:{width:360,height:740},baseURL})` (con `baseURL` desde `testInfo.project.use.baseURL`) o, más simple, se usa el fixture `context` para el caso sin sesión y, para el caso con sesión, `signIn` sobre el fixture `page` y después `measureLoad(context, …)` tras cerrar `page`. Cualquiera de las dos sirve si la medición ocurre en una página nueva.

Ventana de API:
```ts
await signIn(page); await page.close();
const p=await context.newPage(); const flight=trackInFlight(p); const api:string[]=[];
p.on('request',r=>{if(new URL(r.url()).pathname.startsWith('/api/'))api.push(`${r.method()} ${new URL(r.url()).pathname}`);});
await p.clock.install({time:T0}); await p.clock.pauseAt(T0);   // T0 = fecha fija, p. ej. new Date('2026-12-06T12:00:00Z')
await p.goto('/app',{waitUntil:'networkidle'}); await flight.quiet();
for(const step of [10_000,10_000,9_999]){await p.clock.runFor(step);await flight.quiet();}
expect(api.length,`/api/** en [0,30s): ${api.length} > ${perfBudget.appSessionApiFirst30s}\n${api.join('\n')}`).toBeLessThanOrEqual(perfBudget.appSessionApiFirst30s);
```
No usar `waitForLoadState('networkidle')` entre pasos: vuelve enseguida si la página ya llegó a ese estado una vez (design, decisión 5). Valor esperado hoy: 13.

Duración esperada del archivo: menos de 20 s de reloj de pared. Timeout global: 60 s por test (`playwright.config.ts`), alcanza.

## `scripts/perf.ts`

Comentario de cabecera con el uso: `npm run perf -- <url> [--samples N]`. Se corre a mano, nunca en CI.

```ts
export const USAGE='Uso: npm run perf -- <url> [--samples N]   (N entre 1 y 100, por defecto 8)';
export type PerfArgs={url:URL;samples:number};
export function parseArgs(argv:string[]):{ok:true;args:PerfArgs}|{ok:false;error:string};
/** Nearest-rank: values[ceil(p/100*n)-1] sobre la copia ordenada. Lanza si values está vacío. */
export function percentile(values:number[],p:number):number;
/** Texto plano: columnas alineadas con padEnd, separador de una línea con '-'. */
export function formatTable(title:string,headers:string[],rows:string[][]):string;

export type Profile='sin límite'|'4G lenta + CPU ×4';
export const profiles:readonly Profile[]=['sin límite','4G lenta + CPU ×4'];
export type PageMetrics={profile:Profile;ttfbMs?:number;fcpMs?:number;lcpMs?:number;cls?:number;requests:number;transferBytes:number}|{profile:Profile;error:string};
export type ApiLatency={path:string;status:number;samples:number;p50Ms:number;p95Ms:number}|{path:string;error:string};
export const apiPaths=['/live','/api/health','/api/plot/v1/markets','/api/plot/v1/config'] as const;
export type PerfDeps={
  measurePage(url:URL,profile:Profile):Promise<PageMetrics>;
  measureApi(origin:string,path:string,samples:number):Promise<ApiLatency>;
  log(text:string):void; error(text:string):void;
};
/** Devuelve el exit code: 2 por argumentos, 1 si alguna fila es error, 0 si no. */
export async function main(argv=process.argv.slice(2),deps:PerfDeps=defaultDeps()):Promise<number>;
if(import.meta.url===pathToFileURL(process.argv[1]).href)process.exit(await main());
```

`parseArgs`: usa `parseArgs` de `node:util` (`allowPositionals:true`, opción `samples` string). Errores: falta la URL, `new URL` falla, protocolo distinto de `http:`/`https:`, `samples` no es entero o está fuera de [1, 100]. El tope de 100 deja 400 requests por corrida, debajo del rate limit de `/api/**` (1200/min).

`main`: si `parseArgs` falla → `deps.error(motivo)`, `deps.error(USAGE)`, `return 2` sin llamar a `measurePage` ni a `measureApi`. Si no, mide los perfiles en serie, después los endpoints en serie, imprime `formatTable('Página', …)` y `formatTable('API', …)` con `deps.log`, y devuelve 1 si alguna fila tiene `error`. Formato de celdas: ms enteros redondeados, CLS con 3 decimales, KB con 1 decimal (`bytes/1024`), métrica ausente o fila con error → `—` (y `error: <mensaje>` en la columna status/perfil).

`defaultDeps()` (no se testea en CI):
- `measurePage`: `const {chromium,devices}=await import('@playwright/test')` dentro de la función (import dinámico, para que el test unitario no cargue Playwright). Un browser (y contexto nuevo) por perfil, cerrado en `finally`, así cada perfil parte sin caché con `{...devices['Pixel 8'],viewport:{width:360,height:740}}`. `addInitScript` registra `PerformanceObserver` buffered de `largest-contentful-paint` (guarda el último `startTime`) y `layout-shift` (suma `value` si `!hadRecentInput`) en `window.__perf`. Para el perfil 4G: `const cdp=await context.newCDPSession(page)`, `Network.enable`, `Network.emulateNetworkConditions({offline:false,latency:562.5,downloadThroughput:184320,uploadThroughput:84375})`, `Emulation.setCPUThrottlingRate({rate:4})`. `page.goto(url,{waitUntil:'networkidle',timeout:30_000})`, espera 1 s para que se asiente LCP/CLS, y lee TTFB (`navigation.responseStart`), FCP (`paint` con name `first-contentful-paint`), LCP y CLS de `window.__perf`. Requests: `page.on('request')`. Transferido: suma de `(await request.sizes()).responseBodySize + responseHeadersSize` de los requests que terminaron (peso comprimido real). Cualquier excepción → `{profile,error:message}`.
- `measureApi`: N veces en serie `t=performance.now(); res=await fetch(origin+path,{signal:AbortSignal.timeout(30_000),cache:'no-store'}); dt=performance.now()-t; await res.arrayBuffer()`. El status que se informa es el de la última muestra. Si una muestra lanza → `{path,error:message}`.
- `log`/`error`: `console.log`/`console.error`.

El script no lee variables de entorno, no manda tokens ni cookies y solo pega a la URL dada y a 4 endpoints públicos de su origen.

## Datos, migraciones y rollback

No hay base de datos, migraciones ni cambios de runtime. El rollback es revertir la PR. Producción no ejecuta nada de esto.

## Seguridad

- Sin secretos: el E2E usa el Phantom falso y la DB temporal de `scripts/with-postgres.sh`; el script no usa credenciales.
- El script acepta solo `http:`/`https:` y limita las muestras a 100 para no golpear el rate limit de producción.
- No se agregan dependencias.

## Tabla CA → test

| CA | Test | Tipo | Comando |
|---|---|---|---|
| CA-1 | `tests/perf.e2e.ts` › `landing sin sesión` | E2E | `bash scripts/with-postgres.sh npx playwright test tests/perf.e2e.ts` |
| CA-2 | `tests/perf.e2e.ts` › `landing con sesión` | E2E | idem |
| CA-3 | `tests/perf.e2e.ts` › `app sin sesión` | E2E | idem |
| CA-4 | `tests/perf.e2e.ts` › `app con sesión` | E2E | idem |
| CA-5 | `tests/perf.e2e.ts` › `app con sesión: /api/** en los primeros 30 s` | E2E | idem |
| CA-6 | los 5 tests de `perf.e2e.ts` con `--repeat-each=2` (verificación de la tarea; en CI corre una vez) | E2E | `bash scripts/with-postgres.sh npx playwright test tests/perf.e2e.ts --repeat-each=2` |
| CA-7 | verificación manual de la tarea: bajar temporalmente un límite de `perf-budget.ts` por debajo de lo medido, ver el mensaje con medido, límite y JSON, y revertir | E2E (manual) | idem |
| CA-8 | `npm run typecheck` (el `satisfies` obliga a la forma); revisión: `grep -nE '[0-9]{3,}' tests/perf.e2e.ts` no muestra límites | typecheck | `npm run typecheck` |
| CA-9 | `tests/perf-script.test.ts` › `parseArgs` rechaza sin URL, `ftp://x`, `no-es-url`, `--samples 0`, `--samples 101`, `--samples 2.5`; `main` con esos argv devuelve 2, escribe USAGE en `error` y no llama a los deps de medición | unit | `bash scripts/with-postgres.sh npx tsx --test tests/perf-script.test.ts` |
| CA-10 | `tests/perf-script.test.ts` › `main` con deps falsos imprime la tabla "Página" con las 2 filas y las columnas pedidas; una métrica `undefined` sale como `—` | unit | idem |
| CA-11 | `tests/perf-script.test.ts` › `percentile` (nearest-rank: `[1..8]` → p50=4, p95=8; un valor; entrada desordenada; vacío lanza); `main` imprime la tabla "API" con los 4 endpoints sobre el origen de la URL y `samples` por defecto 8 | unit | idem |
| CA-12 | `tests/perf-script.test.ts` › `measureApi` falso que devuelve status 503 → fila con 503 y exit 0; `measurePage` o `measureApi` falso con `error` → fila con `error` y `—`, las demás filas presentes, exit 1 | unit | idem |
| CA-13 | revisión: `git diff --stat origin/main -- .github/` vacío; `scripts/perf.ts` no aparece en `ci.yml` ni en ningún `*.test.ts` fuera de su import con deps falsos | revisión | `git diff --stat origin/main -- .github/` |
| CA-14 | revisión de `docs/performance.md` contra la lista de CA-14 | revisión | |

Verificación general: `npm run typecheck && npm run lint && npm run build`, después `bash scripts/with-postgres.sh npm test` y `bash scripts/with-postgres.sh npx playwright test tests/perf.e2e.ts`. No correr `test:live`.
