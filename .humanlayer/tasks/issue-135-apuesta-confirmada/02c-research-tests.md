---
date: 2026-12-07
git_commit: 12b9ecf3878537bba8125bd10fd4c6f27d2028c7
branch: agent/issue-135-mostrar-la-apuesta-y-el-pozo-apenas-la-r-ofuo
repository: twitch-predict (plotcash)
topic: "Harness E2E, medicion de requests y patrones de tests moviles (preguntas 7 y 8)"
type: research
tags: [tests, e2e, playwright, perf-budget, managed-intents, mobile]
status: complete
---

# Research Question

7. Como funciona el harness E2E (Playwright config, with-postgres.sh, simulacion de cadena/RPC/wallet, mock isolation), como se mide el presupuesto de requests (perf.e2e.ts / perf-budget.ts), si se puede simular commitments confirmed vs finalized y medir tiempos, y que tests unitarios cubren managed-intents, solana.ts, poll.ts.
8. Que patrones E2E a 360/320 px existen, como se loguea un viewer, como se hace una apuesta gestionada en E2E y donde se guardan capturas.

# Summary

- Playwright levanta `scripts/e2e-server.ts` (puerto fijo 1358) con Postgres desechable; la cadena NO se simula con validator: el server usa un provider fixture y los E2E de apuesta interceptan `/api/plot/v1/**` con `page.route`.
- El presupuesto de requests vive en `tests/perf-budget.ts` (15 requests a `/api/**` en [0,30 s) de reloj virtual para `/app` con sesion) y se mide en `tests/perf.e2e.ts` con `page.clock`.
- `confirmed` vs `finalized` solo se simula en tests de node con Postgres (`plot-managed-warm.test.ts`), con un `connection` falso; no hay simulacion de commitments en los E2E de browser.
- `poll.ts` tiene un unico test con timers mockeados; `solana.ts` y `managed-intents` tienen tests unitarios puntuales.
- Los E2E moviles usan 360/320; viewer con `signIn` (Phantom falso) o token en localStorage; apuesta gestionada en `byte-usdc-bet.e2e.ts` con harness React + API falsa; capturas en `test-results/` o `test.info().outputPath`.

# Detailed Findings

## El servidor E2E corre contra Postgres desechable y un provider fixture, sin cadena real
- `playwright.config.ts:1-2`: testDir `tests`, match `*.e2e.ts`, timeout 60 s, `workers:1`, baseURL `http://twitch-predict.localhost:1358`, screenshot `only-on-failure`, webServer `tsx scripts/e2e-server.ts` (health `/api/health`) salvo que exista `APP_URL`.
- `scripts/with-postgres.sh:1-31`: lock con flock (`/tmp/plot-test.lock`), `initdb` + `pg_ctl` en puerto libre con `fsync=off`, crea `plot_test`, exporta `PLOT_TEST_DATABASE_URL` y ejecuta el comando; limpia al salir. Un run por maquina (puerto 1358).
- `scripts/e2e-server.ts:6-7` exige `PLOT_TEST_DATABASE_URL` local; `:13` namespace aleatorio `e2e-<uuid>` + migrate; `:15` env con `PLOT_E2E_LOCAL_ORIGIN`, `PLOT_TEST_NETWORK:'localnet'`, `PLOT_SERVE_WEB`; `:16` `fixtureProvider` (`tests/fixtures/provider.ts`) con `account` que devuelve `balance:'0', positions:[], readStatus:'finalized'`; `:17` `cloudApp(database,env,provider)` en 1358. `:19-21` limpia el namespace al recibir SIGTERM.
- Mock isolation: `tests/plot-mock-isolation.test.ts:8-17` verifica que el runtime normal rechaza `MockPaymentProvider` (crear y reconciliar pagos mock) antes de tocar DB o chain.
- Scripts con validator/devnet existen aparte (`scripts/plot-validator-e2e.mjs`, `plot-cloud-validator-e2e.mjs`, `localnet.sh`, `plot-devnet-e2e.mjs`), fuera de `playwright test` (`package.json:14-26`: `test`=`tsx --test tests/*.test.ts`, `test:e2e`=`playwright test`, `test:live` usa `playwright.live.config.ts`, no ejecutado).

## Wallet en E2E: Phantom falso inyectado, o wallet gestionada con rutas interceptadas
- `tests/fixtures/phantom.ts:5-18`: `testWallet()` ed25519 con node crypto; `phantomProvider` expone `__fixtureSign` y mete `window.phantom.solana` (connect/signMessage, valida SIWS); `signIn(page)` va a `/app`, pulsa "Continue with Phantom" y espera `**/app#markets`.
- `tests/fixtures/byte-transport.ts` y `plot-chain.ts` (360 y 97 lineas) son fixtures de transporte/cadena para los harness; `tests/fixtures/*-harness.tsx` son bundles React que se sirven por `page.route`.

## Presupuesto de requests: contador de `/api/**` con reloj virtual
- `tests/perf-budget.ts:7-16`: carga (`requests`/bytes por escenario): landingAnon 10, landingSession 10, appAnon 24, appSession 41; `appSessionApiFirst30s:15` ("Requests a /api/** de /app con sesion en [0, 30 s) de reloj virtual").
- `tests/perf.e2e.ts:7`: Pixel 8 con viewport 360x740. `:12-31` `measureLoad` cuenta todos los `request` y bytes de script/stylesheet/font/image con `networkidle`.
- `tests/perf.e2e.ts:79-96`: signIn, `app.clock.install/pauseAt` en `2026-12-06T12:00:00Z`, `goto('/app')`, `flight.quiet()` (0 requests en vuelo 500 ms reales, `:34-47`), luego `clock.runFor` 10000, 10000, 9999 ms; cuenta `request` con pathname `/api/` (metodo + path) y compara con `appSessionApiFirst30s`. El comentario `:90` dice que el tercer poll sale a los 30000 ms exactos y queda fuera.
- Medicion de tiempos: `scripts/perf.ts` (`npm run perf`, TTFB/FCP/LCP/firstApi/CLS) con test `tests/perf-script.test.ts:1-12` usando deps falsas; `scripts/measure-account-read.ts` con `tests/measure-account-read.test.ts`. Dentro de Playwright solo se controla tiempo virtual (`page.clock`).

## confirmed vs finalized: solo en tests de node con `connection` falso
- `tests/plot-managed-warm.test.ts:14-29`: `devnet()` falso con `getSignatureStatuses` (devuelve `confirmationStatus:'confirmed'`), `getTransaction(signature,{commitment})` que lee `transactions.get(sig)[commitment]` (`finalized`/`confirmed`), `confirmTransaction` con retardo 40 ms.
- `tests/plot-managed-warm.test.ts:86-100`: con `{finalized:null,confirmed:executed}` `submit` devuelve `status:'submitted'` (tambien reintentado), `reconcile` sigue `submitted`; al pasar a `{finalized:executed}` `reconcile` da `confirmed` y `submit` posterior devuelve `confirmed`. Requiere `PLOT_TEST_DATABASE_URL` (`:11` skip si no hay URL).
- `tests/plot-solana.test.ts:22` ("reads verified receipt and finalized balances...") y `:105` (binario finalized); grep de `commitment` en `plot-solana.test.ts`, `byte-provider-account.test.ts`, `market-read.test.ts`: no encontrado.
- En E2E de browser, `readStatus:'finalized'` es un campo fijo del mock (`e2e-server.ts:16`, `byte-usdc-bet.e2e.ts` ruta `/account`); no hay simulacion de commitment ni de retardo de finalizacion en browser.

## Tests unitarios por modulo
- `managed-intents`: importado en `plot-managed-warm.test.ts:7`, `plot-managed-actions.test.ts` (validacion de intent, submit con firma, expiracion, top-up de renta `:248-270`, esquema `:277-286`), `plot-managed-rollback.test.ts` (ambiguo se queda `submitted`, `:24`), `plot-managed-new-device.test.ts`, `intent-wallet-index.test.ts`, `byte-bet-intents.test.ts`, `byte-incentive-intents.test.ts`, `plot-swig-execution.test.ts`. Estados `confirmed`/`submitted` del cliente en `plot-managed-actions.test.ts:148,197-215`.
- `solana.ts`: `tests/plot-solana.test.ts` (instrucciones Anchor `:12`, lecturas finalized `:22`, `marketViews` en un batch `:50`, red `:89`, PDAs `:94`, programa override `:105`, create_market `:115`, payout `:127`).
- `poll.ts`: `tests/poll.test.ts:5-19`, un test con `t.mock.timers` (setTimeout) y `document` falso: espera entre corridas, un fallo no detiene, pausa en pestana oculta, reanuda al instante, un cambio rapido no suma corridas, `stop()` detiene.
- Otros relevantes: `optimistic-incentive.test.ts`, `account-read-bounded.test.ts`/`account-read.e2e.ts`, `session-*.test.ts`.

## Patrones E2E a 360/320 px
- `tests/mobile-responsive.e2e.ts:4`: `test.use({viewport:360x800,isMobile,hasTouch})`; `:15` recorre `[320,360,390,700,768,1024,1440]` y verifica `scrollWidth<=innerWidth`; `:25-37` bucle `[360,320,700,1440]` con `.tap()`, alto de boton >= 44 y captura `test-results/bet-tabs-<w>-<tab>.png`; `:20-24`-ish reduced motion con `emulateMedia`.
- Sesion por token: `mobile-responsive.e2e.ts:~9` `addInitScript(localStorage.setItem('pointsToken','a'.repeat(64)))` + `page.route('**/api/account/me')`.
- `tests/managed-app.e2e.ts:12` bucle `[360,320]` (login Google/email), `:40` `360x640` y `700x600`, `:79` 320x640, `:110`/`:126` 360x800 y captura `test-results/streamer-settled-360.png`.
- `tests/byte-usdc-bet.e2e.ts:7` `sizes=[360x800, 320x740]`; helper `fits` (`:79-86`): sin scroll horizontal y todo boton visible >= 44 px; `shot` (`:87`) usa `test.info().outputPath`; tests de apuesta `:99`, liquidacion `:231` (capturas `settlement-*.png` `:271`).
- `tests/resolution.e2e.ts:26-40` y `payout-showcase.e2e.ts:22-28` (showcases con datos de ejemplo): 320/360/700/768/1440, capturas en `test-results/*.png`.

## Apuesta gestionada en E2E
- `tests/byte-usdc-bet.e2e.ts:41-70` `open()`: bundlea con esbuild `tests/fixtures/byte-market-harness.tsx`, sirve harness por `page.route('**/byte-test-harness*')`, y simula el API desde un `State` en memoria: `/api/managed-wallet/**` (saldo USDC/blockhash), `/api/plot/v1/**` (`/markets`, `/account` con `readStatus:'finalized'`, `POST .../managed-intents` devuelve `instruction`, `.../submit` descuenta saldo, agrega la posicion y responde `{status:'confirmed'}`, `/reconcile` `{status:'confirmed'}`, `/onramp`).
- `byte-usdc-bet.e2e.ts:99-114`: abre sheet (`:92-98`), confirma, espera `you bet 2 USDC` en la card (timeout 15 s), cuenta instrucciones firmadas `window.byteTestInstructions`, llama a `fits` y `shot`.
- `tests/plot-market-onchain.e2e.ts:21-64` hace lo mismo con `plot-test-harness`; `/reconcile` se retiene con una promesa (`:25`) para probar recuperacion; `submit` conmutado por `operation` (`:59`). Otros: `plot-purchase-managed.e2e.ts` (ruta `usdc-balance`), `phantom-*.e2e.ts`.
- Capturas: `test-results/` (en `.gitignore:4`); Playwright guarda `only-on-failure` (`playwright.config.ts:2`); `docs/issue-workflow.md:120` pide capturas de UI en `test-results/issue/`.

# Code References

- `playwright.config.ts:1-2`, `scripts/with-postgres.sh:1-31`, `scripts/e2e-server.ts:6-21`
- `tests/perf-budget.ts:7-16`, `tests/perf.e2e.ts:12-47,79-96`
- `tests/fixtures/phantom.ts:5-18`
- `tests/plot-managed-warm.test.ts:14-29,86-100`
- `tests/plot-solana.test.ts:12-127`, `tests/poll.test.ts:5-19`, `tests/plot-mock-isolation.test.ts:8-17`
- `tests/byte-usdc-bet.e2e.ts:7,41-98,99-114,231-271`
- `tests/mobile-responsive.e2e.ts:4-37`, `tests/managed-app.e2e.ts:12,40,79,110-126`
- `tests/plot-market-onchain.e2e.ts:21-64`, `docs/issue-workflow.md:120`

# Open Questions

- No se ejecuto ningun test; lo anterior sale de lectura.
- Numeros de linea de `mobile-responsive.e2e.ts` entre `:5-14` marcados con `~` son aproximados.
- No encontrado: simulacion de `confirmed` vs `finalized` en E2E de browser; test de `poll.ts` a demanda (post-accion); medicion de tiempos de reflejo de apuesta en el harness.
