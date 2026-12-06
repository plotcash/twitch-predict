# Research: arranque de /app (informe del researcher, condensado)

## Secuencia
1. `/app` -> `dist/web/app.html` (`src/cloud/app.ts:245,260`; `scripts/build.ts:36` copia `public/index.html`). HTML: `#phone-root`, 3 CSS, un `<script type=module src=/mobile-app.js?v=hash>`. Sin `modulepreload`/`preload`.
2. Build: `scripts/build.ts:13` entrada `src/ui/mobile-entry.tsx` -> `public/mobile-app.js`, `splitting:true`, `chunkNames:'chunks/[name]-[hash]'`, minificado.
3. `mobile-entry.tsx:1-4` importa React, `PhonePage`, `prefetchPlotMarkets`. `mobile-app.tsx:1-27` importa estático paneles, AuthGate, `useMarketProvider`, `ManagedWalletProvider`. Sin `React.lazy`.
4. Único `import()` de la ruta: `import('./crossmint-runtime.js')` en `managed-wallet-provider.tsx:32` (chunk `crossmint-runtime-<hash>.js`, inferido).
5. `managed-wallet-provider.tsx:37` `void loadRuntime()` se ejecuta al evaluar el módulo (antes del render): `fetch('/api/managed-wallet/config')`.
6. `mobile-entry.tsx:7-10`: `signedIn` = `localStorage.pointsToken`; si hay token y hash no es #profile/#balance -> `prefetchPlotMarkets()` (`src/ui/lib/markets-prefetch.ts`, `GET /api/plot/v1/markets`). Luego `createRoot().render(<PhonePage/>)`.
7. `PhonePage` (`mobile-app.tsx:171-174`) = `<ManagedWalletProvider><PhoneApp/></ManagedWalletProvider>`. El provider devuelve `<LoadingState/>` hasta que `loadRuntime()` resuelve; `PhoneApp` no monta antes.

## managed-wallet-provider.tsx
- Estado interno `ready`: undefined | `{config:null,Runtime:null}` | `{config,Runtime}` (`:40-45`).
- `loadRuntime` (`:24-36`): promesa cacheada a nivel de módulo (`runtimeRequest ??=`). `fetch('/api/managed-wallet/config',{accept:json})`; válido si ok y `clientApiKey` string que empieza con `ck_`. Cualquier fallo -> null. Con config: `Promise.race([import('./crossmint-runtime.js'), timeout 8000ms])`; si gana el timeout o falla -> `{config:null,Runtime:null}` (app sigue con Phantom). El resultado queda cacheado toda la vida de la página.
- Comentario `:19-23`: config + chunk se cargan una sola vez antes de montar, porque cambiar el wrapper de una app ya montada (loading -> Suspense -> providers Crossmint) la remonta dos veces, resetea estado y repite requests.
- `useManagedWallet`, `ManagedWalletTestProvider` (`:68,70`); contexto por defecto `disabledManagedWallet` (`:19`). Status: `'disabled'|'loading'|'logged-out'|'logging-in'|'creating-wallet'|'ready'|'error'` (`managed-wallet-context.ts:7`).
- `LoadingState`: `src/ui/components/list-state.tsx:6` (`role=status`, Loader2 `phone-spin`, "Loading…").
- Server: `GET /api/managed-wallet/config` en `src/cloud/app.ts:145`; 503 sin walletProvider; `Cache-Control: public, max-age=300` (`src/cloud/config-cache.ts:4`); `solana-provider.ts:123` devuelve `{provider:'crossmint',clientApiKey,environment,chain:'solana',network}`; `byte-provider.ts:296` -> notFound. Único consumidor en `src/`: `managed-wallet-provider.tsx:25`.

## crossmint-runtime.tsx (único archivo que importa `@crossmint/client-sdk-react-ui`)
- Monta `CrossmintProvider` + `CrossmintAuthProvider` (`loginMethods ['google','email']`) + `CrossmintWalletProvider` (createOnLogin solana, recovery email); `Bridge` (`:28`) calcula status: `auth.status` initializing->loading, in-progress->logging-in, no logged-in->logged-out; con sesión: wallet error->error, `client`->ready, si no creating-wallet. Usa `useCrossmintAuth()` (status, user.email, jwt, login, logout), `useWallet()`, `SolanaWallet.from(wallet)`, `CrossmintEmbeddedCheckout`, `../plot/crossmint-wallet.js`.
- Consumidores de `useManagedWallet`: `mobile-app.tsx:65` (Profile: `logout`), `managed-login-button.tsx:24` (status, jwt, address, client, enabled, error, login), `plot-market-panel.tsx:345` (status, address, client, email, checkout, login), `plot-funding-panel.tsx:208` (status, address, email, client, checkout).
- Server: `src/crossmint-session.ts:1` usa `@crossmint/server-sdk`.

## useMarketProvider (`src/ui/use-market-provider.ts:6-20`)
- `request` a nivel de módulo (compartido). `providerConfig(origin,fetch)` -> `GET /api/plot/v1/config` (`src/markets/client.ts:22-26`), server `src/cloud/provider-router.ts:21`. Usuarios: `mobile-app.tsx:104`, `plot-market-panel.tsx:81`, `plot-funding-panel.tsx:209`, `streamer-app.tsx:10`.
- Orden hoy: (1) al evaluar bundle: config managed-wallet (+ chunk SDK si config válida) y, con token, `/api/plot/v1/markets`; (2) tras montar `PhoneApp`: `GET /api/account/me` (poll 10 s, `useSnapshot` `mobile-app.tsx:42`) y `GET /api/plot/v1/config` en paralelo entre sí; (3) con wallet: `/api/plot/v1/account` poll; (4) `PlotMarketPanel` en `bets`: `loadPublic/refresh` poll 10 s, `loginWithSession` si hay token (`plot-market-panel.tsx:111-134`).
- `PhoneApp` muestra otro `LoadingState` (`mobile-app.tsx:154`) hasta terminar la primera lectura de `/api/account/me`.

## setInterval 500 ms (Phantom)
- Ambos leen `window.phantom.solana.isPhantom`, sin eventos, limpian al desmontar.
- `mobile-app.tsx:49-51` en `Profile` (`phantomInstalled` -> `openPhantomMobile=mobileBrowser()&&!phantomInstalled`, `:52`).
- `auth-gate.tsx:59` en `AuthGate` (`phantomWallet()?.isPhantom`, `phantom-sign-in.ts:4`; estado `installed`, usado en `:68-69`).
- Otro `setInterval` en `streamer-app.tsx:13`.

## Server de estáticos
- Express (`src/cloud/app.ts:62`) pone `Cache-Control: no-store` global antes de `express.static` (`:261`) (inferido: estáticos con no-store). Sin `Link: preload`. Caddy (`deploy/Caddyfile`) reescribe /app->/app.html; sin Cache-Control para estáticos. No se sabe cuál atiende producción (y `Caddyfile` y estáticos son del otro issue: no se tocan).

## Tests actuales relacionados
`tests/loading.e2e.ts` (config 503), `tests/managed-app.e2e.ts`, `tests/config-cache.*`, `tests/perf.e2e.ts` + `tests/perf-budget.ts` (appAnon 33 req, appSession 37 req, 741 KB script, 15 req /api en 30 s), `tests/perf-script.test.ts`. No hay test del timeout 8 s.
