---
date: 2026-12-07
git_commit: 71996e6
branch: agent/issue-155-dos-bots-de-la-casa-que-apuesten-por-api-gl6x
repository: plotcash/twitch-predict
topic: login por wallet, feed, managed-intents Byte, analytics y procesos
type: research
tags: [byte, auth, managed-intents, analytics, deploy]
status: complete
---
# Research part A+B (estado actual, sin recomendaciones)

## 1. Login por wallet y sesión

Rutas: `src/cloud/app.ts:146-147`. Ambas pasan por el limitador `auth` (120 req/min, in-process, ventana por minuto): `src/cloud/app.ts:130-135`, `src/cloud/request-limits.ts:8-9`. Al pasarse responde 429 con `Retry-After` y `{error:'Too many requests. Try again in a minute.'}`.

### POST /api/auth/challenge
- Request (zod, `app.ts:146`): `{"address":"<base58, 32-44 chars>"}`. Header `Authorization: Bearer` opcional (cuenta preferida).
- Response (`src/auth.ts:19-28`): `{"challengeId":"<64 hex>","message":"<texto SIWS>","expiresAt":"<ISO>"}`. TTL del challenge: 5 min (`src/auth.ts:7`).
- Mensaje (`src/auth.ts:25`), sin chainId, solo ASCII:
  `{host} wants you to sign in with your Solana account:\n{wallet}\n\nIniciar sesion en Prediction Mirror.\n\nURI: {origin}\nVersion: 1\nNonce: {24 hex}\nIssued At: {ISO}\nExpiration Time: {ISO}`
- `origin` sale de `activeOrigin()` (`app.ts:51-57`): el header `Origin` si está en `config.origins`, si no `config.origin` (también hay mapeo por host; `tests/cloud.test.ts:67` verifica que `x-forwarded-host` no lo cambia). Los challenges se guardan en `plot_private.auth_challenges` (`src/cloud/auth.ts:7-13`).

### POST /api/auth/verify
- Request (`app.ts:147`): `{"challengeId":"<64 hex>","signature":"<base64, max 128>"}`.
- Firma: ed25519 sobre los bytes UTF-8 de `message`, 64 bytes, codificados en base64 (`src/auth.ts:30-35`).
- Response: `{token:string(64 hex), account:AccountProfile, created:boolean}` (`src/cloud/accounts.ts:63-76`). `AccountProfile` en `src/identity.ts:3`: `{id,name,wallet,twitch,google,isStreamer,streamerChannels,hasChannelMarketHistory?}`.
- El token viaja como `Authorization: Bearer <token>` (`app.ts:92`). No hay cookie para wallet. En la BD solo se guarda el hash (`accounts.ts:63-76`).
- Errores: `route()` (`app.ts:94`) devuelve 400 `{error:<message>}` (p. ej. "La firma venció. Volvé a conectar Phantom." si el challenge falta o venció, "La firma de Phantom no es válida"), 400 `{error:'Invalid data'}` si falla zod, y 401 si es `SessionError`. El challenge se consume una sola vez.

### Duración y vencimiento de la sesión
- `src/cloud/session-policy.ts:2-15`: inactividad 720 h (30 días, `PLOT_SESSION_IDLE_HOURS`) y máximo absoluto 2160 h (90 días, `PLOT_SESSION_MAX_HOURS`). `touchMs=min(1h, idle/2)`. Hay documentación en `docs/account-sessions.md` (la cita el código; no la leí).
- `Accounts.me` (`accounts.ts:29-39`) solo acepta sesiones dentro de ambos límites. Sesión vencida o inexistente: `SessionError('Invalid session. Sign in again.')`; sin token: `SessionError('Sign in to continue.')`. HTTP 401 en `route()` (`app.ts:94`) y en `/api/plot/v1/account` (`provider-router.ts:39`, `{error:'Account unavailable'}` o 503).
- `POST /api/account/logout` borra la sesión (`accounts.ts:~50`); lo ejercita `tests/cloud.test.ts:72-73`.

### Clientes existentes que hacen este login con keypair
- `scripts/bombadil-session.ts:5-11`: challenge, firma con `testWallet()` (`tests/fixtures/phantom.ts:6`, `generateKeyPairSync('ed25519')`), verify, y guarda el token.
- `scripts/plot-devnet-e2e.mjs:45` (función `login(wallet)`): arma una clave PKCS8 DER a partir de `wallet.secretKey.subarray(0,32)` (prefijo `302e020100300506032b657004220420`), firma con `crypto.sign(null, msg, key)` y la pasa a base64. Es el único ejemplo con un `Keypair` de `@solana/web3.js`.
- Variantes de UI: `src/ui/lib/phantom-sign-in.ts`, `src/ui/lib/phantom-mobile.ts`. `scripts/plot-live-login.ts` existe (no leído). No hay cliente que use un keypair desde archivo para sesión.

## 2. Feed público

`GET /api/plot/v1/config` y `GET /api/plot/v1/markets` están en `providerRouter` (`src/cloud/provider-router.ts:29,43`), montado en `app.ts:136`. `plotRouter` (`src/cloud/plot/router.ts:73,92`) tiene un handler paralelo más viejo, sin `providerId`.

### /config (`provider-router.ts:29`)
Sin auth. `Cache-Control: public, max-age=300` (`config-cache.ts:4`) y sin límite (`app.ts:131` exime los GET que terminan en `/config`). Cuerpo: `{...plot.config, current:{id,asset}}`, con `ProviderConfig = {id,network,asset:{id,symbol,decimals},execution:'solana'|'server'|'handoff',program?,mint?,handoffOrigins?,current?}` (`src/markets/provider.ts:6,8`). Notar que `plot` es el provider PLOT (`provider-router.ts:15-16`). `current` es el provider de creación (el Byte, si es el configurado).
- Byte (`src/markets/byte-provider.ts:291`, `byte/program.ts:7-9`): `{id:'byte-usdc-devnet', network:'devnet', asset:{id:'4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU', symbol:'USDC', decimals:6}, execution:'solana', program:'24Vpfc8vEZtTnC9yLmbBHx13PyV8aEHVYBF5YE4BgRYK', mint:<igual que asset.id>}`.
- PLOT: `{id:'solana-devnet', network:env.PLOT_TEST_NETWORK??'devnet', asset:{symbol:'PLOT',decimals:0}...}` (`src/markets/solana-provider.ts:121`).
- Entonces, el provider USDC/Byte se identifica por `providerId==='byte-usdc-devnet'` (o `asset.symbol==='USDC'`) y la red por `network` (hoy `'devnet'`). `/api/health` devuelve `network:'devnet'` fijo (`app.ts:~125`).

### /markets (`provider-router.ts:20-28,43`, `src/markets/read.ts:11-45`)
- Sin auth, sin paginación. Query opcional: `plotBroadcaster=<dígitos>` o `ids=b:p,b:p` (máx 100, excluyentes, 400 si no valida). Cuerpo `{"markets":[...]}`. Máx 100 filas. El feed por defecto trae solo mercados con vista guardada y los no liquidados o liquidados hace menos de 2 h (`read.ts:13`).
- Caché en memoria de 1 s por clave (`provider-router.ts:18`). Rate limit: `public`, 1200 req/min global, no por IP (`request-limits.ts:9`). Errores: 400 `{error:'Markets unavailable'}` por zod, 503 el resto.
- Forma de cada mercado (`read.ts:46`):
```
{id:"<broadcaster>:<prediction>", broadcasterId, broadcasterLogin|null, broadcasterName|null, predictionId,
 operatorManaged:boolean, providerId:string, asset:{id,symbol,decimals}|null, marketIdentity:string, title,
 gameId|null, gameName|null,
 options:[{id:"0"|"1", label|null, stake:string|null, optionIndex:number|null}],
 twitchStatus:"open"|"locked"|"resolved"|"canceled", winnerId|null, match:object|null,
 chainStatus:"open"|"locked"|"resolved"|"canceled"|null, streamerBps|null, treasuryBps|null, streamerFee|null, treasuryFee|null,
 venue:{by:"Byte",account,minBet,maxBet,maxPool}|null,
 incentives:{canAdd,backedOutcomeId,options:[{outcomeId,amount,backers,goal?}]}|null,
 closesAt:"<ISO>", timeoutAt:"<ISO>"}
```
- `chainStatus`, `options[].stake` y `venue` son `null` si no hay vista guardada o no coincide con las opciones del mercado (`read.ts:36-40`). `venue` solo existe para Byte (`MarketView.venue`, `provider.ts:28-30`). Los importes son strings en unidades base (USDC con 6 decimales).
- Límites de apuesta: `minBet` = `BYTE_MIN_BET` = `100000` (0,1 USDC) (`byte/program.ts:12`); `maxBet` y `maxPool` vienen de la config de Byte (`partner-client.ts:47,81-84`, `usdcMaxBet`/`usdcMaxPool`). Los aplica `byte/bet-builder.ts:46-48` (`ProviderError` 422 `above_max`). No encontrado: valores concretos de `maxBet`/`maxPool` (los da el partner en runtime).
- La vista se escribe en `plot_market_views` por el worker (`marketViewRefresher`, `worker.ts:38`), el feed nunca lee de la red.

## 3. Creación y cierre de mercados Byte

### Creación (`src/cloud/lol-creation.ts`, `create-market.ts`, `plot/twitch.ts`)
- `LolCreation` recibe `providerId`; el worker pasa `providers.current.config.id` (`worker.ts:33`), el router del operador también (`lol-operator-router.ts:21`). Solo se activa con `PLOT_LOL_CREATION_ENABLED==='true'` en el worker.
- Flujo (`lol-creation.ts:240-281`): dentro de una transacción con advisory lock, para cada plantilla (win/kills/deaths/assists) llama `registerMarket` (si hay un streamer con wallet) o `registerOperatorMarket` (wallet de operador, `operator_managed=true`), e inserta en `lol_market_resolution`. Responde `{status:'pending_chain',marketIds}`.
- `reserveMarket` (`create-market.ts:33-48`): `prediction='plot-'+sha256(JSON([owner.id,intentId]))`; outcomes `["0","1"]`; labels = opciones; `closes_at=now+durationSeconds` (60-1800 en LoL, 30-86400 en el schema general); `timeout_at=close+24 h`; `backedOutcome` opcional. Se inserta en `plot_twitch_markets` con `provider_id` y phase `open` (`TwitchProjection.register`, `twitch.ts:12-33`); es idempotente (ON CONFLICT con mismos campos, si no "Market conflict").
- En esta etapa no hay llamada a Byte: `provider_market_id` queda NULL. Lo crea el reconciliador: `reconcileTwitchMarket` (`twitch.ts:93-100`), si `chain.exists` es falso, hace `claim` + `chain.create` (si `phase==='open'` y `close>now+15 s` y `timeout>close`). `byteLifecycle.create` (`src/markets/byte/lifecycle.ts:82-132`) exige título y dos labels (409), ventana 60 s - 604800 s (422), llama `partner.config()` y luego `partner.create({title,options,windowSecs,currency:'usdc',incentiveWallet?},{idempotencyKey:sha256(namespace,broadcaster,prediction)[:32]})`, verifica on-chain (`assertUsdcMarket`) y guarda `provider_market_id`. Fallos: alertas `create_failed|create_ambiguous|create_mismatch`; un rechazo reintenta tras 120 s.
- Estados: Plot guarda `phase` open/locked/resolved/canceled. El `chainStatus` de Byte sale de `bytePhase` (`lifecycle.ts:43-48`): `resolved`, `invalid`→`canceled`, y `nowMs<closeMs`→`open`, si no `locked` (Plot deja de aceptar apuestas al cierre aunque la ventana de Byte siga).
- Si no se creó y pasó `closes_at+60 s` (`NEVER_CREATED_GRACE_MS`), `settleMarket('never_created')` lo deja `canceled` con `chain_settled_at` y `payouts_settled_at` (`twitch.ts:83-91,96`).

### Cierre/cancelación (`twitch.ts:93-123`)
- Si el estado en cadena es resolved/canceled: sincroniza `phase='canceled', source='chain'` si era open/locked y llama `settleMarket` (`twitch.ts:104-109`).
- Si no, `closedEmpty = state.pool===0n && now>=closes_at` (`:113`) y `oneSided = state.phase==='locked' && state.sides===1` (`:116`); con `closedEmpty||oneSided||now>=timeout_at||m.phase==='canceled'` hace `cancel`; si no, `lock` (open y `now>=closes_at` o Twitch ya lo bloqueó) o `resolve` (locked, phase resolved con winner y pasado el cierre). Para Byte, `state.pool` es `market.total` y `sides` son los pools >0 (`lifecycle.ts:134-138`); `cancel` llama `partner.invalidate(pm,'plot_canceled')` (`lifecycle.ts:147`). `claim`/`send` serializan por `plot_chain_commands` (PK) entre API y worker.
- `lol-resolution.ts` (resolución por datos de partida) no lo leí en detalle.

## Testing patterns
- Runner: `npm test` = `tsx --test tests/*.test.ts` (`package.json:14`); con BD: `bash scripts/with-postgres.sh npm test`. E2E: Playwright (`tests/*.e2e.ts`).
- Tests con BD usan `withDatabase`/`sqlOptions` (`tests/fixtures/database.ts`) y levantan `cloudApp(db,env,providers,{requestLimits})` en puerto 0 con `fetch` real (`tests/market-feed-http.test.ts:21-30`, `tests/request-limits.test.ts:60-70`, `tests/cloud.test.ts:64-73`). Proveedores falsos: `fixtureProvider({...})` (`tests/fixtures/provider.ts`) y `MarketProviders`.
- Feed: se insertan filas en `plot_twitch_markets` y `plot_market_views` a mano (`market-feed-http.test.ts:32-42`) y se verifican 400/200 según la query y que no haya lecturas de red.
- Auth: `tests/cloud.test.ts:67` (challenge, host), `tests/request-limits.test.ts:50-70` (429 con `Retry-After`, ignora mayúsculas), `tests/auth.e2e.ts` (e2e con `tests/fixtures/phantom.ts`).
- Ciclo de vida Byte: `tests/byte-lifecycle.test.ts` (arnés `harness` con `byteFixture` = `fetch` y `connection` falsos de `tests/fixtures/byte-transport.ts`, reloj manual, `reconcileTwitchMarket`). El caso `invalidate (canceled, empty, one side, timeout)` (`:353-380`) cubre `closedEmpty`/`oneSided`. Otros: `tests/plot-chain-create.test.ts:27`, `tests/plot-postgres.test.ts:62`, `tests/lol-creation.test.ts`, `tests/byte-market-views.test.ts`.

## Research Methodology
Tres `rstack:factory-researcher` en paralelo (A+B, C, D) sobre las preguntas de `01-research-questions-house-bots.md`; lectura de código, sin ejecutar nada. El coordinador verificó a mano `operation-analytics.ts`, `analytics.ts`, `bet-builder.ts` y el cableado de `operationReporter`. CodeGraph no está instalado en esta máquina.

## 4. Flujo managed-intents de Byte (prepare → broadcast → submit)

Rutas en `src/cloud/provider-router.ts:81-87`, todas por `invoke` (`:50-60`): exigen `Authorization: Bearer`, wallet verificada de la sesión y header `Idempotency-Key` (1-128 chars). También `GET …/:id`, `…/reconcile`, `…/recover`.

### Prepare — `POST /api/plot/v1/providers/:providerId/managed-intents`
- Body (`src/markets/byte/bet-builder.ts:14-16`, `strict`): `{wallet, operation:'place_prediction', parameters:{marketIdentity:<64 hex>, option:int 0..5, amount:<u64 string >0>, sequence:<u64 string>}}`.
- `wallet` ≠ wallet de la sesión → 403 `Wallet mismatch` (`byte-provider.ts:342`); cuenta de streamer → 403 (`:343`).
- `marketIdentity` = `twitchMarketHash(broadcaster,prediction)` (`bet-builder.ts:38`); el feed lo expone como `marketIdentity`.
- Validaciones (`bet-builder.ts:30-63`): mercado `phase='open'`, `closes_at>now()+15s`, `provider_market_id` no nulo, y Byte `open` con `closeMs>now+15s`; si no 409 `market_closed`. Límites: 422 `below_min` (`BYTE_MIN_BET=100000`), `above_max` (`config.maxBet`), `pool_full` (`maxPool-total`), `Invalid option`. Byte caído 503; config mismatch 503 `Byte bets are paused.`
- Una opción por wallet y mercado: otra opción → 409 `option_conflict`. `sequence` debe ser igual a la cantidad de apuestas `submitted|confirmed` de esa wallet en ese mercado y la cuenta bet PDA no debe existir; si no 409 `stale_sequence` (`bet-builder.ts:51-60`). El cliente no puede leer ese conteo por API pública; para la primera apuesta es `"0"`.
- Prepare no revisa saldo USDC. Si la wallet necesita SOL para rent, el sponsor se lo transfiere en el prepare (`managed-intents.ts:97,175-200`).
- Respuesta `ManagedIntent = {id, instruction:{programId, accounts:[{pubkey,isSigner,isWritable}×9], data:<base64 33 B>}, expiresAt:ISO, status:'prepared'}` (`src/cloud/plot/managed-intents.ts:18,22,169-171`). Sin blockhash. Vence a los 5 min (`:83`).
- Instrucción `PlaceBetToken` (`program.ts:57-61`): discriminador + option u8 + amount u64le + nonce u64le + minWeight u64le; cuentas market, mint, ATA market, ATA bettor, bet PDA, bettor (signer), payer=bettor (signer), Tokenkeg, System.
- Idempotencia (`managed-intents.ts:87-89`): clave `(user_id, idempotency_key)` + sha256 del JSON canónico `{wallet,operation,parameters}`. Mismo hash → mismo intent; hash distinto → `Error('Idempotency conflict')` → 409 genérico `{error:'Operation pending verification or unavailable'}` sin `code` (`provider-router.ts:47-49`). Todo `Error` que no es `ProviderError` sale así; zod 400; `SessionError` 401. `ProviderError` sale con `{error, code?}` y su status.

### Broadcast — `POST …/managed-intents/:id/broadcast` (`byte-provider.ts:220-239`)
- Body `{transaction:<base64 de Transaction legacy firmada, 1-2000 chars>}`.
- Exige: intent `prepared` y no vencido (si no 409 `This bet expired. Nothing was charged.`), firmas válidas, `feePayer===wallet`, exactamente 1 instrucción idéntica a la guardada (programId, data, keys con flags). Si no 422 `The signed transaction does not match the prepared bet.`
- `sendRawTransaction(…, {preflightCommitment:'confirmed'})` → `{signature}`. Preflight fallido (mercado cerrado, pool lleno, saldo) → 422 `code:'preflight_rejected'`, salvo que la firma ya exista. RPC caído → 409 genérico. El intent queda `prepared` tras un rechazo.

### Submit — `POST …/managed-intents/:id/submit`
- Body `{signature}` (64-90 chars). Respuesta `{signature, status:'submitted'|'confirmed'}` o `{signature, status:'failed'}` (`byte-provider.ts:351-353`).
- `managed.submit` (`managed-intents.ts:104-126`) busca la tx (`finalized`, si no `confirmed`), verifica bloque, ventana, firma e instrucción y actualiza. Repetir con la misma firma es idempotente; otra firma → 409 genérico. Intent ajeno/inexistente → 404.
- No hay código específico de "saldo insuficiente" ni de "intent vencido" (este último es 409 sin `code`).

## 5. Firma con keypair en devnet
- Librerías: `@solana/web3.js 1.98.4` (la que usa el script y el server), `@solana/kit ^6.10`, `bs58`, `tweetnacl` (`package.json:41-43`).
- `scripts/byte-devnet-evidence.ts`: keypair desde `BYTE_EVIDENCE_KEYPAIR_FILE` (JSON de 64 bytes, formato `solana-keygen`) con `Keypair.fromSecretKey(Uint8Array.from(JSON.parse(...)))`, sin mostrar el error de parseo (`:412-416`). RPC obligatorio `BYTE_EVIDENCE_RPC_URL`, `new Connection(rpc,'confirmed')`, y compara `getGenesisHash()` con `DEVNET_GENESIS` antes de cualquier POST (`:88,410-439`). Inyecta dobles por tipos `EvidencePartner`/`EvidenceConnection`.
- Firma (`:107-114`): `getLatestBlockhash('confirmed')` → `new Transaction({feePayer, blockhash, lastValidBlockHeight}).add(ix)` → `tx.sign(kp)` → `serialize()`. Ese formato es el que acepta `broadcast` (`Transaction.from` + `verifySignatures`).
- Saldos: USDC con `getParsedTokenAccountsByOwner(owner,{mint})` (`:98-105`; `usdcBalanceUnits` en `src/cloud/plot/onramp.ts:24-27`); SOL con `getBalance`. Mint USDC devnet `4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU` (`program.ts:9`).
- Login con `Keypair`: `scripts/plot-devnet-e2e.mjs:45` firma con `crypto.sign` y PKCS8; con `tweetnacl` sería `nacl.sign.detached(msg, kp.secretKey)`.

## 6. Analytics de apuestas
- `bet_placed` solo lo emite `operationReporter` (`src/cloud/plot/operation-analytics.ts:41-53`) en `intent.submit|reconcile|recover`; usa `actor.id` como persona y `actor.wallet` solo para buscar el intent. El payload no incluye la wallet.
- **`operationReporter` solo está cableado en el provider PLOT** (`src/markets/solana-provider.ts:9,114`). `createByteUsdcProvider` recibe `analytics` pero solo emite `market_create_ambiguous` y lo pasa a incentivos (`byte-provider.ts:62,373`). Hoy una apuesta Byte no emite `bet_placed`. Además `placedPrediction` exige 25 bytes y la instrucción Byte tiene 33.
- `Analytics` marca `internal:true` si `person` está en `POSTHOG_INTERNAL_ACCOUNTS` (ids de cuenta, `analytics.ts:54,96`); no excluye, solo marca.
- Config por entorno: funciones con `env=process.env` por defecto (`cloudConfig`, `analyticsFromEnv`, `sessionPolicy`, `cloudApp`); `worker.ts` lee flags directo.

## 7. Procesos, empaquetado, despliegue y tests
- Procesos de larga vida: API `src/cloud/server.ts`, worker `src/cloud/worker.ts` (loops con lease, SIGTERM/SIGINT), probe. Scripts de operador one-shot en `scripts/` (tsx). Ninguno es un cliente HTTP de larga vida.
- `scripts/build.ts`: esbuild `packages:'external'` → `dist/cloud/{server,worker,probe}.js`. `Dockerfile` (node 24 slim) con `CMD node dist/cloud/${PLOT_PROCESS:-server}.js`.
- `deploy/`: `plot-deploy.sh` + timer en la VM de producción (`apps-prod`), contenedores fijos `plot-api|plot-worker|plot-web`; env en `/srv/secure/...`. No hay ejemplo de servicio systemd de usuario para un proceso de la app ni docker-compose versionado (vive en Coolify).
- Logger estructurado: no hay; `console.log/error`, `probe.ts` imprime JSON a mano.
- `tsconfig.json` incluye `src, scripts, tests, components, lib`; `lint` = `eslint src components lib tests scripts public/*.js`; `test` = `tsx --test tests/*.test.ts`.

### Testing patterns (C y D)
- `node:test` + `node:assert/strict` con `tsx --test`. `tests/byte-bet-intents.test.ts` cubre prepare/broadcast/submit con conexión falsa y `SendTransactionError` (`:38-60,236-300`). `tests/byte-devnet-evidence.test.ts` inyecta `connection`, `partner`, `io`, `keypair` y simula saldos. Clases con `fetch` inyectado (`BytePartnerClient({key,fetch})`, `Analytics(opts, request)`).

## Code References
`src/auth.ts`, `src/cloud/app.ts:92-147`, `src/cloud/session-policy.ts`, `src/cloud/provider-router.ts:15-87`, `src/markets/read.ts:11-46`, `src/markets/byte-provider.ts`, `src/markets/byte/bet-builder.ts`, `src/markets/byte/program.ts`, `src/cloud/plot/managed-intents.ts`, `src/cloud/plot/twitch.ts:83-123`, `src/cloud/lol-creation.ts:240-281`, `src/cloud/plot/operation-analytics.ts`, `src/cloud/analytics.ts:31-96`, `src/markets/solana-provider.ts:114`, `scripts/byte-devnet-evidence.ts`, `scripts/plot-devnet-e2e.mjs:45`, `scripts/build.ts`, `Dockerfile`, `deploy/`.

## Open Questions
- Valores reales de `maxBet`/`maxPool` del partner Byte en devnet (runtime).
- `ABANDONED_AFTER` de `byte-provider.ts` (cuándo un intent `prepared` sin firma pasa a `failed`).
