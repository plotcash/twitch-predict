# Research: sesión y login con Crossmint (informe condensado)

Versiones: `@crossmint/client-sdk-react-ui` 5.5.1, `react-base` 2.6.4, `client-sdk-auth` 1.3.43. Bundles minificados: se cita archivo y símbolo.

## 1. Restauración de sesión
- El SDK guarda la sesión en **cookies** de `document.cookie` (no HttpOnly, `path=/; SameSite=Lax`): `crossmint-jwt-<projectId>` y `crossmint-refresh-token-<projectId>` (cae a legacy sin sufijo). `projectId` sale de la API key `ck_...`. Sin localStorage.
- Al montar `CrossmintAuthBaseProvider` lee la cookie del JWT; `CrossmintAuth.from` agenda `setTimeout(0)` `handleRefreshAuthMaterial()`: sin refresh token -> logout local sin red; con refresh token -> POST `api/2024-09-26/session/sdk/auth/refresh`, guarda cookies, reprograma 120 s antes de vencer.
- El repo NO lee ni escribe esas cookies. localStorage propio: `pointsToken` (sesión Plot), `plotLoginMethod` (`crossmint`|`phantom`; `auth-gate.tsx:70`, `plot-market-panel.tsx:83`), `plot.session.v1.*` (borradas en `logOut`, `mobile-app.tsx:71`).
- Sin cargar el SDK, el cliente infiere sesión previa solo por `pointsToken` (`mobile-entry.tsx:7-8`) y `plotLoginMethod==='crossmint'`. No hay chequeo de cookie Crossmint previo al SDK.

## 2. AuthGate y ManagedLoginButton
- `AuthGate` (`auth-gate.tsx:20-72`): PlotMascot, botón "Continue with Phantom", `PhantomHandoff` opcional y `<ManagedLoginButton>`. No usa hooks de Crossmint. `social('google'|'twitch')` (`:23-31`) solo se dispara por deep link `?connect=google|twitch` (`:43-46`) y usa `/api/google/start` (OAuth propio de Plot, no de Crossmint).
- `ManagedLoginButton` (`managed-login-button.tsx`) usa solo `useManagedWallet()`. Al tocar "Continue with Google or email" (`:36`): `wanted=true`; si status `logged-out` o `error`, `managed.login()` = `auth.login()` de `useCrossmintAuth` (`crossmint-runtime.tsx:32`), que abre el modal del SDK. Con `status==='ready'` + jwt + address + client, efecto (`:27-32`) llama `crossmintPlotSession` (`:10-17`): POST `/api/auth/crossmint/session {jwt}`; guarda `pointsToken` + `plotLoginMethod='crossmint'` (`auth-gate.tsx:70`) y `finish()`. Compara wallet devuelta con `address` (`:15`).
- Google en modal: popup con URL prefetcheada; email: OTP send/confirm; luego `handleRefreshAuthMaterial`. `CrossmintWalletProvider createOnLogin` crea/busca wallet smart (`getOrCreateWallet` sobre `jwt`); recovery email puede pedir un 2º OTP.
- **La llamada `.../auth/social/google/start` al cargar sale del SDK**: `CrossmintAuthProvider` tiene `prefetchOAuthUrls=true` por defecto; `crossmint-runtime.tsx:40` no pasa la prop. Con `status==='logged-out'` y `loginMethods` conteniendo google, pide `getOAuthUrl('google')` apenas el status pasa de `initializing` a `logged-out`. Con JWT en cookie no se dispara. El efecto depende de la identidad del array `loginMethods`.

## 3. Inicialización del SDK
- Config de `/api/managed-wallet/config` (`cloud/app.ts:145`, `solana-provider.ts:123`), validada `ck_` en `managed-wallet-provider.tsx:24-37`.
- Árbol: `CrossmintProvider apiKey consoleLogLevel="warn"` -> `CrossmintAuthProvider loginMethods authModalTitle` -> `CrossmintWalletProvider createOnLogin` -> `Bridge` (`crossmint-runtime.tsx:38-45`).
- `CrossmintProvider` crea `crossmint` una vez en `useRef` (cambiar `apiKey` luego no lo recrea); no hace requests. Props de `CrossmintAuthProvider`: `appearance`, `termsOfServiceText`, `prefetchOAuthUrls`, `authModalTitle`, `onLoginSuccess`, `loginMethods` (def. `["email","google"]`), `refreshRoute`, `logoutRoute`.
- Al montar: crea `CrossmintAuth.from` una vez, lee cookie, dispara refresh (red solo con refresh token), prefetch de URL Google si `logged-out`.
- `CrossmintWalletProvider` crea `IframeDeviceSignerKeyStorage` al montar (iframe lazy en `getIframe()`). Con JWT: `getOrCreateWallet`.
- No hay API del SDK de init/carga perezosa ni de cambiar props sin remontar.

## 4. Consumo de la identidad
- Contrato `ManagedWalletState` (`src/ui/managed-wallet-context.ts:5-18`): `enabled`, `status`, `address`, `email`, `jwt`, `client`, `error`, `login`, `logout`, `checkout?`. Construido en `Bridge` (`crossmint-runtime.tsx:19-36`).
- Consumidores: `managed-login-button.tsx:24` (jwt/address/client una vez), `plot-market-panel.tsx:345-346` (status, address, client, email), `plot-funding-panel.tsx:208-212` (email, client, checkout), `mobile-app.tsx:65,68` (logout).
- Firma: `SolanaWallet.from(wallet)` -> `crossmintWallet(...)` (`src/plot/crossmint-wallet.ts:69`) -> `ManagedWalletClient` (`src/plot/managed-wallet.ts:22`), dos pasos prepareOnly + approve; blockhash de `/api/managed-wallet/blockhash`.
- Server `POST /api/auth/crossmint/session` (`cloud/app.ts:141`, `cloud/auth.ts:23`, `src/crossmint-session.ts:34-55`): verifica JWT contra JWKS y GET `wallets/me:solana:smart`; devuelve `{token, account.wallet}`. El JWT no se reenvía luego: se usa `pointsToken`.
- `crossmintConfig` exige `ck_` y `sk_` del mismo proyecto, solo staging.

## 5. Phantom y deep link
- Desktop: `signInWithPhantom` (`src/ui/lib/phantom-sign-in.ts:7-17`). Móvil: `startPhantomMobile`/`finishPhantomMobile` (`phantom-mobile.ts`), vuelta con `?phantom_state` (`mobile-app.tsx:124`); `phantomBrowseUrl` (`phantom-browser.ts`). Ninguno usa Crossmint ni `useManagedWallet`. Con Phantom, `plot-market-panel.tsx:86-89` usa `usePhantom()`; con `plotLoginMethod==='crossmint'` usa `managed.client`.

## Tests actuales
`tests/managed-app.e2e.ts:6-25` mockea `/api/managed-wallet/config` con una key `ck_staging_` real de `.env` (se saltea si no está), botón a 360/320 px, y caso 503. `tests/auth-crossmint.test.ts` (server), `plot-crossmint-wallet.test.ts`, `plot-managed-*.test.ts`, `plot-onramp.test.ts`. Sin tests del prefetch OAuth, cookies ni `loginMethods`.
CSP: `src/content-security-policy.ts:7` permite connect/frame a crossmint, devicekey.store, accounts.google.com.
