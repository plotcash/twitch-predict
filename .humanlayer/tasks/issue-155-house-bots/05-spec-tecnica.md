---
task: issue-155-house-bots
type: spec-tecnica
fuentes: 03-design-discussion-house-bots.md (manda), 02-research-house-bots.md, ticket.md, 04-spec-funcional.md
---
# Spec técnica: dos bots de la casa que apuestan por API (#155)

Las decisiones con su evidencia están en `03-design-discussion-house-bots.md` ("Decisiones tomadas" 1-20 y DQ1). Esta spec las convierte en interfaces, archivos y tests. Si algo choca, manda la design discussion.

## 1. Forma de los datos y las dos formas evaluadas

| Estado | Dueño único | Dónde vive |
|---|---|---|
| Keypair (clave secreta) | `PlotSession` de cada bot (campo privado `#keypair`) | memoria; `main.ts` lee el archivo una vez y lo entrega |
| Token de sesión | `PlotSession` | memoria |
| "Este bot ya apostó en este mercado" | el servidor: `plot_managed_intents` por `(user_id, Idempotency-Key)` | base de Plot; no hay estado local |
| Qué mercados se apuestan y qué opción toma cada bot | `planBets` (puro) | se deriva del feed en cada tick |
| Causas ya logueadas y pares `(bot, mercado)` cerrados en esta vida del proceso | `Reporter` (`run.ts`) | memoria; se poda con los mercados que siguen en el feed |
| Wallets excluidas de analytics | `houseBotWallets(env)` | variable `PLOT_HOUSE_BOT_WALLETS` del API |

**Forma A (descartada): dos agentes autónomos.** `class HouseBot{constructor(index:0|1,keypair,api,rpc);start(signal)}`. Cada uno lee el feed y calcula su opción (`index===0?flip:1-flip`). El invariante "opciones opuestas" queda repartido entre dos dueños que suponen que el otro calcula lo mismo. Además duplica la lectura del feed, el guard de devnet y el dedupe, y cada bot tiene que saber de HTTP, 401, RPC y del plan.

**Forma B (elegida): plan puro, una sesión por bot y un runner.** El par de opciones sale de una sola función (`planBets`); la clave y el token, de `PlotSession`; "ya apostó", del servidor; el dedupe, del `Reporter`. El runner recibe `PlannedBet[]` y `BetOutcome`, y no sabe de tokens, 401, códigos HTTP ni firmas. La clave no sale de `PlotSession`: `bet.ts` le pide `sign(tx)`.

Refinamiento sobre el DD: `Reporter` también guarda los pares `(bot, mercado)` que terminaron (apostados o con motivo terminal), para no reintentarlos mientras el mercado siga en el feed (CA-14). Es la misma memoria, con el mismo ciclo de poda, así que mantiene un solo dueño.

## 2. Módulos e interfaces

Todo vive en `src/house-bots/`. Solo importa `@solana/web3.js`, `tweetnacl`, `zod`, `node:*`, `src/markets/byte/program.ts` (`BYTE_PROVIDER_ID`, `BYTE_USDC_MINT`, `DEVNET_GENESIS`, `betAddress`, `decodePlaceBetToken`), el tipo `ManagedInstruction` de `src/plot/managed-wallet.ts` (solo `import type`: `program.ts` no lo reexporta) y `LOL_TWITCH_GAME_ID` de `src/twitch-stream.ts`. No importa nada de `src/cloud/`.

### `src/house-bots/plan.ts` (puro, sin I/O)
```ts
export type BotId='a'|'b';
export type PlannedBet={bot:BotId;marketId:string;marketIdentity:string;marketAccount:string;title:string;closesAt:number;option:number;amount:bigint;idempotencyKey:string};
export type PlanSkip={marketId:string;title:string;reason:'limit';detail:string}; // title: lo pide house_bot_skip (§6)
export type PlanSettings={amount:bigint|null;closeMarginMs:number};
export function idempotencyKey(marketIdentity:string,wallet:string):string; // `house-bot:v1:${marketIdentity}:${wallet}`
export function betFlip(marketIdentity:string):0|1;                        // sha256(Buffer.from(identity,'hex'))[0] & 1
export function planBets(feed:unknown[],wallets:Record<BotId,string>,settings:PlanSettings,now:number,
  settled?:(bot:BotId,marketId:string)=>boolean):{bets:PlannedBet[];skips:PlanSkip[]}; // settled: por defecto, ninguno
```
- Cada entrada del feed se valida con un zod tolerante (`passthrough`); si no valida, se ignora.
- Filtro (CA-7): `providerId===BYTE_PROVIDER_ID`, `asset?.id===BYTE_USDC_MINT`, `gameId===LOL_TWITCH_GAME_ID`, `twitchStatus==='open'`, `chainStatus==='open'`, `venue?.by==='Byte'`, `marketIdentity` de 64 hex, exactamente 2 opciones con `optionIndex` enteros, distintos y no nulos, y `Date.parse(closesAt)-now>closeMarginMs`. **No mira `operatorManaged`** (DQ1 = A).
- Opción (CA-11): ordena por `optionIndex`; `a` toma `sorted[flip].optionIndex` y `b` `sorted[1-flip].optionIndex`.
- Pendientes: los bots del mercado con `!settled(bot, id)`. Si no queda ninguno, el mercado no genera apuestas ni skip. Solo se planifican apuestas para los pendientes.
- Monto (CA-12): `amount=settings.amount??BigInt(venue.minBet)`. Si `amount<minBet`, `amount>maxBet` o `BigInt(pendientes)*amount>maxPool-Σ BigInt(stake??'0')` (cada bot que falta apuesta el monto; con lugar para uno solo de dos el mercado quedaría de un lado), va a `skips` y ese mercado no genera apuestas.
- `marketAccount` es `venue.account` (la cuenta on-chain del mercado, `market.chain.market` en `byte-provider.ts`); el zod exige `venue.account` string.
- Orden de salida: `bets` por `closesAt` ascendente y, dentro del mercado, `a` antes que `b`.

### `src/house-bots/client.ts`
```ts
export type ApiFailure={kind:'http';status:number;code?:string;message:string}|{kind:'network';message:string};
export type ApiResult<T>={ok:true;value:T}|{ok:false;error:ApiFailure};
export type PlotConfig={id:string;network:string;current?:{id:string}};
export type ManagedIntent={id:string;instruction:ManagedInstruction;expiresAt:string;status:string};
export type IntentState={id:string;status:string;signature:string|null;expiresAt:string};
export type Submission={signature:string|null;status:'submitted'|'confirmed'|'failed'}; // null: intent abandonado ({signature:null,status:'failed'})
export type PreparePlaceBet={wallet:string;operation:'place_prediction';parameters:{marketIdentity:string;option:number;amount:string;sequence:'0'}};
export class PlotSession{
  constructor(options:{api:string;authOrigin?:string;keypair:Keypair;fetch?:typeof fetch;now?:()=>number});
  readonly wallet:string;
  config():Promise<ApiResult<PlotConfig>>;           // GET /api/plot/v1/config, sin auth
  markets():Promise<ApiResult<unknown[]>>;           // GET /api/plot/v1/markets, sin auth, devuelve body.markets
  prepare(key:string,body:PreparePlaceBet):Promise<ApiResult<ManagedIntent>>;    // POST /providers/byte-usdc-devnet/managed-intents
  reconcile(id:string):Promise<ApiResult<IntentState>>;                         // POST …/:id/reconcile, body {}
  broadcast(id:string,transaction:string):Promise<ApiResult<{signature:string}>>; // POST …/:id/broadcast
  submit(id:string,signature:string):Promise<ApiResult<Submission>>;            // POST …/:id/submit
  sign(tx:Transaction):void;                                                    // tx.sign(#keypair)
}
```
- Login (CA-4): `POST /api/auth/challenge {address}` y después `POST /api/auth/verify {challengeId,signature}`, con `signature=Buffer.from(nacl.sign.detached(Buffer.from(message,'utf8'),secretKey)).toString('base64')`. Se hace la primera vez que una llamada autenticada lo necesita.
- Challenge (CA-4b): antes de firmar, `message` tiene que coincidir entero con el SIWS de `src/auth.ts`: `${host} wants you to sign in with your Solana account:\n${wallet}\n\nIniciar sesion en Prediction Mirror.\n\nURI: ${origin}\nVersion: 1\nNonce: <[0-9a-f]+>\nIssued At: <ISO>\nExpiration Time: <ISO>`, con `wallet===this.wallet`, `origin===authOrigin`, `host===new URL(authOrigin).host`, las dos fechas en el formato exacto de `toISOString()` y la expiración posterior a `now()`. Nada antes ni después. Si no coincide, no firma ni llama a verify y devuelve `{kind:'network',message:'unexpected challenge'}` (→ `api_unavailable`). `authOrigin` es la opción del constructor (`HOUSE_BOTS_AUTH_ORIGIN`), por defecto el origen de `api`: el servidor arma `origin` con el header `Origin` si está permitido o con `AUTH_ORIGIN`, y el bot no manda `Origin`.
- 401 (CA-5): borra el token, hace login una vez y repite la llamada una vez. Si falla de nuevo, devuelve `ApiFailure`.
- Cuerpos de error: `{error,code?}`, que se copian a `message` y `code`. Si el cuerpo no es JSON, `message` es `HTTP <status>`. Si `fetch` lanza, devuelve `{kind:'network',message:error.message}`.
- Cada request tiene timeout de 15 s (`AbortSignal.timeout`), que cuenta como `network`.
- `toJSON()` y `[util.inspect.custom]` devuelven `{wallet}`, para que un `console.log(session)` accidental no muestre la clave ni el token.

### `src/house-bots/bet.ts`
```ts
export type BetFailure='closing'|'insufficient_usdc'|'insufficient_sol'|'expired'|'preflight_rejected'|'market_closed'|'limit'|'option_conflict'
  |'intent_failed'|'unexpected_instruction'|'landed_with_error'|'api_unavailable'|'rpc_unavailable'|'rejected';
export type BetOutcome={kind:'placed';signature:string;status:'submitted'|'confirmed'}|{kind:'already_placed';status:string;signature?:string;detail?:string}|{kind:'failed';reason:BetFailure;detail?:string};
export const TERMINAL_FAILURES:ReadonlySet<BetFailure>; // market_closed, limit, option_conflict, intent_failed, unexpected_instruction, landed_with_error, rejected
export type BotRpc=Pick<Connection,'getGenesisHash'|'getLatestBlockhash'|'confirmTransaction'|'getBalance'|'getParsedTokenAccountsByOwner'|'getAccountInfo'|'getSignaturesForAddress'>;
export function placeBet(session:PlotSession,rpc:BotRpc,bet:PlannedBet,settings:{minSolLamports:number;closeMarginMs:number},now:()=>number):Promise<BetOutcome>;
```
`placeBet` nunca lanza. Si algo lanza, lo captura y lo convierte en `api_unavailable` o `rpc_unavailable` según la etapa. Pasos:
1. Si `bet.closesAt-now()<=closeMarginMs`, devuelve `closing`.
2. Saldos (CA-15). Antes, `getAccountInfo(betAddress(bet.marketAccount,wallet,0n),'confirmed')`: si la cuenta bet con nonce 0 existe, la apuesta ya entró (y pudo llevarse el último USDC o SOL), así que no se chequean saldos y se sigue con el prepare (idempotente: devuelve la misma fila sin build ni fondeo de rent) hasta 4b. Si no existe: USDC = suma de `tokenAmount.amount` de `getParsedTokenAccountsByOwner(wallet,{mint:BYTE_USDC_MINT})`; si es menor que `amount`, devuelve `insufficient_usdc`. Si `getBalance(wallet)<minSolLamports`, devuelve `insufficient_sol`. En los dos casos `detail` lleva `have=<n> need=<n>`.
3. `prepare(bet.idempotencyKey,{wallet,operation:'place_prediction',parameters:{marketIdentity,option,amount:String(amount),sequence:'0'}})`.
4. Estado del intent (CA-13): `submitted` o `confirmed` devuelven `already_placed`; `failed` devuelve `intent_failed`; con `prepared` se llama `reconcile(id)` y, si queda `submitted` o `confirmed`, es `already_placed`, si queda `failed` es `intent_failed`, y si sigue `prepared` se continúa. Si el reconcile falla con un error transitorio (red, 5xx, 429 o 409 sin `code`: en producción `recover` es la recuperación de Crossmint y puede lanzar para una wallet que no es suya), se continúa igual con el intent `prepared`; es seguro porque la cuenta bet con nonce 0 es única on-chain y el preflight rechaza una segunda. Los demás errores del reconcile se mapean con §4.
4b. Apuesta ya on-chain (CA-13): si sigue `prepared` y la cuenta del paso 2 existía, la apuesta ya está hecha aunque se haya perdido su firma (ni el servidor la guarda en el broadcast ni `/reconcile` la recupera para una wallet con keypair propio). Va antes del paso 5: un intent vencido con la apuesta on-chain también se registra. Sin firmar: `getSignaturesForAddress(cuenta,{limit:20},'confirmed')`, se toma la más vieja sin `err` (la que creó la cuenta) y se llama `submit(id,firma)`. Si el submit responde, devuelve `already_placed` con `signature`, `status` del submit y `detail:'submit <status>'`. Si falla de forma transitoria (red, 5xx, 429 o 409 sin `code`), devuelve `api_unavailable` con el `message`; si no hay firma, `rpc_unavailable` con `detail:'no signature found'`: los dos se reintentan en el próximo tick y el reintento es idempotente porque la cuenta sigue ahí. Con cualquier otro rechazo del submit (4xx definitivo) devuelve `already_placed` con `status:'on_chain'` y `detail:'submit failed: <message>'`. `already_placed` no es un fallo, así que el runner lo da por terminado. Sobrevive reinicios porque solo lee la cadena. Si la cuenta aparece después del paso 2, la cubre el `preflight_rejected` del paso 7.
5. Si `Date.parse(expiresAt)<=now()`, devuelve `expired` sin firmar.
6. Verificación (CA-10): `decodePlaceBetToken(ix)` exige el layout exacto (programa, base64 canónico de 33 bytes con el discriminador, 9 cuentas con sus pubkeys y flags, bettor como único firmante y payer) y después `market===bet.marketAccount`, `bettor===wallet`, `option`, `amount`, `nonce===0n` y `minWeight===0n` (el servidor arma con 0, `bet-builder.ts`). Si falla o lanza, devuelve `unexpected_instruction`.
7. `getLatestBlockhash('confirmed')`, `new Transaction({feePayer,blockhash,lastValidBlockHeight}).add(toInstruction(ix))`, `session.sign(tx)` y `broadcast(id,tx.serialize().toString('base64'))`. Si responde `preflight_rejected` y la cuenta bet de 4b ahora existe, sigue como 4b en lugar de devolver `preflight_rejected` (si no, reintentaría cada tick para siempre).
8. `confirmTransaction({signature,blockhash,lastValidBlockHeight},'confirmed')`. Si `value.err`, se llama igual a `submit` y se devuelve `landed_with_error`. Si lanza porque venció el blockhash, devuelve `expired`; con cualquier otra excepción se llama igual a `submit` (el servidor lee la cadena): si lo acepta sigue el paso 9, si no, `rpc_unavailable`.
9. `submit(id,signature)`: con `submitted` o `confirmed` devuelve `placed`; con `failed` (también `{signature:null,status:'failed'}` de un intent abandonado), `intent_failed`.

### `src/house-bots/run.ts`
```ts
export type HouseBotsSettings={amount:bigint|null;pollMs:number;closeMarginMs:number;minSolLamports:number};
export type LogLine={event:string;[field:string]:unknown};
export type HouseBotsDeps={sessions:Record<BotId,PlotSession>;rpc:BotRpc;settings:HouseBotsSettings;now:()=>number;
  log:(line:LogLine)=>void;sleep:(ms:number,signal:AbortSignal)=>Promise<void>};
export class Reporter{
  constructor(log:(line:LogLine)=>void);
  once(key:string,line:LogLine):void;        // escribe solo la primera vez por key
  settle(bot:BotId,marketId:string):void; isSettled(bot:BotId,marketId:string):boolean;
  clear(prefix:string):void;                 // para cortes globales recuperados
  forget(activeMarketIds:ReadonlySet<string>):void; // poda keys y pares de mercados que ya no están
}
export function guard(session:PlotSession,rpc:BotRpc):Promise<{ok:true}|{ok:false;reason:'network';network:string}|{ok:false;reason:'genesis'}|{ok:false;reason:'api_unavailable'|'rpc_unavailable';step:string}>; // network: el campo network? de house_bots_refused
export function tick(deps:HouseBotsDeps,reporter:Reporter):Promise<'ok'|'refuse'>;
export function runHouseBots(deps:HouseBotsDeps,signal:AbortSignal):Promise<number>; // 0 por señal, 78 refuse
```
- `guard` (CA-17) usa `sessions.a.config()` (`network==='devnet'`) y `rpc.getGenesisHash()===DEVNET_GENESIS`. Si el API o el RPC fallan (también con 429), no es refuse: devuelve `api_unavailable` o `rpc_unavailable`.
- `tick`:
  1. Corre `guard`. Con refuse, loguea `house_bots_refused` y devuelve `'refuse'`. Si no está disponible, `reporter.once('global:<reason>', house_bots_unavailable)` y devuelve `'ok'`.
  2. Lee `sessions.a.markets()`; si falla, igual que el caso anterior con `step:'markets'`. Si responde bien, `reporter.clear('global:')`.
  3. `planBets(feed, wallets, settings, now(), reporter.isSettled)`; cada skip va a `reporter.once('skip:<marketId>:limit', house_bot_skip)`.
  4. Agrupa las apuestas por mercado en el orden del plan. Por mercado, corre en paralelo (`Promise.all`) `placeBet` de cada bot no `isSettled`. Cada resultado va a `reporter.once('<bot>:<marketId>:<kind|reason>', house_bot_bet)`; `placed`, `already_placed` y los motivos de `TERMINAL_FAILURES` llaman `settle`.
  5. `reporter.forget(ids de todo el feed recibido)`.
- `runHouseBots`: hace un bucle `tick`, después `sleep(pollMs)`, hasta que `signal` se aborte (devuelve 0) o `tick` devuelva `'refuse'` (devuelve 78). Nunca corre dos ticks a la vez. Si un tick lanza algo inesperado, lo propaga y `main` sale con 1.

### `src/house-bots/main.ts`
```ts
export const HOUSE_BOTS_ENV:readonly string[]; // nombres de §5, en ese orden
export type HouseBotsConfig={api:string;authOrigin:string;rpc:string;keypairs:Record<BotId,Keypair>;settings:HouseBotsSettings};
export function loadConfig(env:NodeJS.ProcessEnv,io?:{stat:typeof stat;readFile:typeof readFile}):Promise<{ok:true;config:HouseBotsConfig}|{ok:false;variable:string;reason:string}>;
export function main(env?:NodeJS.ProcessEnv,io?:…,signal?:AbortSignal,overrides?:{fetch?:typeof fetch;rpc?:BotRpc;log?:(line:LogLine)=>void}):Promise<number>;
```
- `loadConfig` (CA-1, CA-2) valida con zod. `reason` es una frase fija (`missing`, `not https`, `must be chmod 600`, `not a solana-keygen keypair`, `same wallet as HOUSE_BOTS_KEYPAIR_A_FILE`, `not an integer`, y además `not found`, `not a URL`, `must not have a path` y `must be positive`) y nunca incluye contenido ni `error.message` del parseo.
- `main`:
  - con config inválida, loguea `house_bots_config_error` y devuelve 78;
  - si no, crea `PlotSession` ×2 y `new Connection(rpc,'confirmed')`, loguea `house_bots_started` y llama `runHouseBots`;
  - al terminar, loguea `house_bots_stopped` con el código;
  - una excepción inesperada loguea `house_bots_crashed` con `message` truncado a 200 caracteres y devuelve 1.
- El entry solo corre si `import.meta.url===pathToFileURL(process.argv[1]).href`: conecta SIGTERM y SIGINT a un `AbortController` y pone `process.exitCode=await main()`.
- El log por defecto es `process.stdout.write(JSON.stringify({ts:new Date().toISOString(),...line})+'\n')`.

### `src/cloud/plot/operation-analytics.ts` (CA-18)
```ts
export function houseBotWallets(env:NodeJS.ProcessEnv=process.env):ReadonlySet<string>; // split(',') → trim → filtra PublicKey válida
export function operationReporter(analytics:Analytics,database:Database,sponsorPool:Pool,program:PublicKey,excludedWallets:ReadonlySet<string>=houseBotWallets()):…;
```
Dentro de `intent()`, la primera línea es `if(actor.wallet&&excludedWallets.has(actor.wallet))return;`, antes de la consulta. El quinto parámetro tiene valor por defecto, así que `solana-provider.ts` no cambia. `order()` (compras) no se filtra.

## 3. Flujo
Ver el diagrama de secuencia en `03-design-discussion-house-bots.md`, "Flujo". El único cambio es que el filtro de mercados no mira `operatorManaged`.

## 4. Mapeo de errores (CA-14)
| Origen | Respuesta | Motivo |
|---|---|---|
| prepare | 409 `code:'market_closed'` | `market_closed` |
| prepare | 409 `code:'option_conflict'` o `'stale_sequence'` | `option_conflict` |
| prepare | 409 sin `code` (excepción del servidor; una clave reusada con otro cuerpo responde igual, pero la clave es determinista) | `api_unavailable` |
| prepare | 422 `code` en `below_min`, `above_max` o `pool_full` | `limit` |
| broadcast | 409 con `message` que empieza con `This bet expired` | `expired` |
| broadcast | 422 `code:'preflight_rejected'` | `preflight_rejected`; si la cuenta bet con nonce 0 ya existe, `already_placed` (§2, `bet.ts` 4b) |
| submit de una apuesta ya on-chain (4b) | 5xx, 429, red o 409 sin `code` | `api_unavailable` (se reintenta); sin firma de la cuenta, `rpc_unavailable`; otro 4xx, `already_placed` con `status:'on_chain'` |
| reconcile de un intent `prepared` | 409 sin `code`, 5xx, 429, timeout o red | no es error: se firma el intent `prepared` |
| broadcast y submit | 409 sin `code` (el RPC del server falló o la operación está pendiente) | `api_unavailable` |
| intent | un `status` desconocido (ni `prepared`, `submitted`, `confirmed` ni `failed`) | `rejected` |
| cualquiera, login incluido | 5xx, 429 (límites `auth` 120/min y `public` 1200/min), timeout o red | `api_unavailable` (se reintenta en el tick siguiente, no dentro del mismo) |
| login | `message` del challenge que no es el SIWS esperado (§2, CA-4b) | `api_unavailable` con `detail:'unexpected challenge'`, sin firmar |
| cualquiera | 401 después del re-login, 403 y los demás 4xx (salvo 429) | `rejected` |
| RPC del bot | excepción en saldos, cuenta bet, firmas o blockhash, o en la confirmación con un `submit` que no la acepta | `rpc_unavailable` |
| RPC del bot | blockhash vencido al confirmar (`TransactionExpiredBlockheightExceededError`) | `expired` |
| intent | `failed` (prepare, reconcile o submit, también con `signature:null`) | `intent_failed` |
| confirmación | `value.err` no nulo | `landed_with_error` |

`detail` es el `message` del servidor, truncado a 200 caracteres. Los mensajes del API no traen secretos.

## 5. Variables de entorno
| Variable | Dónde | Obligatoria | Defecto | Regla |
|---|---|---|---|---|
| `HOUSE_BOTS_API_URL` | bots | sí | — | `https://`, salvo `http://localhost` o `http://127.0.0.1`, sin path |
| `HOUSE_BOTS_RPC_URL` | bots | sí | — | URL; el genesis se verifica en `guard` |
| `HOUSE_BOTS_KEYPAIR_A_FILE` | bots | sí | — | JSON de 64 bytes, `mode & 0o077 === 0` |
| `HOUSE_BOTS_KEYPAIR_B_FILE` | bots | sí | — | ídem, wallet distinta de A |
| `HOUSE_BOTS_AMOUNT` | bots | no | `venue.minBet` | entero > 0, unidades base de USDC |
| `HOUSE_BOTS_POLL_SECONDS` | bots | no | 15 | entero; menos de 15 se sube a 15 |
| `HOUSE_BOTS_CLOSE_MARGIN_SECONDS` | bots | no | 20 | entero; menos de 16 se sube a 16 |
| `HOUSE_BOTS_MIN_SOL_LAMPORTS` | bots | no | 10000000 | entero ≥ 0 |
| `HOUSE_BOTS_AUTH_ORIGIN` | bots | no | origen de `HOUSE_BOTS_API_URL` | mismas reglas que `HOUSE_BOTS_API_URL`; el `AUTH_ORIGIN` del servidor, que va en el `URI` del login. En producción no hace falta |
| `PLOT_HOUSE_BOT_WALLETS` | API | no | vacío | wallets separadas por comas |

## 6. Logs (una línea JSON por evento en stdout, con `ts` ISO)
| `event` | Campos | Cuándo |
|---|---|---|
| `house_bots_started` | `wallets:{a,b}`, `api`, `amount` (string o `"minBet"`), `pollSeconds`, `closeMarginSeconds`, `minSolLamports` | al arrancar |
| `house_bots_config_error` | `variable`, `reason` | config inválida, después sale con 78 |
| `house_bots_refused` | `reason:'network'|'genesis'`, `network?` | guard, después sale con 78 |
| `house_bots_unavailable` | `reason:'api_unavailable'|'rpc_unavailable'`, `step:'config'|'genesis'|'markets'` | una vez por corte |
| `house_bot_skip` | `marketId`, `title`, `reason:'limit'`, `detail` | una vez por mercado |
| `house_bot_bet` | `bot`, `wallet`, `marketId`, `title`, `option`, `amount`, `kind`, `reason?`, `detail?`, `signature?`, `status?` | una vez por `(bot, mercado, kind o motivo)` |
| `house_bots_stopped` | `code` | al salir |
| `house_bots_crashed` | `message` (200 caracteres como máximo) | excepción inesperada, después sale con 1 |

Nunca se loguean la clave, el token, `message` o `challengeId` del login, la firma del login ni la transacción serializada.

## 7. Seguridad
- **Claves.** Se leen una vez y solo `PlotSession` las guarda, en un campo privado con `toJSON` e `inspect` redefinidos. Se rechazan archivos con permisos de grupo u otros. El proceso no escribe archivos (chequeo estático en T6). Los errores de parseo no se muestran.
- **Red.** El guard doble (`/config` + genesis del RPC) corre al arrancar y en cada tick, antes de cualquier login. La salida 78 no se reinicia (`RestartPreventExitStatus=78`). El API tiene que ser `https` en producción.
- **Lo que se firma.** En el login, solo el SIWS exacto de Plot para la wallet del bot y `HOUSE_BOTS_AUTH_ORIGIN`, sin vencer (CA-4b). En la apuesta, solo la instrucción preparada, después de verificar su layout exacto con `decodePlaceBetToken` y mercado, bettor, opción, monto, nonce 0 y `minWeight` 0. Nunca si la cuenta bet con nonce 0 ya existe. El bot es su propio fee payer: no usa el sponsor de fees, y como tiene SOL propio, tampoco el de rent.
- **Dinero.** Es USDC de devnet, con `minBet` (0,1 USDC) por defecto y una apuesta por bot y mercado garantizada por el servidor.
- **Permisos.** Las cuentas de los bots son cuentas comunes creadas por el login de wallet; no son streamers ni operadores.
- **Secretos de despliegue.** Las keypairs y el env viven en `~/.config/plot-house-bots/` de `meeting` en PVE, con modo 600. Nada entra al repo: `env.example` no tiene secretos.
- **Analytics.** La exclusión solo saca eventos y no cambia permisos.

## 8. Migraciones
Ninguna. No hay tablas ni columnas nuevas. `PLOT_HOUSE_BOT_WALLETS` es opcional: el código anterior la ignora y el nuevo sin ella se comporta igual que hoy, así que el rollback es seguro.

## 9. Pasos manuales de despliegue (copiar a la PR)
1. En una máquina con `solana-keygen`: `solana-keygen new --no-bip39-passphrase -o house-bot-a.json` y lo mismo para `b`. Anotar las dos wallets (`solana-keygen pubkey`).
2. Fondear cada wallet en devnet: unos 0,1 SOL (`solana airdrop` o faucet) y USDC devnet de Circle (`faucet.circle.com`, red Solana Devnet).
3. En PVE, como `meeting`: `git clone` del repo en `~/plot-house-bots` (checkout de `main`) y `npm ci`.
4. `mkdir -p ~/.config/plot-house-bots && chmod 700 ~/.config/plot-house-bots`. Copiar las dos keypairs ahí con `chmod 600`. Copiar `deploy/house-bots/env.example` a `~/.config/plot-house-bots/env`, completarlo y darle `chmod 600`.
5. `loginctl enable-linger meeting` (una vez, como root si hace falta).
6. `install -Dm644 deploy/house-bots/plot-house-bots.service ~/.config/systemd/user/plot-house-bots.service && systemctl --user daemon-reload && systemctl --user enable --now plot-house-bots`.
7. Verificar con `journalctl --user -u plot-house-bots -f`: tiene que aparecer `house_bots_started` y, en la próxima tanda de LoL, dos `house_bot_bet` con `kind:"placed"` por mercado.
8. Opcional: en el API de producción, agregar `PLOT_HOUSE_BOT_WALLETS=<wallet a>,<wallet b>` (hoy no cambia nada en Byte; ver CA-18).
9. Para actualizar: `git pull && npm ci && systemctl --user restart plot-house-bots`.

Nada se despliega en OVH. No hace falta `tailscale serve`: no hay puerto.

## 10. Archivos
| Archivo | Acción | Tarea |
|---|---|---|
| `src/cloud/plot/operation-analytics.ts` | modificar | T1 |
| `tests/analytics.test.ts` | agregar casos | T1 |
| `src/house-bots/plan.ts`, `tests/house-bots-plan.test.ts` | crear | T2 |
| `src/house-bots/client.ts`, `tests/fixtures/house-bots.ts` (API y RPC falsos), `tests/house-bots-client.test.ts` | crear | T3 |
| `src/house-bots/bet.ts`, `tests/house-bots-bet.test.ts` | crear; T4 extiende `tests/fixtures/house-bots.ts` | T4 |
| `src/house-bots/run.ts`, `tests/house-bots-run.test.ts` | crear | T5 |
| `src/house-bots/main.ts`, `tests/house-bots-main.test.ts`, `package.json` (script `"house-bots": "tsx src/house-bots/main.ts"`) | crear o modificar | T6 |
| `tests/house-bots.e2e.ts` | crear | T7 |
| `deploy/house-bots/plot-house-bots.service`, `deploy/house-bots/env.example` | crear | T8 |
| `docs/house-bots.md`, `tests/house-bots-deploy.test.ts` | crear | T9 |

Refinamiento sobre el DD: los unitarios se separan por módulo (`tests/house-bots-*.test.ts`) en lugar de un solo `tests/house-bots.test.ts`. Así cada tarea tiene su archivo de test. `npm test` (`tests/*.test.ts`) los toma igual.

Prohibido tocar: `src/cloud/lol-creation.ts`, `src/cloud/lol-resolution.ts`, `src/cloud/plot/twitch.ts`, `src/markets/byte-provider.ts`, `src/markets/solana-provider.ts` y `.github/workflows/`.

## 11. CA → test → tarea
| CA | Archivo de test | Test | Tarea |
|---|---|---|---|
| CA-1 | `tests/house-bots-main.test.ts` | `loads two distinct chmod 600 keypairs and logs only public data` | T6 |
| CA-2 | `tests/house-bots-main.test.ts` | `rejects bad configuration naming the variable and never the content` | T6 |
| CA-3 | `tests/house-bots-run.test.ts` y `tests/house-bots-main.test.ts` | `never logs secrets` (run) y `the process never writes files` (main, chequeo estático de `src/house-bots/*.ts`) | T5, T6 |
| CA-4 | `tests/house-bots-client.test.ts` y `tests/house-bots.e2e.ts` | `signs in with the wallet and sends the token as a bearer` y `house bots place opposite bets once through the real API` | T3, T7 |
| CA-4b | `tests/house-bots-client.test.ts` y `tests/house-bots-main.test.ts` | `signs only the exact SIWS message of the expected origin, before it expires`, `expects the URI of the auth origin when the API serves another one` y `loads two distinct chmod 600 keypairs and logs only public data` | T3, T6 |
| CA-5 | `tests/house-bots-client.test.ts` | `signs in again once after a 401 and gives up after a second one` | T3 |
| CA-6 | `tests/house-bots-run.test.ts` | `waits the poll interval between ticks, never less than 15 s, and never overlaps` | T5 |
| CA-7 | `tests/house-bots-plan.test.ts` | `selects LoL Byte markets of operator and streamer and ignores the rest` | T2 |
| CA-8 | `tests/house-bots-plan.test.ts` y `tests/house-bots-bet.test.ts` | `skips markets inside the close margin and clamps the margin to 16 s` y `returns closing when the margin runs out before the prepare` | T2, T4 |
| CA-9 | `tests/house-bots-bet.test.ts` | `places a bet through prepare, sign, broadcast, confirm and submit` | T4 |
| CA-10 | `tests/house-bots-bet.test.ts` | `refuses to sign an instruction that is not the requested bet` | T4 |
| CA-11 | `tests/house-bots-plan.test.ts` | `puts the two bots on opposite options, the same for any feed order` y `alternates which bot takes the lower option across markets` | T2 |
| CA-12 | `tests/house-bots-plan.test.ts` y `tests/house-bots-bet.test.ts` | `bets minBet by default or the configured amount, and skips out-of-limit markets` y `maps API and RPC failures to their reason` | T2, T4 |
| CA-13 | `tests/house-bots-plan.test.ts` y `tests/house-bots-bet.test.ts` | `derives the idempotency key from the market and the wallet` y `does not bet twice after a restart` | T2, T4 |
| CA-14 | `tests/house-bots-bet.test.ts` y `tests/house-bots-run.test.ts` | `maps API and RPC failures to their reason`, `logs each cause once per bot and market and forgets markets that leave the feed` y `does not retry terminal failures while the market stays in the feed` | T4, T5 |
| CA-15 | `tests/house-bots-bet.test.ts` y `tests/house-bots-run.test.ts` | `checks USDC and SOL before preparing` y `keeps betting with the funded bot while the other one has no funds` | T4, T5 |
| CA-16 | `tests/house-bots-client.test.ts` y `tests/house-bots-run.test.ts` | `returns network and 5xx failures as values` y `skips the tick when the API or the RPC is down and keeps running` | T3, T5 |
| CA-17 | `tests/house-bots-run.test.ts` y `tests/house-bots-main.test.ts` | `refuses to run outside devnet, before signing in` y `exits 78 when refused and 0 when stopped by a signal` | T5, T6 |
| CA-18 | `tests/analytics.test.ts` | `house bot wallets are not reported as bets` y `house bot wallets ignore entries that are not public keys` | T1 |
| CA-19 | `tests/house-bots.e2e.ts` | `house bots place opposite bets once through the real API` | T7 |
| CA-20 | `tests/house-bots-deploy.test.ts` | `the unit never restarts a refusal and reads its env from the user config` y `the doc covers every variable of the env example and the manual steps` | T8, T9 |

## 12. Verificación global
- `npm run typecheck && npm run lint && npm run build`
- `bash scripts/with-postgres.sh npm test`
- `bash scripts/with-postgres.sh npx playwright test tests/house-bots.e2e.ts`

Prohibido: `npm run test:live`, cualquier llamada a devnet real desde tests o CI, tocar `.github/workflows/`, producción o secretos.

**PR:** riesgo alto y con pasos manuales de despliegue, así que **no se encola** (`gh pr merge --auto` no). El check `PR demo` lo cubre `tests/house-bots.e2e.ts`.
