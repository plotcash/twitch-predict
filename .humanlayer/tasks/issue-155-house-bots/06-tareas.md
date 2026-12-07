---
task: issue-155-house-bots
type: tareas
fuentes: 04-spec-funcional.md, 05-spec-tecnica.md, 03-design-discussion-house-bots.md
---
# Tareas #155: bots de la casa

## Grupos de acoplamiento (un implementador por grupo)
| Grupo | Tareas | Por qué van juntas | Puede ir en paralelo con |
|---|---|---|---|
| **A: proceso de bots** | T2 → T3 → T4 → T5 → T6 → T7 | T4 usa `PlannedBet` (T2) y `PlotSession` (T3); T3 y T4 escriben `tests/fixtures/house-bots.ts`; T5 usa `placeBet`, `BetOutcome` y `TERMINAL_FAILURES` (T4); T6 usa `runHouseBots` y `HouseBotsDeps` (T5); T7 usa `tick`, `Reporter` y `PlotSession` | B, C |
| **B: analytics** | T1 | solo toca `operation-analytics.ts` y su test | A, C |
| **C: despliegue y doc** | T8 → T9 | `tests/house-bots-deploy.test.ts` (T9) lee los archivos de T8 | A, B |

El grupo C no importa código del grupo A: usa los nombres de variables, eventos y el script `npm run house-bots` tal como los fija la spec técnica (§5, §6 y §10). Si A cambia alguno de esos nombres, tiene que actualizar la spec y avisar a C.

Reglas para todas las tareas:
- No tocar `src/cloud/lol-creation.ts`, `src/cloud/lol-resolution.ts`, `src/cloud/plot/twitch.ts`, `src/markets/byte-provider.ts`, `src/markets/solana-provider.ts` ni `.github/workflows/`.
- Prohibido `npm run test:live`, cualquier red real (devnet, producción) y los secretos.
- Al terminar cada tarea, correr `npm run typecheck && npm run lint` además de su verificación.

---

## T1 · Excluir wallets de bots de `bet_placed`
- **Grupo:** B. **Depende de:** nada.
- **Archivos:** `src/cloud/plot/operation-analytics.ts`, `tests/analytics.test.ts`.
- **Estado que escribe:** ninguno persistente. Lee la variable `PLOT_HOUSE_BOT_WALLETS`.
- **CA:** CA-18.
- **Leer:** spec técnica §2, "`src/cloud/plot/operation-analytics.ts`", y §8.
- **Qué hacer:**
  1. Exportar `houseBotWallets(env=process.env)`: separa por comas, hace trim, descarta vacíos y lo que `new PublicKey(x)` rechaza, y devuelve un `Set`.
  2. Agregar el quinto parámetro `excludedWallets=houseBotWallets()` a `operationReporter`. En `intent()`, la primera línea sale si `actor.wallet` está en el set, antes de cualquier `query`.
  3. Tests nuevos, sin base: `house bot wallets are not reported as bets`, con un `sponsorPool` falso cuyo `query` falla el test si se llama y un analytics grabador, y `house bot wallets ignore entries that are not public keys`. Verificar también que una wallet fuera del set sigue consultando, igual que hoy.
- **Verificación:** `bash scripts/with-postgres.sh npx tsx --test tests/analytics.test.ts`

## T2 · Plan puro: selección, opción, monto y clave
- **Grupo:** A. **Depende de:** nada. **Crea la interfaz** `BotId`, `PlannedBet`, `PlanSkip`, `PlanSettings`, `planBets`, `betFlip` e `idempotencyKey`, que usan T4, T5 y T7.
- **Archivos:** `src/house-bots/plan.ts`, `tests/house-bots-plan.test.ts`.
- **Estado que escribe:** ninguno (es una función pura).
- **CA:** CA-7, CA-8 (parte del plan), CA-11, CA-12 (parte del plan), CA-13 (la clave).
- **Leer:** spec técnica §2, "`plan.ts`"; spec funcional CA-7, CA-8, CA-11 y CA-12; DD, decisiones 1 a 4 y 9.
- **Qué hacer:** implementar según §2. Importar solo de `src/markets/byte/program.ts` y `src/twitch-stream.ts`. Los tests construyen entradas de feed a mano, con la forma de la research §2:
  - `selects LoL Byte markets of operator and streamer and ignores the rest`: entran `operatorManaged` true y false; quedan afuera PLOT, otro `gameId`, `twitchStatus` o `chainStatus` que no sean `open`, `venue` null, 1 o 3 opciones, `optionIndex` null y una entrada basura;
  - `skips markets inside the close margin and clamps the margin to 16 s`: el clamp lo aplica quien llama, así que se prueba con `closeMarginMs` en el borde;
  - `puts the two bots on opposite options, the same for any feed order`;
  - `alternates which bot takes the lower option across markets`: 64 identidades aleatorias dan los dos valores de `flip`;
  - `bets minBet by default or the configured amount, and skips out-of-limit markets`: debajo de min, arriba de max y sin lugar en el pozo;
  - `derives the idempotency key from the market and the wallet`: formato y largo ≤ 128.
- **Verificación:** `bash scripts/with-postgres.sh npx tsx --test tests/house-bots-plan.test.ts`

## T3 · `PlotSession`: login, re-login y llamadas como valores
- **Grupo:** A. **Depende de:** nada en código; va antes de T4. **Crea la interfaz** `PlotSession`, `ApiResult`, `ApiFailure`, `ManagedIntent`, `IntentState`, `Submission` y `PreparePlaceBet`, y la fixture `tests/fixtures/house-bots.ts`.
- **Archivos:** `src/house-bots/client.ts`, `tests/fixtures/house-bots.ts`, `tests/house-bots-client.test.ts`.
- **Estado que escribe:** el token, en memoria, dentro de `PlotSession`.
- **CA:** CA-4, CA-5, CA-16 (parte del cliente).
- **Leer:** spec técnica §2, "`client.ts`", y §4; research §1 (formatos de challenge y verify) y §4 (rutas).
- **Qué hacer:**
  - Implementar según §2, con `tweetnacl` para firmar.
  - En la fixture, `fakePlotApi(options)` devuelve `{fetch, calls, state}`: un `fetch` falso que atiende `/api/auth/challenge` y `/api/auth/verify` (verifica la firma con `nacl.sign.detached.verify` y emite tokens), `/api/plot/v1/config`, `/api/plot/v1/markets` y las rutas de managed-intents, con respuestas programables por ruta (status, cuerpo, una lista de respuestas en orden), un modo "caído" que lanza `TypeError('fetch failed')` y la posibilidad de invalidar tokens para forzar 401.
  - Exportar también `feedMarket(overrides)`, que arma un mercado elegible válido.
  - Tests:
    - `signs in with the wallet and sends the token as a bearer`;
    - `signs in again once after a 401 and gives up after a second one`: exactamente 2 logins y 2 intentos, y después `ApiFailure`;
    - `returns network and 5xx failures as values`: nunca lanza.
- **Verificación:** `bash scripts/with-postgres.sh npx tsx --test tests/house-bots-client.test.ts`

## T4 · `placeBet`: una apuesta de punta a punta
- **Grupo:** A. **Depende de:** T2 y T3. **Crea la interfaz** `placeBet`, `BetOutcome`, `BetFailure`, `TERMINAL_FAILURES` y `BotRpc`. Extiende `tests/fixtures/house-bots.ts` con `fakeBotRpc(options)` (genesis, blockhash, `confirmTransaction` con `err` programable o que lance, saldo de SOL y de USDC por wallet).
- **Archivos:** `src/house-bots/bet.ts`, `tests/fixtures/house-bots.ts`, `tests/house-bots-bet.test.ts`.
- **Estado que escribe:** intents en el servidor (en los tests, el API falso).
- **CA:** CA-8 (re-chequeo), CA-9, CA-10, CA-12 (rechazo del servidor), CA-13, CA-14 (mapeo), CA-15 (saldos), CA-16 (en la apuesta).
- **Leer:** spec técnica §2, "`bet.ts`" (pasos 1 a 9), y §4; DD, decisiones 5 a 7, 11 y 12; patrón "Firma y confirmación" del DD.
- **Qué hacer:**
  - Implementar los pasos de §2. Para la instrucción falsa del prepare, usar `buildPlaceBetToken` de `src/markets/byte/program.ts`, que es real, y `toInstruction` como en `tests/byte-bet-intents.test.ts:24-25`.
  - Tests:
    - `places a bet through prepare, sign, broadcast, confirm and submit`: verifica el `Idempotency-Key`, el body, que la tx del broadcast tenga fee payer = bot, una sola instrucción idéntica y `verifySignatures()`;
    - `refuses to sign an instruction that is not the requested bet`: otro programa, otra opción, otro monto, otro discriminador y un firmante extra, sin llamar al broadcast;
    - `does not bet twice after a restart`: con `submitted`, `already_placed` sin broadcast; con `prepared` y un reconcile que lo pasa a `submitted`, `already_placed`; con `prepared` y un reconcile que lo deja `prepared`, firma; con `failed`, `intent_failed`;
    - `checks USDC and SOL before preparing`: sin llamar al prepare;
    - `returns closing when the margin runs out before the prepare`;
    - `maps API and RPC failures to their reason`: una fila por cada línea de la tabla §4.
- **Verificación:** `bash scripts/with-postgres.sh npx tsx --test tests/house-bots-bet.test.ts`

## T5 · Runner: guard, tick, `Reporter` y bucle
- **Grupo:** A. **Depende de:** T2, T3 y T4. **Crea la interfaz** `HouseBotsDeps`, `HouseBotsSettings`, `LogLine`, `Reporter`, `guard`, `tick` y `runHouseBots`, que usan T6 y T7.
- **Archivos:** `src/house-bots/run.ts`, `tests/house-bots-run.test.ts`.
- **Estado que escribe:** la memoria del `Reporter` (keys logueadas y pares cerrados).
- **CA:** CA-3 (logs), CA-6, CA-14 (una vez por causa, sin reintentos terminales), CA-15 (el otro bot sigue), CA-16, CA-17 (guard).
- **Leer:** spec técnica §1, §2 ("`run.ts`") y §6; spec funcional CA-6 y CA-14 a CA-17.
- **Qué hacer:**
  - Implementar según §2, con `now` y `sleep` inyectados.
  - Tests, con `fakePlotApi` y `fakeBotRpc`:
    - `refuses to run outside devnet, before signing in`: `network:'mainnet-beta'` y genesis distinto, sin llamadas a `/api/auth/*`;
    - `logs each cause once per bot and market and forgets markets that leave the feed`: 3 ticks con la misma falla dan 1 línea, y al salir y volver el mercado se loguea de nuevo;
    - `does not retry terminal failures while the market stays in the feed`: 1 prepare en 3 ticks; un transitorio sí reintenta;
    - `keeps betting with the funded bot while the other one has no funds`;
    - `skips the tick when the API or the RPC is down and keeps running`: una sola línea `house_bots_unavailable` por corte, y se vuelve a loguear después de recuperarse;
    - `waits the poll interval between ticks, never less than 15 s, and never overlaps`: un `sleep` falso registra los ms y un tick lento no se superpone;
    - `never logs secrets`: junta todas las líneas de los escenarios anteriores y verifica que no aparezcan el secretKey (JSON, base58 y base64), los tokens del API falso, los `message` del challenge ni las tx del broadcast.
- **Verificación:** `bash scripts/with-postgres.sh npx tsx --test tests/house-bots-run.test.ts`

## T6 · Entry `main.ts`, config y script npm
- **Grupo:** A. **Depende de:** T5.
- **Archivos:** `src/house-bots/main.ts`, `tests/house-bots-main.test.ts`, `package.json` (solo agregar `"house-bots": "tsx src/house-bots/main.ts"` a `scripts`).
- **Estado que escribe:** ninguno. Lee los archivos de keypair.
- **CA:** CA-1, CA-2, CA-3 (no escribe archivos), CA-17 (código de salida).
- **Leer:** spec técnica §2 ("`main.ts`"), §5 y §6; DD, decisiones 13, 14 y 20; patrón "Keypair desde archivo" del DD.
- **Qué hacer:**
  - Implementar según §2. Los clamps de `POLL` (≥ 15) y `CLOSE_MARGIN` (≥ 16) van en `loadConfig`.
  - Tests, con keypairs en un `mkdtemp` temporal:
    - `loads two distinct chmod 600 keypairs and logs only public data`;
    - `rejects bad configuration naming the variable and never the content`: falta variable, archivo inexistente, JSON roto con un contenido centinela que no puede aparecer en el log, modo 644, misma wallet, `http://` público, entero inválido; siempre 78 y ninguna llamada a `fetch`;
    - `exits 78 when refused and 0 when stopped by a signal`, con `overrides.fetch` y `overrides.rpc`;
    - `the process never writes files`: lee `src/house-bots/*.ts` y falla si aparece `writeFile`, `appendFile`, `createWriteStream`, `mkdir` o `rm(`.
- **Verificación:** `bash scripts/with-postgres.sh npx tsx --test tests/house-bots-main.test.ts && npm run typecheck && npm run lint && npm run build`

## T7 · E2E contra `cloudApp` real (demo de la PR)
- **Grupo:** A. **Depende de:** T5 (`tick`, `Reporter`, `HouseBotsDeps`) y T3 (`PlotSession`).
- **Archivos:** `tests/house-bots.e2e.ts`.
- **Estado que escribe:** `plot_managed_intents` en la base de test.
- **CA:** CA-19 (y el contrato real de CA-4, CA-9, CA-11 y CA-13).
- **Leer:** spec funcional CA-19; DD, decisión 19 y patrón "Harness de cloudApp con Byte falso"; `tests/byte-bet-intents.test.ts:28-120` (harness) y `tests/market-feed.e2e.ts` (Playwright sin página, `test.skip(!testDatabaseUrl)`).
- **Qué hacer:**
  1. Copiar el harness (no modificar `tests/byte-bet-intents.test.ts`).
  2. Insertar un mercado `provider_id='byte-usdc-devnet'`, `game_id='21779'` y `operator_managed=false` (mercado de streamer, DQ1). Si `game_id` tiene FK, insertar la fila en `plot_private.games`.
  3. Crearlo con `byte.lifecycle.create` y escribir su vista con `marketViewRefresher`, como `market-feed.e2e.ts` y `tests/byte-market-views.test.ts`.
  4. Fondear las dos wallets: USDC en `fixture.state.balances[associatedTokenAddress(wallet)]` y SOL según `getBalance` en `tests/fixtures/byte-transport.ts:318-340`.
  5. Correr `tick` con `new PlotSession({api:'http://127.0.0.1:<port>',keypair})` ×2 y `rpc` = la conexión del harness.
  6. Verificar en la base 2 intents `submitted` o `confirmed`, uno por wallet, con opciones distintas (`decodePlaceBetToken`).
  7. Correr un segundo `tick` con sesiones y `Reporter` nuevos: la cuenta de intents no cambia y los dos resultados son `already_placed`.
  8. El test se llama `house bots place opposite bets once through the real API`.
- **Verificación:** `bash scripts/with-postgres.sh npx playwright test tests/house-bots.e2e.ts`

## T8 · Unit de systemd y ejemplo de env
- **Grupo:** C. **Depende de:** nada en código (usa los nombres de la spec técnica, §5 y §10).
- **Archivos:** `deploy/house-bots/plot-house-bots.service`, `deploy/house-bots/env.example`.
- **Estado que escribe:** ninguno en el repo; en PVE, la unit instalada (paso manual).
- **CA:** CA-20.
- **Leer:** spec técnica §5, §7 y §9; DD, decisiones 16 y 17.
- **Qué hacer:**
  - Unit de usuario con `Description=Plot house bots (devnet)`, `Type=simple`, `WorkingDirectory=%h/plot-house-bots`, `EnvironmentFile=%h/.config/plot-house-bots/env`, `Environment=PATH=%h/.local/bin:/usr/local/bin:/usr/bin:/bin`, `ExecStart=%h/plot-house-bots/node_modules/.bin/tsx src/house-bots/main.ts`, `Restart=on-failure`, `RestartSec=30`, `RestartPreventExitStatus=78`, `TimeoutStopSec=60` y `[Install] WantedBy=default.target`. Sin `tailscale` ni puertos.
  - `env.example` lista las 8 variables de bots de §5. Las obligatorias van con valores de ejemplo (`HOUSE_BOTS_API_URL=https://plot.cash`, `HOUSE_BOTS_RPC_URL=https://api.devnet.solana.com`, rutas `/home/meeting/.config/plot-house-bots/house-bot-a.json` y `-b.json`) y las opcionales comentadas con su valor por defecto. Ningún secreto.
- **Verificación:** la de T9. Si está disponible, también `systemd-analyze --user verify deploy/house-bots/plot-house-bots.service` (informativo: puede quejarse de que falta `%h/plot-house-bots`).

## T9 · Doc `docs/house-bots.md` y test de despliegue
- **Grupo:** C. **Depende de:** T8.
- **Archivos:** `docs/house-bots.md`, `tests/house-bots-deploy.test.ts`.
- **Estado que escribe:** ninguno.
- **CA:** CA-20.
- **Leer:** spec funcional CA-20 y "Fuera de alcance"; spec técnica §5, §6, §7 y §9; DD, DQ1 resuelta y decisión 18.
- **Qué hacer:**
  - La doc es corta y tiene estas secciones:
    - qué hace y por qué;
    - qué mercados toma (operador y streamer, con el aviso de comisión y resolución manual de DQ1);
    - crear keypairs (`solana-keygen`, `chmod 600`);
    - fondear en devnet (SOL y USDC devnet de Circle, `faucet.circle.com`; cuánto alcanza: 0,4 USDC por tanda de 4 mercados y bot);
    - correr a mano (`npm run house-bots` con las variables);
    - desplegar en PVE como `meeting` (los pasos de §9, sin OVH);
    - operar: los eventos de §6, `journalctl --user -u plot-house-bots`, qué hacer con `insufficient_*` y con `house_bots_refused`;
    - analytics: `PLOT_HOUSE_BOT_WALLETS`, que hoy no afecta a Byte.
  - Tests:
    - `the unit never restarts a refusal and reads its env from the user config`: verifica las directivas de T8 y la ausencia de `tailscale`;
    - `the doc covers every variable of the env example and the manual steps`: cada `KEY` de `env.example` (con o sin `#`) es una de las 8 de §5 y aparece en la doc; la doc menciona `PLOT_HOUSE_BOT_WALLETS`, `enable-linger`, `systemctl --user enable --now plot-house-bots`, `journalctl --user -u plot-house-bots` y `faucet.circle.com`; y `env.example` no tiene arrays de bytes (`/\[\s*\d+\s*,/`).
- **Verificación:** `bash scripts/with-postgres.sh npx tsx --test tests/house-bots-deploy.test.ts`

---

## Cierre (coordinador)
1. `npm run typecheck && npm run lint && npm run build`
2. `bash scripts/with-postgres.sh npm test`
3. `bash scripts/with-postgres.sh npx playwright test`
4. Abrir la PR con `Closes #155`, los pasos manuales de la spec técnica §9 copiados textuales y la tabla CA → test. **No encolar:** es riesgo alto y tiene pasos manuales, así que queda en `agent:review` para el dueño.

## Tabla CA → test → tarea
| CA | Test (archivo › nombre) | Tarea |
|---|---|---|
| CA-1 | `tests/house-bots-main.test.ts` › loads two distinct chmod 600 keypairs and logs only public data | T6 |
| CA-2 | `tests/house-bots-main.test.ts` › rejects bad configuration naming the variable and never the content | T6 |
| CA-3 | `tests/house-bots-run.test.ts` › never logs secrets; `tests/house-bots-main.test.ts` › the process never writes files | T5, T6 |
| CA-4 | `tests/house-bots-client.test.ts` › signs in with the wallet and sends the token as a bearer; e2e | T3, T7 |
| CA-5 | `tests/house-bots-client.test.ts` › signs in again once after a 401 and gives up after a second one | T3 |
| CA-6 | `tests/house-bots-run.test.ts` › waits the poll interval between ticks, never less than 15 s, and never overlaps | T5 |
| CA-7 | `tests/house-bots-plan.test.ts` › selects LoL Byte markets of operator and streamer and ignores the rest | T2 |
| CA-8 | `tests/house-bots-plan.test.ts` › skips markets inside the close margin…; `tests/house-bots-bet.test.ts` › returns closing when the margin runs out before the prepare | T2, T4 |
| CA-9 | `tests/house-bots-bet.test.ts` › places a bet through prepare, sign, broadcast, confirm and submit | T4 |
| CA-10 | `tests/house-bots-bet.test.ts` › refuses to sign an instruction that is not the requested bet | T4 |
| CA-11 | `tests/house-bots-plan.test.ts` › puts the two bots on opposite options…; alternates which bot takes the lower option across markets | T2 |
| CA-12 | `tests/house-bots-plan.test.ts` › bets minBet by default or the configured amount…; `tests/house-bots-bet.test.ts` › maps API and RPC failures to their reason | T2, T4 |
| CA-13 | `tests/house-bots-plan.test.ts` › derives the idempotency key…; `tests/house-bots-bet.test.ts` › does not bet twice after a restart | T2, T4 |
| CA-14 | `tests/house-bots-bet.test.ts` › maps API and RPC failures…; `tests/house-bots-run.test.ts` › logs each cause once…; does not retry terminal failures… | T4, T5 |
| CA-15 | `tests/house-bots-bet.test.ts` › checks USDC and SOL before preparing; `tests/house-bots-run.test.ts` › keeps betting with the funded bot… | T4, T5 |
| CA-16 | `tests/house-bots-client.test.ts` › returns network and 5xx failures as values; `tests/house-bots-run.test.ts` › skips the tick when the API or the RPC is down… | T3, T5 |
| CA-17 | `tests/house-bots-run.test.ts` › refuses to run outside devnet, before signing in; `tests/house-bots-main.test.ts` › exits 78 when refused and 0 when stopped by a signal | T5, T6 |
| CA-18 | `tests/analytics.test.ts` › house bot wallets are not reported as bets; house bot wallets ignore entries that are not public keys | T1 |
| CA-19 | `tests/house-bots.e2e.ts` › house bots place opposite bets once through the real API | T7 |
| CA-20 | `tests/house-bots-deploy.test.ts` › the unit never restarts a refusal…; the doc covers every variable of the env example and the manual steps | T8, T9 |
