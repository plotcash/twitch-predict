# 02c - Tests de identidad/sesiones (pregunta 8, sección C)

Estado actual, sin recomendaciones.

## Unit con base real
- Runner: `"test": "tsx --test tests/*.test.ts"` (package.json:14). Sin DB: `bash scripts/with-postgres.sh npm test` exporta `PLOT_TEST_DATABASE_URL` (scripts/with-postgres.sh:27).
- Helper `withDatabase(work)` (tests/fixtures/database.ts:9-22): `new Database(url,\`test-${randomUUID()}\`,{env:{}})`, `migrate()`, pasa `(database, new Accounts(database))`; en `finally` borra por `namespace`. `sqlOptions={skip:!testDatabaseUrl}` (database.ts:8) salta el test sin DB; solo acepta hosts locales (database.ts:6).
- Patrón en tests/identity.test.ts (45 líneas, 4 tests):
  `test('...',sqlOptions,()=>withDatabase(async(db,accounts)=>{...}))` (identity.test.ts:8). Crea sesiones con `accounts.loginWithTwitch(twitch('123'))` -> `{account,token,created}`; segundo repositorio `new Accounts(db)` (:9). Verifica hash en SQL: `SELECT token_hash FROM plot_private.account_sessions WHERE namespace=$1` y que no contiene el token (:12-13); token desconocido: `assert.rejects(accounts.me('old-document-token'))` (:14).
- Reloj en identity.test.ts: no hay control. Solo `new Date().toISOString()` para `linkedAt` (:6, :41). `Accounts` solo recibe `database` (src/cloud/accounts.ts:7) y el INSERT de sesión es `(namespace,token_hash,account_id)` sin tiempo (accounts.ts:51); `me()` no filtra por tiempo (accounts.ts:28-31). No encontrado: ningún test de vencimiento de sesión.
- Reloj inyectable donde existe: `Auth` recibe función de reloj. tests/auth.test.ts:10:
  `const fixture=...withDatabase(async(_db,p)=>{let clock=Date.now();await run(p,new Auth(p,()=>clock),ms=>{clock+=ms;});});`
  (`tick(ms)` avanza). Solo para retos de login (p.ej. expiración 300000 ms, auth.test.ts:20).
- Otro patrón para "envejecer" datos con DB real: UPDATE directo, p.ej. `UPDATE plot_managed_intents SET expires_at=now()-interval '1 second' WHERE id=$1` (tests/byte-bet-intents.test.ts:252, :313, :367). No hay `mock.timers`/`useFakeTimers` en tests/*.test.ts (grep sin resultados relevantes).
- Otros: google-auth.test.ts:9 `const clock=Date.now();`; auth.test.ts:54 `expires:Date.now()+60000`.

## E2E (Playwright)
- Config: `playwright.config.ts`: testMatch `*.e2e.ts`, workers:1, baseURL `http://twitch-predict.localhost:1358`, webServer `tsx scripts/e2e-server.ts` (playwright.config.ts:3-4). Corre con `bash scripts/with-postgres.sh npx playwright test`.
- Cuenta logueada (patrón principal): `signIn(page)` en tests/fixtures/phantom.ts:18 -> `phantomProvider(page)` (inyecta wallet Phantom falsa con `exposeBinding`+`addInitScript`, phantom.ts:6-17), `goto('/app')`, clic en `Continue with Phantom`, `waitForURL('**/app#markets')`. Token queda en `localStorage.pointsToken` (auth.e2e.ts:9). Usado en mobile-responsive.e2e.ts, twitch-auth.e2e.ts:11.
- Otras vías: token por API directa e inyección: `accounts.loginWithTwitch(...)` y `page.addInitScript(token=>localStorage.setItem('pointsToken',token),login.token)` (tests/lol-operator.e2e.ts:209-214); token falso + mock de `**/api/account/me` (mobile-responsive.e2e.ts:14-15; managed-app.e2e.ts:75); login Twitch con OAuth mockeado vía `page.route('https://id.twitch.tv/oauth2/authorize?**')` (twitch-auth.e2e.ts:7).
- Viewport 360 px: `test.use({viewport:{width:360,height:800},isMobile:true,hasTouch:true});` (mobile-responsive.e2e.ts:4; igual navbar-options.e2e.ts:49). Solo viewport: `{width:360,height:780}` (config-cache.e2e.ts:4, analytics.e2e.ts:9). Barrido de anchos con `page.setViewportSize({width,height:800})` para [320,360,390,...] (mobile-responsive.e2e.ts, test "app entry, profile and landing fit..."). Contexto manual: brand.e2e.ts:44 `browser.newContext({javaScriptEnabled:false,viewport:{width:360,height:600}})`.
- Dos contextos/dispositivos:
  - auth.e2e.ts:3-13: `const other=await browser.newContext({baseURL:new URL(page.url()).origin}); ... login(await other.newPage())`, mismo wallet -> mismo `id` de cuenta, con sesiones distintas (cada contexto tiene su propio localStorage).
  - phantom-handoff.e2e.ts:4 y phantom-mobile-deeplink.e2e.ts:8: `browser.newContext({userAgent:'iPhone Mobile',viewport:{width:390,height:844}})`.
  - Dos páginas en el mismo contexto (comparten storage): `context.newPage()` y `localStorage.removeItem('pointsToken')` antes de `signIn(other)` (twitch-auth.e2e.ts:23).
- Reloj en E2E: `await page.clock.install()` y `await page.clock.fastForward(15000)` (plot-market-onchain.e2e.ts:206, :214); solo reloj del navegador, no del servidor. No encontrado: E2E que cierre sesión/venza sesión desde el servidor.
