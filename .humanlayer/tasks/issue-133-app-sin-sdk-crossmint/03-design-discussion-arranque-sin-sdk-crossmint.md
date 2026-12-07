---
task: issue-133-app-sin-sdk-crossmint
type: design-discussion
repo: plotcash/twitch-predict
branch: agent/issue-133-app-no-pinta-hasta-descargar-el-sdk-de-c-q2vl
sha: 6f255e6
---

# Design discussion: `/app` arranca sin el SDK de Crossmint

## Summary of change request

`/app` no pinta nada útil hasta tener la config de la wallet gestionada y el SDK de Crossmint (169 KB br más 8 chunks). Recién después pide la config del provider, la sesión y los mercados. El ticket pide cuatro cosas. Primero, que la primera pantalla (login o feed) salga sin el SDK y que los datos se pidan en paralelo desde el principio. Segundo, que el SDK se cargue solo cuando hace falta (hay una sesión gestionada para restaurar o el usuario elige Google o email) y que también se pueda precargar sin bloquear. Tercero, que no haya requests a Crossmint sin sesión antes de que el usuario elija ese método. Cuarto, que la detección de Phantom no use polling. Metas: LCP ≤ 2,5 s y primer request de datos < 1,5 s en 4G lenta + CPU ×4 a 360 px.

## Current State (UX)

- Todo visitante ve el fondo vacío y después un spinner "Loading…" hasta que bajan la config de wallet gestionada y el SDK de Crossmint, con un tope de 8 s. Recién entonces aparece el login o el feed, y en ese momento se piden la config del provider y la sesión. Medido en plot.cash: FCP 2,2 s, LCP 5,3 s y primer request de datos a los 4,8 s.
- Un visitante sin sesión dispara una llamada a Crossmint (URL de Google) antes de tocar nada.
- Con sesión gestionada, el SDK restaura la sesión solo. Mientras tanto, apostar muestra "Connecting your Plot wallet…".
- "Continue with Google or email" abre el modal de Crossmint al primer toque, porque el SDK ya está cargado.
- Dos pantallas consultan cada 500 ms si Phantom está instalado.

## Desired End State

- **Sin sesión:** el login (mascota, "Continue with Phantom", "Continue with Google or email") se pinta sin haber bajado el SDK y sin ningún request a Crossmint. Con la pantalla ya pintada y el navegador ocioso, se descarga el chunk del SDK en segundo plano, sin montarlo y sin requests a Crossmint. Si el usuario tiene Save-Data activo, no se precarga.
- **Al tocar Google o email:** el botón pasa enseguida a estado de carga ("Loading…" con spinner, deshabilitado). Si el SDK no estaba, se carga y se monta, y el modal de Crossmint se abre solo, sin un segundo toque. Si el SDK falla o tarda más de 8 s, aparece un error con reintento y la app sigue entera.
- **Con sesión gestionada** (hay cookie de refresh de Crossmint): el SDK empieza a bajar desde el primer momento, en paralelo con los datos. El feed se pinta sin esperarlo, igual que hoy mientras dice "Connecting your Plot wallet…". Al montarse el SDK, la app no se remonta ni repite requests.
- **Siempre:** la config de wallet gestionada, la config del provider, la sesión (`/api/account/me`, si hay token) y los mercados (si hay token y la página es el feed) salen juntos antes de que cargue el código de la app.
- Phantom se detecta por eventos, sin timer.

## What we're not doing

- No tocamos `scripts/build.ts`, `public/index.html`, fuentes, imágenes (peso, formato, caché) ni `deploy/Caddyfile`. Eso es del #134 (estáticos). La entrada del build sigue siendo `src/ui/mobile-entry.tsx`.
- No cambiamos el flujo de firma de Crossmint (`crossmint-wallet.ts`, `managed-wallet.ts`, `SolanaWallet`), ni el canje `POST /api/auth/crossmint/session`, ni el contrato `ManagedWalletState`.
- No tocamos `plot-market-panel.tsx`, `plot-funding-panel.tsx` ni `plot-streamer-manager.tsx` por dentro (#129 y #135 trabajan ahí). Solo cambia cómo los importa `mobile-app.tsx`.
- No tocamos el `setInterval` de `streamer-app.tsx`: es otra página.
- No agregamos presupuestos de tiempo (FCP/LCP) al E2E. `docs/performance.md` descarta métricas de reloj de pared en CI. Los tiempos se informan con `npm run perf`.

## Proposed End State Architecture

### Forma de los datos (antes de las specs)

El cambio cruza tres límites: la entrada contra la app, el host de la wallet gestionada contra el runtime de Crossmint, y el host contra sus consumidores. Esbocé dos formas.

**Forma A (elegida): un host único dueño del estado, con el runtime como hoja hermana.**

```ts
// src/ui/managed-wallet-provider.tsx: único dueño de ManagedWalletState
type Config={clientApiKey:string};
type Runtime=typeof import('./crossmint-runtime.js')['default'];
type Reason='restore'|'login';
type Phase=
  | {kind:'config'}                                   // esperando /api/managed-wallet/config
  | {kind:'off'}                                      // config inválida o 503: disabled
  | {kind:'idle';config:Config}                       // SDK sin cargar; login() lo carga
  | {kind:'loading';config:Config;reason:Reason}      // import() en curso (tope 8 s)
  | {kind:'mounted';config:Config;Runtime:Runtime;reason:Reason}
  | {kind:'failed';config:Config;error:string};       // import, timeout o render del SDK falló
/** Pura y testeable: lo que ven los consumidores por useManagedWallet(). */
export function exposedState(phase:Phase,runtime:ManagedWalletState|null,requestLogin:()=>void):ManagedWalletState;

// src/ui/crossmint-runtime.tsx: hoja sin children; publica su estado hacia arriba
export default function CrossmintRuntime(props:{
  clientApiKey:string;
  prefetchOAuthUrls:boolean;               // true solo si se montó por un toque del usuario
  onState(state:ManagedWalletState):void;  // Bridge lo llama en cada cambio
}):JSX.Element;

// Árbol: children siempre en la misma posición; el runtime se agrega como hermano
<ManagedWalletContext.Provider value={exposedState(phase,runtime,requestLogin)}>
  {children}
  {phase.kind==='mounted'&&<RuntimeBoundary onError={…}><phase.Runtime … onState={setRuntime}/></RuntimeBoundary>}
</ManagedWalletContext.Provider>
```

Cómo se ve `exposedState`:

| Phase | Lo que ve el consumidor |
|---|---|
| `config` | `{enabled:false,status:'loading'}` (el botón se oculta, como hoy) |
| `off` | `disabledManagedWallet` |
| `idle` | `{enabled:true,status:'logged-out',client:null,login:requestLogin,logout:async()=>{}}` |
| `loading` | `{enabled:true,status:'loading',client:null,…}` |
| `mounted` | lo que publica `Bridge` (hasta su primer `onState`, `status:'loading'`) |
| `failed` | `{enabled:true,status:'error',error,login:requestLogin}` (reintenta el import) |

`requestLogin()` marca la intención y pasa de `idle` o `failed` a `loading` con motivo `login`. Cuando el runtime publica `logged-out` y la intención sigue pendiente, el host llama `runtime.login()` una sola vez. El modal no es un popup, así que no le afecta el bloqueador. Los consumidores (`ManagedLoginButton`, paneles de mercado y fondos, `Profile`) y `ManagedWalletTestProvider` no cambian de contrato.

**Forma B (descartada): un store externo con `useSyncExternalStore` y el runtime en otra raíz de React.** Un módulo `managed-wallet-store.ts` con `subscribe/getSnapshot/requestLogin/ensureRuntime()`, el runtime montado con `createRoot` en un `div` oculto y `useManagedWallet()` leyendo el store.

- A favor: no hay posición en el árbol que cuidar y cualquiera puede llamar `ensureRuntime()`.
- En contra: el estado tendría dos dueños, porque los tests y showcases inyectan por contexto (`ManagedWalletTestProvider`) y el store tendría que convivir con eso. Habría dos raíces de React, y estado global de módulo que se arrastra entre tests. Además, quien llama tendría que saber cuándo llamar `ensureRuntime()`.

**Motivo:** la Forma A deja un solo dueño (el provider), mantiene igual la API para quien llama (`useManagedWallet()`) y el prototipo P1 muestra que el hermano no remonta a `children`.

**Arranque: dos formas para pasar las respuestas tempranas a la app.**

- **A (elegida): la entrada no importa nada y deja las promesas en un global tipado.** `mobile-entry.tsx` no tiene imports de valor. Lanza los fetch, deja las promesas en `globalThis.plotStartup` y hace `import('./mobile-main.js')`. Del lado de la app, `src/ui/lib/startup-prefetch.ts` (con `import type` del tipo compartido) expone `startupFetch: typeof fetch`, que sirve una sola vez el primer GET idéntico (mismo path y query, mismo `Authorization`) y si no va a la red. También expone `managedConfig()` y `hasCrossmintSession()`. `markets-prefetch.ts` conserva `prefetchPlotMarkets` y `prefetchingFetch`, ahora implementados sobre `startupFetch`, así que `plot-market-panel.tsx` no cambia.
- **B (descartada): un módulo compartido entre la entrada y la app.** esbuild lo saca a un chunk aparte que la entrada importa de forma estática (prototipo P3). Eso suma un RTT (~560 ms en 4G lenta) antes de lanzar los requests y anula la ganancia.

### Diagrama (texto; el harness no expone Excalidraw ni preview visual)

```
HTML ─► mobile-app.js (entrada, ~1 KB, sin imports)
          ├─ fetch /api/managed-wallet/config ─────────────┐
          ├─ fetch /api/plot/v1/config                     │ promesas en globalThis.plotStartup
          ├─ [token] fetch /api/account/me (Bearer)        │
          ├─ [token y feed] fetch /api/plot/v1/markets     │
          ├─ [sin token] new Image() mascota del login     │
          ├─ [cookie crossmint-refresh-token*] import('./crossmint-runtime.js')
          ├─ [token y feed] import('./plot-market-panel.js')
          └─ import('./mobile-main.js') ─► React + PhonePage (grafo estático chico: sin paneles ni web3)
                 └─ <ManagedWalletProvider>  (host, Forma A)
                       ├─ {children} = PhoneApp: useSnapshot/useMarketProvider consumen startupFetch
                       └─ [mounted] <RuntimeBoundary><CrossmintRuntime onState/></RuntimeBoundary>  (hermano)
AuthGate visible + ocioso + sin Save-Data ─► import('./crossmint-runtime.js') (solo descarga, no monta)
Toque "Google or email" ─► requestLogin ─► loading ─► mounted(login) ─► logged-out ─► runtime.login() ─► modal
```

### Archivos que tocaría (para las specs)

`src/ui/mobile-entry.tsx` (pasa a ser la entrada mínima), `src/ui/mobile-main.tsx` (nuevo, con lo que hoy hace la entrada), `src/ui/lib/startup-prefetch.ts` (nuevo), `src/ui/lib/markets-prefetch.ts` (se apoya en `startupFetch`), `src/ui/managed-wallet-provider.tsx`, `src/ui/crossmint-runtime.tsx`, `src/ui/managed-login-button.tsx`, `src/ui/mobile-app.tsx` (paneles con `lazy`, `fetch` del cliente de cuenta, hook de Phantom), `src/ui/account-client.ts` (parámetro `fetch` opcional, por defecto el global), `src/ui/use-market-provider.ts` (usa `startupFetch`), `src/ui/components/auth-gate.tsx`, `src/ui/lib/phantom-sign-in.ts` (hook `usePhantomInstalled`), `scripts/perf.ts` (columna "1er /api"), `tests/perf-budget.ts`, un E2E nuevo de arranque y sus unitarios.

## Decisiones tomadas

Prototipos descartables en el scratchpad de la sesión, fuera del repo. P1: React + SDK real, con la validación de firma de la API key parcheada solo en el prototipo y Crossmint interceptado por Playwright. P2 y P3: builds con esbuild y la misma config de `scripts/build.ts`, medidos con Playwright, Pixel 8 a 360 px, 4G lenta + CPU ×4 por CDP (los mismos parámetros que `scripts/perf.ts`), servidor local HTTPS h2 con brotli y mediana de 3.

1. **El SDK se monta como hermano de la app, no como envoltorio** (Forma A). Evidencia P1: montar `CrossmintProvider › AuthProvider › WalletProvider › Bridge` tarde, como hermano, dejó `children` con 1 montaje y 1 request de arranque en todos los escenarios, y el estado (`initializing → logged-out → in-progress`) llegó por `onState`. Así se resuelve el problema del comentario `managed-wallet-provider.tsx:19-23` sin precargar el SDK antes de montar.
2. **`checkout` va envuelto en su propio `<CrossmintProvider apiKey>`**, porque se renderiza dentro de `children`, fuera del árbol del runtime. Evidencia: `CrossmintEmbeddedCheckout` usa solo `useCrossmint()`, y además un contexto opcional (`client-sdk-react-ui/dist/chunk-ZMIIPGK6.js`, `chunk-O72RKG2H.js`). La URL del iframe lleva solo `apiKey`, sin JWT (`client-sdk-base/dist/chunk-SI77BXH2.js`). En P1, el checkout montado así fuera del árbol pidió `staging.crossmint.com/sdk/2024-03-05/embedded-checkout?orderId=…` sin remontar nada.
3. **Señal barata de "hay sesión que restaurar": existe una cookie cuyo nombre empieza con `crossmint-refresh-token`** (incluye la variante legacy sin sufijo). Solo se mira el nombre, nunca el valor. Evidencia P1: con esa cookie el SDK hizo `POST …/session/sdk/auth/refresh`; con solo `crossmint-jwt-<id>` terminó en `logged-out` sin red. El SDK guarda las cookies con `document.cookie` (`path=/; SameSite=Lax`, legibles desde JS; `client-sdk-auth/dist/chunk-PH3KC7L2.js`). Calcular el `projectId` (base58 de la key) acoplaría la app al formato interno de la key, así que no se calcula. `plotLoginMethod==='crossmint'` sin cookie no dispara la carga: el SDK terminaría en `logged-out` igual, y la fase `idle` ya expone `logged-out`, que en el panel muestra el mismo "Your wallet session ended. Sign in again".
4. **Precarga ociosa solo del chunk, sin montar.** Evidencia P1: `import()` del runtime no hizo ningún request externo, porque los requests salen al montar `CrossmintAuthProvider`. Se dispara cuando el login está visible y habilitado, con `requestIdleCallback` (si no existe, `setTimeout` de 2 s), salvo con `navigator.connection.saveData`. El ticket permite precargar. En el E2E de perf la config gestionada no es válida, así que la precarga no corre y no infla el presupuesto.
5. **`prefetchOAuthUrls={reason==='login'}`.** Evidencia P1: con el valor por defecto (`true`) y estado `logged-out`, el SDK pidió `GET …/auth/social/google/start` dos veces apenas montó. Con `false`, no pidió nada. Con `false`, el SDK igual abre el popup vacío en el toque y pide la URL en ese momento (`createPopupAndSetupListeners`: `e[n]||await getOAuthUrl(n)`, `chunk-UFG2OUCE.js`). Con una cookie de refresh vencida, la restauración no hace prefetch. Cuando el usuario sí eligió Google o email, el prefetch adelanta la URL de Google.
6. **Continuar solo después del toque:** si la intención está pendiente y el runtime publica `logged-out`, el host llama `login()` una vez. Evidencia P1: `login()` abre el diálogo (`role=dialog`) sin red ni popup, así que no hace falta el gesto del usuario. El popup de Google lo abre el toque dentro del modal.
7. **El botón responde al primer toque:** en `idle`, `managed.login` es `requestLogin`. `ManagedLoginButton` cuenta `status==='loading'` como pendiente cuando `wanted`: muestra `loading` y "Loading…", queda deshabilitado y mide ≥ 44 px (el `Button` existente). El estado se comunica con texto y `role=alert` ante un error, no con animación. Se deduce de `managed-login-button.tsx:20-37` y `DESIGN.md` (estados con texto, `prefers-reduced-motion`).
8. **Si el SDK falla, la app no se cae.** Un error boundary chico rodea al runtime y lo pasa a `failed`. Hoy un error de render del SDK desmontaría toda la app, porque la envuelve. Se mantiene el tope de 8 s del import (`managed-wallet-provider.tsx:32`). `failed` permite reintentar con `login()`, que reinicia la promesa cacheada. Para una sesión restaurada, `failed` muestra la copia que ya existe: "Your Plot wallet did not load… Reload".
9. **Los datos de arranque salen en la entrada, antes del código de la app.** La entrada no tiene imports (Forma A del arranque) y carga la app con `import()`. Evidencia P2 y P3 (sin sesión, ms):

   | Variante | FCP | LCP | 1er `/api` | req | JS |
   |---|---|---|---|---|---|
   | V0 hoy (config 503: sin costo del SDK) | 3348 | 5052 | 3230 | 29 | 20 |
   | V1 sin esperar al SDK | 3472 | 4644 | 3340 | 30 | 20 |
   | V3 = V1 + paneles con `lazy` | 2636–2760 | 3792–3932 | 2478–2570 | 25 | 15 |
   | V4 = V3 + entrada mínima | 3212–3396 | 4336–4592 | 1339–1356 | 27 | 16 |
   | **V4i = V4 + pista de la mascota** | 3540 | **3608** | **1478** | 27 | 16 |

   El elemento LCP del login es la mascota (`SPAN.plot-mascot`, `mascot-watching.webp` de 41 KB). Se descubre recién cuando React pinta y tarda ~1,1 s más. Por eso la entrada mínima sola empeora el LCP (+1 RTT), y con la pista de imagen da el mejor LCP y el único primer request por debajo de 1,5 s. Chrome reusó la imagen ya pedida aunque el servidor respondía `no-store`. P3: un módulo compartido entre la entrada y la app se convierte en un chunk importado de forma estática, con un RTT más. Por eso el traspaso pasa por `globalThis.plotStartup`.
10. **La pista de la mascota** (`new Image().src='/brand/mascot-watching.webp'`, solo sin `pointsToken`) se queda en la entrada. No modifica la imagen, `index.html` ni la caché. Cuando el #134 agregue un preload en el HTML, la pista será redundante pero inocua. Hay que avisarle al #134 en la PR.
11. **Los paneles salen del grafo estático:** `PlotMarketPanel`, `PlotFundingPanel`, `PlotStreamerManager` y `StreamerChannelConfig` pasan a `React.lazy` en `mobile-app.tsx`. Evidencia: `@solana/web3.js` entra hoy por `mobile-app → plot-funding-panel → managed-wallet.ts`, y los shaders por `button → materials`. El grafo estático baja de 194 KB br (705 KB sin comprimir, 20 archivos) a 84 KB br (288 KB, 15 archivos). El fallback del feed es `MarketSkeletons` y el del resto `LoadingState` (`DESIGN.md`, estados de lista). Con token y página de feed, la entrada precarga el chunk del panel en paralelo con los mercados, así que el feed no espera más que hoy.
12. **Sesión en paralelo:** la entrada pide `/api/account/me` con `Bearer` si hay token. `useSnapshot` la consume con `startupFetch`, que el cliente de cuenta recibe por un parámetro `fetch` opcional (por defecto el global; los otros usos no cambian). `startupFetch` solo sirve una respuesta si coinciden método GET, path y query exactos y el mismo token. Si no, va a la red. El primer poll es el que la consume, así que el conteo `/api/** en 30 s` no sube.
13. **Phantom sin timer:** el hook `usePhantomInstalled()` mira una vez al montar y se suscribe a `getWallets().on('register'|'unregister')` y a `window` `load`. Es el patrón que ya usa `usePhantom` en `plot-market-panel.tsx:62-65`, y `@wallet-standard/app` ya está en el bundle (1 KB br). Lo usan `AuthGate` y `Profile`. Los handlers de clic ya vuelven a leer `phantomWallet()` en el momento, así que una detección tardía no rompe el flujo. La fixture de E2E inyecta `window.phantom` con `addInitScript`, antes de montar.
14. **Sin sesión, ningún request a Crossmint antes de elegir:** se cumple por construcción, porque el runtime solo se monta con la cookie de refresh o con un toque, y la precarga no hace red (P1, S1). El E2E lo verifica con `page.route('**/*.crossmint.com/**')` y una config falsa con prefijo `ck_`.
15. **Medición.** El script recibe una columna nueva "1er /api" en la tabla Página: el `startTime` del primer request same-origin a `/api/`, porque hoy el script no informa el orden de los requests. Así el criterio de 1,5 s queda medible. La PR informa antes y después en local (`npm run perf -- http://twitch-predict.localhost:1358/app --samples 3`, línea base: FCP 6940, LCP 8664). Ese servidor no tiene Crossmint y sirve sin comprimir, así que vale como comparación, no como valor absoluto. El "antes" de producción son los números del ticket. El "después" en plot.cash se mide tras el despliegue automático y se comenta en el issue. Las metas absolutas del ticket se juzgan en plot.cash. Estimación por P2 (inferida, no medida en producción): LCP ~2,4 s y primer request ~1,3–1,5 s.
16. **E2E y presupuestos.** `tests/perf-budget.ts`: se recalculan `appAnon` y `appSession` (requests y bytes de `script`) con la regla de `docs/performance.md` (×1,05 en bytes, ×1,10 en requests). Se espera que `appAnon.script` baje de 741 KB a ~300 KB. `appSessionApiFirst30s` se mantiene o baja si lo medido baja. Nuevo E2E de arranque a 360 y 320 px, con y sin sesión, sin relojes de pared, con capturas en `test-results/issue/`. Cubre: (a) el login visible sin request al chunk `crossmint-runtime-*` ni a `*.crossmint.com` antes de pintar; (b) paralelismo: un `page.route` retiene `/chunks/**` hasta ver los requests de arranque, lo que prueba que salen antes del código de la app; (c) el toque con el chunk retenido muestra "Loading…" y después error, y la app sigue montada; (d) con la cookie `crossmint-refresh-token-x`, el chunk se pide sin toque y `/api/account/me` y `/api/plot/v1/config` salen una sola vez (sin remontaje); (e) Phantom: ninguna mutación de DOM en el login durante 5 s de `page.clock`. Los E2E de login gestionado (con key real, se saltean sin `.env`), Phantom y deep link móvil tienen que seguir pasando.
17. **Sin migraciones ni cambios de servidor.** La CSP ya permite Crossmint. La lectura de cookies es local, solo de nombres, y no se envía a ningún lado.

## Design Questions

Ninguna abierta. Las dudas de comportamiento del SDK, de remontaje y de presupuesto se resolvieron con prototipos (decisiones 1–6, 9 y 11). El resto se deduce del ticket, `AGENTS.md`, `DESIGN.md` y `docs/performance.md`. No queda ninguna decisión de producto, dinero, datos, permisos o seguridad sin evidencia.

## Resolved Design Questions

(vacío)

## Patterns to follow

**El host no envuelve a la app** (hoy, `managed-wallet-provider.tsx:42-45`):

```tsx
if(!ready)return <LoadingState/>;
if(!config||!Runtime)return <ManagedWalletContext.Provider value={disabled}>{children}</ManagedWalletContext.Provider>;
return <Runtime clientApiKey={config.clientApiKey}>{children}</Runtime>;
```

Propuesto (posición de `children` estable; el runtime es hermano):

```tsx
return <ManagedWalletContext.Provider value={exposedState(phase,runtime,requestLogin)}>
  {children}
  {phase.kind==='mounted'&&<RuntimeBoundary onError={fail}><phase.Runtime clientApiKey={phase.config.clientApiKey} prefetchOAuthUrls={phase.reason==='login'} onState={setRuntime}/></RuntimeBoundary>}
</ManagedWalletContext.Provider>;
```

**Bridge publica en vez de proveer** (hoy, `crossmint-runtime.tsx:35`, `<ManagedWalletContext.Provider value={value}>{children}…`). Propuesto: `useEffect(()=>onState(value),[value,onState]); return null;`, con `checkout:order=><CrossmintProvider apiKey={clientApiKey}><CrossmintEmbeddedCheckout …/></CrossmintProvider>`.

**Lectura temprana de un solo uso** (patrón existente, `src/ui/lib/markets-prefetch.ts:13-21`), generalizado en `startupFetch`:

```ts
const prefetched=pending;pending=null;
return prefetched.catch(()=>fetch(input,init));
```

**Detección de wallet por eventos** (patrón existente, `plot-market-panel.tsx:62-65`):

```ts
useEffect(()=>{const sync=()=>setFound(findPhantom()),wallets=getWallets(),off=[wallets.on('register',sync),wallets.on('unregister',sync)];sync();return()=>off.forEach(stop=>stop());},[]);
```

En vez de (`auth-gate.tsx:59`, `mobile-app.tsx:51`):

```ts
useEffect(()=>{const timer=setInterval(()=>setInstalled(!!phantomWallet()?.isPhantom),500);return()=>clearInterval(timer);},[]);
```
