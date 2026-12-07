---
task: issue-133-app-sin-sdk-crossmint
type: spec-tecnica
fuente: 04-spec-funcional.md, 03-design-discussion-arranque-sin-sdk-crossmint.md
---

# Spec técnica: `/app` arranca sin el SDK de Crossmint

## Archivos

| Archivo | Acción | Dueño de |
|---|---|---|
| `src/ui/lib/startup-types.ts` | nuevo, solo tipos | el contrato de `globalThis.plotStartup` |
| `src/ui/mobile-entry.tsx` | reescribir | lanzar los requests de arranque; sin imports de valor |
| `src/ui/mobile-main.tsx` | nuevo | `createRoot(...).render(<PhonePage/>)` (lo que hoy hace la entrada) |
| `src/ui/lib/startup-prefetch.ts` | nuevo | servir una sola vez las respuestas tempranas (`startupFetch`) |
| `src/ui/lib/markets-prefetch.ts` | editar | `prefetchingFetch` pasa a delegar en `startupFetch`; misma API |
| `src/ui/use-market-provider.ts` | editar | `providerConfig(location.origin, startupFetch)` |
| `src/ui/account-client.ts` | editar | parámetro opcional `request: typeof fetch = fetch` |
| `src/ui/managed-wallet-provider.tsx` | reescribir el host | `Phase`, `nextPhase`, `exposedState`, `importRuntime`, `preloadRuntime` |
| `src/ui/crossmint-runtime.tsx` | editar | hoja sin `children` que publica con `onState` |
| `src/ui/managed-login-button.tsx` | editar | estado pendiente con `loading` y precarga ociosa |
| `src/ui/mobile-app.tsx` | editar | paneles con `React.lazy`, `useSnapshot` con `startupFetch`, `Profile` con `usePhantomInstalled` |
| `src/ui/components/auth-gate.tsx` | editar | `usePhantomInstalled` en lugar del `setInterval` |
| `src/ui/lib/phantom-sign-in.ts` | editar | hook `usePhantomInstalled()` |
| `scripts/perf.ts`, `tests/perf-script.test.ts` | editar | columna "1er /api (ms)" |
| `tests/perf-budget.ts` | editar | `appAnon`, `appSession` (y `appSessionApiFirst30s` si baja) |
| `tests/startup-prefetch.test.ts` | nuevo | unitarios de `createStartupFetch` |
| `tests/managed-wallet-host.test.ts` | nuevo | unitarios de `nextPhase`, `exposedState`, `importRuntime`, `canPreload` |
| `tests/app-startup.e2e.ts` | nuevo | E2E de arranque |
| `tests/fixtures/crossmint-stub.ts` | nuevo | runtime falso servido por `page.route` |
| `docs/performance.md` | editar | sección "Mediciones" con antes y después del #133 |

No se tocan: `scripts/build.ts`, `public/index.html`, fuentes, imágenes, `deploy/Caddyfile`, `crossmint-wallet.ts`, `managed-wallet.ts`, `managed-wallet-context.ts`, el interior de `plot-market-panel.tsx`, `plot-funding-panel.tsx`, `plot-streamer-manager.tsx` ni `streamer-app.tsx`, el servidor, `playwright.config.ts` ni `.github/workflows/`.

## Forma de los datos

Hay dos límites, con dos formas evaluadas en cada uno (design discussion, "Proposed End State Architecture").

**Host de la wallet contra el runtime y los consumidores.** Se elige la **A**: el host (`ManagedWalletProvider`) es el único dueño de `ManagedWalletState` y el runtime es una hoja hermana de `children` que publica con `onState`. La **B** era un store externo con `useSyncExternalStore` y otra raíz de React. Se descarta porque deja dos dueños (convive con `ManagedWalletTestProvider`), mete estado global entre tests y obliga a quien llama a saber cuándo llamar `ensureRuntime()`. Con A, los consumidores siguen usando `useManagedWallet()` sin cambios, y el prototipo P1 mostró que el hermano no remonta `children`.

**Entrada contra la app.** Se elige la **A**: la entrada no importa nada, deja las promesas en `globalThis.plotStartup` y la app las consume con `startupFetch`. La **B** era un módulo compartido, que esbuild saca a un chunk con import estático: suma un RTT (~560 ms) antes de los requests (P3). Con A, `startup-prefetch.ts` es el único que lee `plotStartup`, y quien llama solo cambia `fetch` por `startupFetch`.

## Contratos

### `src/ui/lib/startup-types.ts` (solo tipos)

```ts
export type StartupRead={path:string;token:string|null;response:Promise<Response>}; // path incluye query
export type PlotStartup={reads:StartupRead[];crossmintSession:boolean};
declare global{var plotStartup:PlotStartup|undefined;}
export {};
```

### `src/ui/mobile-entry.tsx`

Sin imports de valor (solo `import type`). En orden:
1. `token` = `localStorage.pointsToken` (en `try`; si falla, `null`). `feed` = `!['#profile','#balance'].includes(location.hash)`.
2. `crossmintSession` = `document.cookie.split(';').some(c=>c.trim().startsWith('crossmint-refresh-token'))`.
3. `reads`: `GET /api/managed-wallet/config` y `GET /api/plot/v1/config` (`accept: application/json`). Con token: `GET /api/account/me` con `Authorization: Bearer <token>`. Con token y feed: `GET /api/plot/v1/markets`. Cada uno es `{path,token,response:fetch(...)}`. `token` es el del header (`null` si no lleva).
4. `globalThis.plotStartup={reads,crossmintSession}`.
5. Sin token: `new Image().src='/brand/mascot-watching.webp'`. Con `crossmintSession`: `void import('./crossmint-runtime.js').catch(()=>{})`. Con token y feed: `void import('./plot-market-panel.js').catch(()=>{})`.
6. `void import('./mobile-main.js')`.

Verificación del build: después de `npm run build`, `public/mobile-app.js` no contiene `import` estático (`grep -c '^import\|import{' public/mobile-app.js` da 0 en las líneas de cabecera) y pesa ~1 KB.

### `src/ui/lib/startup-prefetch.ts`

```ts
/** Pura: sirve cada read una sola vez si coinciden GET, origin, path+query y el token Bearer; si no, va a la red. */
export function createStartupFetch(startup:PlotStartup|undefined,origin:string,network:typeof fetch):typeof fetch;
export const startupFetch:typeof fetch; // createStartupFetch(globalThis.plotStartup, location.origin, (...a)=>fetch(...a)), perezoso
export function hasCrossmintSession():boolean; // globalThis.plotStartup?.crossmintSession ?? false
export async function managedConfig():Promise<{clientApiKey:string}|null>; // startupFetch('/api/managed-wallet/config'); valida ok + 'ck_'; cualquier error -> null
```

Regla de coincidencia: el método es GET (o no se indica), la URL resuelta contra `origin` tiene ese mismo origin, `pathname+search === read.path`, y `new Headers(init?.headers).get('authorization')` es igual a `Bearer ${read.token}` (o falta, si `read.token===null`). Al servir, el read se quita de la lista. Si la promesa temprana rechaza, se hace `network(input,init)`. Sin `plotStartup`, por ejemplo en `streamer-app` o en tests, todo va a la red.

`markets-prefetch.ts` conserva sus exports. `prefetchPlotMarkets()` queda como no-op documentado (la entrada ya lanza el read) y `prefetchingFetch = startupFetch`. Hay que confirmar que no tenga otros importadores: `grep -rn prefetchPlotMarkets src`.

### `src/ui/managed-wallet-provider.tsx`

```ts
type Config={clientApiKey:string};
export type Runtime=typeof import('./crossmint-runtime.js')['default'];
type Reason='restore'|'login';
export type Phase=
  | {kind:'config'} | {kind:'off'} | {kind:'idle';config:Config}
  | {kind:'loading';config:Config;reason:Reason}
  | {kind:'mounted';config:Config;Runtime:Runtime;reason:Reason}
  | {kind:'failed';config:Config;error:string};
export type PhaseEvent=
  | {type:'config';config:Config|null;restore:boolean}   // restore = hasCrossmintSession()
  | {type:'request-login'}                               // idle|failed -> loading(login); otro: sin cambio
  | {type:'loaded';Runtime:Runtime}                      // loading -> mounted (mismo reason)
  | {type:'fail';error:string};                          // loading|mounted -> failed
export function nextPhase(phase:Phase,event:PhaseEvent):Phase;
export function exposedState(phase:Phase,runtime:ManagedWalletState|null,requestLogin:()=>void):ManagedWalletState;
/** Carrera entre el import y un tope (8000 ms por defecto). Rechaza con Error al vencer. */
export function importRuntime(load?:()=>Promise<Runtime>,ms?:number):Promise<Runtime>;
export function canPreload(connection?:{saveData?:boolean}):boolean;
/** Descarga el chunk sin montarlo (idle callback; si no existe, setTimeout 2 s). Sin efecto si !canPreload. */
export function preloadRuntime():void;
export const RUNTIME_LOAD_ERROR='Google and email sign-in did not load. Try again.';
```

`nextPhase('config', {config:null})` da `off`. Con config y `restore`, da `loading` con reason `restore`. Si no, `idle`.

`exposedState` sigue la tabla de la decisión de "Forma A" del design: `config` da `{...disabled,status:'loading'}` con `enabled:false`; `off` da `disabledManagedWallet`; `idle` da `enabled:true,status:'logged-out',login:requestLogin`; `loading` da `enabled:true,status:'loading'`; `mounted` da `runtime ?? {enabled:true,status:'loading',…}`; `failed` da `enabled:true,status:'error',error,login:requestLogin`. `logout` es un `async()=>{}` en todas las fases salvo `mounted` con runtime.

Componente:
- `useReducer(nextPhase,{kind:'config'})`. Al montar: `managedConfig().then(config=>dispatch({type:'config',config,restore:hasCrossmintSession()}))`.
- Efecto sobre `phase.kind==='loading'`: `importRuntime()`, que despacha `loaded` o `fail(RUNTIME_LOAD_ERROR)`, con guardia de vigencia.
- `pendingLogin=useRef(false)`. `requestLogin` pone `true` y despacha `request-login`. En un efecto sobre `runtime`: si `pendingLogin.current && runtime?.status==='logged-out'`, lo pasa a `false` y llama `runtime.login()` (una vez).
- Render: `<ManagedWalletContext.Provider value={…}>{children}{mounted && <RuntimeBoundary onError={e=>dispatch({type:'fail',error:RUNTIME_LOAD_ERROR})}><phase.Runtime clientApiKey prefetchOAuthUrls={phase.reason==='login'} onState={setRuntime}/></RuntimeBoundary>}</…>`. `RuntimeBoundary` es una clase local con `componentDidCatch`, que renderiza `null`.
- Se elimina el `void loadRuntime()` a nivel de módulo y el `LoadingState` de arranque. `ManagedWalletTestProvider` y `useManagedWallet` no cambian.

### `src/ui/crossmint-runtime.tsx`

`export default function CrossmintRuntime({clientApiKey,prefetchOAuthUrls,onState})`. Mismo árbol de providers, con `prefetchOAuthUrls` pasado a `CrossmintAuthProvider` y `loginMethods` como constante de módulo, para que la identidad del array sea estable. `Bridge` hace `useEffect(()=>onState(value),[value,onState])` y devuelve `null`. `checkout` pasa a ser `order=><CrossmintProvider apiKey={clientApiKey}><CrossmintEmbeddedCheckout …/></CrossmintProvider>` (decisión 2).

### `src/ui/managed-login-button.tsx`

- `pending = working || wanted && ['loading','logging-in','creating-wallet'].includes(managed.status)`. `disabled = busy || pending || managed.status==='loading'`.
- `onClick`: `setWanted(true)` y después, si `status` es `logged-out` o `error`, `managed.login()`.
- `managed.error && wanted`, o `managed.status==='error'` con `managed.error`, muestra `<p role="alert">`. Al quedar en `error`, `pending` da falso y el botón vuelve a su texto normal para reintentar.
- `useEffect(()=>{if(managed.enabled&&managed.status==='logged-out'&&!busy)preloadRuntime();},[managed.enabled,managed.status,busy])`. El botón solo se renderiza dentro de `AuthGate`, así que "login visible".

### Phantom: `usePhantomInstalled()` en `src/ui/lib/phantom-sign-in.ts`

`useState(()=>!!phantomWallet()?.isPhantom)`. Un efecto define `sync`, se suscribe a `getWallets().on('register'|'unregister',sync)` (de `@wallet-standard/app`) y a `window.addEventListener('load',sync)`, llama `sync()` y limpia todo al desmontar. Lo usan `AuthGate` (reemplaza `installed` y su `setInterval`; `setInstalled(false)` en `connect` pasa a no hacer falta, porque el handler ya mira `phantomWallet()`) y `Profile` en `mobile-app.tsx:49-52`.

### `src/ui/mobile-app.tsx`

- `PlotMarketPanel`, `PlotFundingPanel`, `PlotStreamerManager` y `StreamerChannelConfig` pasan a `lazy(()=>import('./x.js').then(m=>({default:m.X})))` dentro de `<Suspense fallback>`. El fallback del feed es `MarketSkeletons`, si se exporta desde donde hoy está (confirmarlo con grep; si no, `LoadingState`). El resto usa `LoadingState`.
- `createAccountClient(..., storage, startupFetch)` en el cliente que usa `useSnapshot`.
- No cambia nada más.

### `scripts/perf.ts`

`PageMetrics` gana `firstApiMs?:number`, que `readMetrics` lee de `performance.getEntriesByType('resource')`: el `startTime` mínimo de las entradas cuyo `name` es same-origin con `pathname` que empieza con `/api/`. La columna `1er /api (ms)` va después de `LCP (ms)`, y si falta muestra `—`.

## E2E sin key real de Crossmint

Los E2E nuevos no leen `.env`. Interceptan `/api/managed-wallet/config` con `{provider:'crossmint',clientApiKey:'ck_staging_fake',environment:'staging',chain:'solana',network:'devnet'}`. Con eso:
- **Sin tocar el botón** (CA2, CA4, CA5, CA7), el SDK nunca se monta, así que la key falsa no importa. Para CA5 se usa el **chunk real**: la precarga lo importa sin montarlo, y así se prueba que importar no hace red.
- **Al montar** (CA3, CA6), el SDK real validaría la firma de la key y fallaría. Por eso `page.route('**/chunks/crossmint-runtime-*.js')` sirve el **stub** de `tests/fixtures/crossmint-stub.ts`: un módulo ES sin imports que exporta `default`, un componente función que en el primer render hace `queueMicrotask(()=>props.onState({enabled:true,status:window.__stubStatus??'logged-out',login(){window.__stubLogins=(window.__stubLogins??0)+1},logout:async()=>{}}))`, guarda `props.prefetchOAuthUrls` en `window.__stubPrefetch` y devuelve `null`. El stub prueba el contrato del host (Forma A). No prueba el SDK.
- El camino real con el SDK (modal de Crossmint) queda en `tests/managed-app.e2e.ts`, que se saltea sin key, como hoy. Ningún CA depende solo de ese test.

Si el build no llama así al chunk, la tarea ajusta el glob tras mirar `ls public/chunks | grep crossmint`. Si el chunk real es una fachada que importa otros chunks, igual se reemplaza entero.

## `tests/app-startup.e2e.ts`

`test.use({...devices['Pixel 8']})`. Cada test recorre `for (const width of [360,320])` con `setViewportSize({width,height:740})`, comprueba que no hay scroll horizontal y guarda `test-results/issue/startup-<caso>-<width>.png`. No usa tiempos de reloj de pared.

| test | Pasos y aserciones |
|---|---|
| `sin sesión: el login se pinta con el SDK retenido` | config falsa; ruta del chunk retenida (nunca responde); `goto('/app')`; los dos botones visibles, el gestionado ≥ 44 px (CA2, CA8) |
| `sin sesión: ningún request a Crossmint ni con la precarga` | config falsa; chunk real; `page.on('request')` registra hosts `*.crossmint.com`; login visible; `waitForRequest` del chunk (precarga); 2 s más; 0 requests a Crossmint (CA5, CA2). Variante con `addInitScript` de `navigator.connection.saveData=true`: el chunk no se pide en 3 s (CA2) |
| `sin sesión: los requests de arranque salen antes del código de la app` | `page.route('**/chunks/**')` retiene todo; `goto` con `waitUntil:'commit'`; `waitForRequest` de `/api/managed-wallet/config` y `/api/plot/v1/config` sin liberar los chunks (CA4) |
| `con sesión: arranque al feed y requests en paralelo` | `signIn(page)`; nuevo `goto('/app')` con chunks retenidos: salen los 4 requests de arranque (CA4). Se liberan: `[data-signed-in=true]` visible (CA8) |
| `primer toque con el SDK demorado continúa solo` | config falsa; ruta del chunk retenida en una promesa controlada; toque: el botón dice "Loading…", está `disabled` y mide ≥ 44 px; se libera con el stub: `__stubLogins===1`, `__stubPrefetch===true` (CA6) |
| `el SDK que falla no tumba la app` | `page.clock.install()`; chunk retenido; toque; `clock.runFor(8000)`: `role=alert` con `RUNTIME_LOAD_ERROR`, "Continue with Phantom" habilitado, el botón gestionado vuelve a su texto; se libera con el stub y se toca de nuevo: `__stubLogins===1`. Variante con `route.abort()`: `alert` visible y Phantom usable (CA6) |
| `sesión gestionada: el SDK llega sin remontar la app` | `signIn(page)`; `context.addCookies([{name:'crossmint-refresh-token-x',value:'1',url}])`; `page.clock.install()` y `pauseAt` antes del `goto`; chunk retenido; `[data-signed-in=true]` visible; marcar `document.querySelector('.phone-app').dataset.probe='1'`; liberar con el stub y `__stubStatus='ready'`; esperar `__stubPrefetch===false`; la marca sigue; `/api/account/me` y `/api/plot/v1/config` contados una vez cada uno; se sigue en el feed (CA3, CA2) |
| `Phantom no usa timer en login ni perfil` | `addInitScript` que envuelve `window.setInterval` y registra los delays, más un `MutationObserver` sobre `#phone-root`; login visible; `page.clock.install()` antes del `goto` y `runFor(5000)`: ningún delay 500 y 0 mutaciones tras pintar. Lo mismo en `/app#profile` con `signIn`. Variante: `phantomProvider` inyectado después de cargar, más `dispatchEvent(new Event('load'))` o el registro de wallet-standard, y el perfil o login refleja que Phantom está (CA7) |

El conteo de requests usa `page.on('request')` filtrado por pathname. El reloj pausado evita el poll de 10 s de `useSnapshot`.

## Presupuesto (`tests/perf-budget.ts`)

Se recalculan `appAnon` y `appSession` (`requests` y `bytes.script`) con la regla de `docs/performance.md`. Se corre con el límite en 1 y se lee el JSON. Lo esperado (decisión 16) es script de ~300 KB en `appAnon`. `stylesheet`, `font` e `image` se ajustan solo si bajan (la pista de la mascota no agrega bytes, porque la imagen ya se pedía). `appSessionApiFirst30s` baja si lo medido baja y si no queda en 15. En el perf E2E la config gestionada no es válida, así que no hay precarga ni chunk del SDK.

## Datos, migraciones, rollback y seguridad

- Sin migraciones ni cambios de servidor o de API. El rollback es revertir la PR, y el código anterior funciona con el mismo servidor.
- Las cookies de Crossmint solo se leen por nombre, en el navegador, y no se envían a ningún lado. El token Bearer de `/api/account/me` es el mismo que hoy manda `account-client`. `startupFetch` solo sirve una respuesta con el mismo token, así que una respuesta temprana nunca se le entrega a otra sesión.
- La CSP ya permite Crossmint. No se agregan dependencias: `@wallet-standard/app` ya está.
- El stub del E2E solo existe en `tests/`.

## Tabla CA → test → tarea

| CA | Test | Tipo | Tarea |
|---|---|---|---|
| CA1 | `tests/perf-script.test.ts` › `la tabla Página incluye "1er /api (ms)" y — si falta`; medición antes/después con `npm run perf` registrada en `docs/performance.md` | unit + manual | T7, T9 |
| CA2 | `tests/app-startup.e2e.ts` › `sin sesión: el login se pinta con el SDK retenido`, `… ni con la precarga` (incluida la variante Save-Data), `sesión gestionada: …`; `tests/managed-wallet-host.test.ts` › `nextPhase: config con restore → loading/restore, sin restore → idle, null → off` y `canPreload` | E2E + unit | T2, T3, T6 |
| CA3 | `tests/app-startup.e2e.ts` › `sesión gestionada: el SDK llega sin remontar la app`; `tests/managed-wallet-host.test.ts` › `exposedState en mounted publica el estado del runtime` | E2E + unit | T2, T6 |
| CA4 | `tests/app-startup.e2e.ts` › `sin sesión: los requests de arranque salen antes del código de la app`, `con sesión: arranque al feed y requests en paralelo`; `tests/startup-prefetch.test.ts` › coincidencia y un solo uso | E2E + unit | T1, T6 |
| CA5 | `tests/app-startup.e2e.ts` › `sin sesión: ningún request a Crossmint ni con la precarga` | E2E | T2, T3, T6 |
| CA6 | `tests/app-startup.e2e.ts` › `primer toque con el SDK demorado continúa solo`, `el SDK que falla no tumba la app`; `tests/managed-wallet-host.test.ts` › `request-login desde idle y failed`, `importRuntime rechaza al vencer el tope`, `exposedState en failed expone error y requestLogin` | E2E + unit | T2, T3, T6 |
| CA7 | `tests/app-startup.e2e.ts` › `Phantom no usa timer en login ni perfil` | E2E | T5, T6 |
| CA8 | `tests/perf.e2e.ts` (5 tests, presupuesto nuevo); `tests/app-startup.e2e.ts` completo a 360 y 320 px con y sin sesión | E2E | T6, T8 |
| CA9 | suite completa: `tests/managed-app.e2e.ts`, `tests/auth.e2e.ts`, `tests/phantom-handoff.e2e.ts`, `tests/phantom-funding.e2e.ts`, `tests/phantom-mobile-deeplink.e2e.ts`, `tests/loading.e2e.ts`, `tests/config-cache.e2e.ts` y el resto | E2E | T4, T5, T8 |

Unitarios de `tests/startup-prefetch.test.ts`: sirve el read que coincide una sola vez, y la segunda llamada va a `network`. Otro token, o falta de token cuando el read lo tiene, va a la red. También van a la red una query distinta, un POST y otro origin. Si la promesa temprana rechaza, se usa la red. Sin `plotStartup`, todo va a la red. `managedConfig` acepta `ck_…` y devuelve `null` con 503, sin prefijo o con JSON inválido.

Verificación general:

```bash
npm run typecheck && npm run lint && npm run build
bash scripts/with-postgres.sh npm test
bash scripts/with-postgres.sh npx playwright test
```

No correr `test:live`.
