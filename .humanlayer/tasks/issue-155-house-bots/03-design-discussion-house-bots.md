---
task: issue-155-house-bots
type: design-discussion
repo: plotcash/twitch-predict
branch: agent/issue-155-dos-bots-de-la-casa-que-apuesten-por-api-gl6x
sha: 5e832a1
---
# Design discussion: dos bots de la casa que apuestan por API (#155)

## Summary of change request
Un proceso aparte con dos wallets propias (keypairs en archivo) entra a Plot con el login de wallet, lee el feed público cada 15 s y, en cada mercado Byte de LoL que abre la creación automática, hace una apuesta por bot con el flujo `managed-intents` de Byte (prepare, firma, broadcast, submit). Los dos bots quedan en opciones opuestas, así que el mercado no cierra vacío ni de un solo lado. Solo devnet. Además, las wallets de los bots no cuentan como `bet_placed` en analytics. Hay que entregar doc y unit de despliegue en PVE.

## Current State (UX)
- El viewer que entra a un canal con creación automática de LoL ve, entre partidas, cuatro mercados USDC (win, kills, deaths, assists) con unos 5 minutos para apostar.
- Si nadie apuesta, al cierre el mercado se cancela en segundos y Byte lo invalida. Quien llega después no ve ni un mercado abierto con pozo ni uno resuelto: solo cancelados.
- No hay ningún cliente de larga vida que apueste por la API. Los clientes con keypair que existen son scripts de un solo uso (evidencia de devnet, sesión de Bombadil).

## Desired End State
- Cada mercado Byte de LoL abierto, sea del operador o de un streamer, recibe, poco después de aparecer en el feed, dos apuestas de `minBet` (0,1 USDC por defecto), una en cada opción. Al cerrar tiene pozo en los dos lados y se resuelve con la partida real.
- Qué bot toma qué opción depende solo del mercado, así que es siempre igual (también después de reiniciar) y se reparte mitad y mitad en promedio.
- Si se reinicia, el proceso no repite apuestas. Si falta saldo, la API se cae o una apuesta vence, deja una línea JSON por causa y mercado y sigue con el resto.
- Fuera de devnet no arranca.
- Corre en PVE como servicio de usuario de systemd de `meeting`. La doc explica cómo crear y fondear las wallets y cómo desplegarlo.

## What we're not doing
- No se tocan `src/cloud/lol-creation.ts`, `src/cloud/lol-resolution.ts`, `src/cloud/plot/twitch.ts` ni `src/markets/byte-provider.ts` (ticket). Tampoco `src/markets/solana-provider.ts`.
- No se cablea `operationReporter` en el provider Byte: hoy una apuesta Byte no emite `bet_placed`, y cambiarlo implica tocar `byte-provider.ts`. La exclusión que pide el ticket queda en `operation-analytics.ts` y no tiene efecto sobre Byte mientras no exista ese cableado.
- No hay estrategia de apuesta, montos variables por mercado ni más de dos bots.
- La UI no marca las apuestas de la casa.
- No se reclaman premios: Byte paga solo.
- No se recargan fondos automáticamente: el bot solo avisa.
- No se despliega en OVH, no hay CI contra devnet y no se cambian `.github/workflows/`.
- No hay migraciones de base de datos.

## Proposed End State Architecture

### Forma de los datos (primero)
El estado que existe y quién es su dueño:

| Estado | Dueño único | Dónde vive |
|---|---|---|
| Keypair (clave secreta) | `PlotSession` de cada bot | memoria; se lee una vez del archivo |
| Token de sesión | `PlotSession` | memoria |
| "Este bot ya apostó en este mercado" | **el servidor**: `plot_managed_intents` por `(user_id, Idempotency-Key)` | base de Plot (no hay estado local) |
| Qué mercados se apuestan | `planBets` (filtro puro sobre el feed: Byte USDC, LoL por `gameId`, abiertos, con margen; **sin mirar `operatorManaged`**, DQ1 = A) | se deriva, no se guarda |
| Qué opción toma cada bot | `planBets` (función pura de `marketIdentity`) | se deriva, no se guarda |
| Causas ya logueadas | `Reporter` del runner | memoria; se poda con los mercados que siguen en el feed |
| Wallets excluidas de analytics | `houseBotWallets(env)` | variable `PLOT_HOUSE_BOT_WALLETS` del API |

### Dos formas evaluadas (skill `architect`)

**Forma A: dos agentes autónomos.** Cada `HouseBot` (uno por keypair) lee su propio feed, decide su opción con `index===0 ? flip : 1-flip`, apuesta y deduplica sus logs.
```ts
class HouseBot { constructor(index:0|1, keypair:Keypair, api:URL, rpc:Connection); start(signal:AbortSignal):Promise<void> }
```
- El invariante "opciones opuestas" queda repartido entre dos dueños: cada uno cree que el otro calcula lo mismo.
- Lee el feed y el `/config` dos veces.
- Duplica el dedupe y el guard de devnet.
- Quien llama no sabe nada, pero cada bot sabe todo: HTTP, 401, RPC, plan.

**Forma B (elegida): un plan puro, una sesión por bot y un runner.**
```ts
// plan.ts (puro). Filtro: providerId/asset Byte USDC, gameId LoL, twitch y chain 'open', venue Byte, 2 opciones,
// margen de cierre. No mira operatorManaged: entran mercados del operador y del streamer (DQ1 = A).
type BotId='a'|'b';
type PlannedBet={bot:BotId;marketId:string;marketIdentity:string;closesAt:number;option:number;amount:bigint;idempotencyKey:string};
type PlanSkip={marketId:string;reason:'limit'};
function planBets(feed:unknown[],wallets:Record<BotId,string>,settings:{amount:bigint|null;closeMarginMs:number},now:number):{bets:PlannedBet[];skips:PlanSkip[]};
// client.ts: dueño de keypair y token; reintenta el login una vez ante un 401
type ApiFailure={kind:'http';status:number;code?:string;message:string}|{kind:'network';message:string};
type ApiResult<T>={ok:true;value:T}|{ok:false;error:ApiFailure};
class PlotSession { readonly wallet:string; config():Promise<ApiResult<PlotConfig>>; markets():Promise<ApiResult<unknown[]>>;
  prepare(key:string,body:PreparePlaceBet):Promise<ApiResult<ManagedIntent>>; reconcile(id:string):Promise<ApiResult<IntentState>>;
  broadcast(id:string,tx:string):Promise<ApiResult<{signature:string}>>; submit(id:string,signature:string):Promise<ApiResult<Submission>>;
  sign(tx:Transaction):void }
// bet.ts: una apuesta, siempre devuelve un valor
type BetOutcome={kind:'placed';signature:string;status:'submitted'|'confirmed'}|{kind:'already_placed';status:string}|{kind:'failed';reason:BetFailure;detail?:string};
type BetFailure='closing'|'insufficient_usdc'|'insufficient_sol'|'expired'|'preflight_rejected'|'market_closed'|'limit'|'option_conflict'
  |'idempotency_conflict'|'intent_failed'|'unexpected_instruction'|'landed_with_error'|'api_unavailable'|'rpc_unavailable'|'rejected';
type BotRpc=Pick<Connection,'getGenesisHash'|'getLatestBlockhash'|'confirmTransaction'|'getBalance'|'getParsedTokenAccountsByOwner'>;
function placeBet(session:PlotSession,rpc:BotRpc,bet:PlannedBet,settings:{minSolLamports:number;closeMarginMs:number},now:()=>number):Promise<BetOutcome>;
// run.ts
function guard(session:PlotSession,rpc:BotRpc):Promise<{ok:true}|{ok:false;reason:string}>;
function tick(deps:HouseBotsDeps,reporter:Reporter):Promise<'ok'|'refuse'>;
function runHouseBots(deps:HouseBotsDeps,signal:AbortSignal):Promise<number>; // exit code
```
- **Motivo de la elección.** Cada estado tiene un solo dueño:
  - el par de opciones opuestas sale de una sola función, `planBets`;
  - token y clave, de `PlotSession`;
  - "ya apostó", del servidor;
  - el dedupe, del `Reporter`.

  El runner no sabe de 401, tokens, códigos HTTP ni firmas: recibe `PlannedBet[]` y `BetOutcome`. `planBets` se prueba sin red. La clave secreta no sale de `PlotSession`: `bet.ts` le pide `sign(tx)`.

### Flujo
```mermaid
sequenceDiagram
  participant R as runner (cada 15 s)
  participant S as PlotSession a/b
  participant P as API Plot
  participant C as RPC devnet
  R->>S: config() y genesis en el RPC
  alt network!=devnet o genesis!=DEVNET_GENESIS
    R-->>R: log refuse, exit 78
  end
  R->>S: markets()
  R->>R: planBets(feed, wallets, settings, now)
  loop mercado (cierre más cercano primero), los 2 bots en paralelo
    R->>C: saldo USDC y SOL del bot
    S->>P: POST managed-intents (Idempotency-Key)
    alt status submitted/confirmed
      R-->>R: already_placed
    else prepared
      S->>P: POST reconcile (recupera una firma que ya aterrizó)
      R->>R: verificar instrucción (programa, discriminador, option, amount, firmante)
      R->>C: getLatestBlockhash, firmar (fee payer = bot)
      S->>P: POST broadcast
      R->>C: confirmTransaction('confirmed')
      S->>P: POST submit
    end
    R->>R: Reporter.once(bot, mercado, causa)
  end
```

### Archivos
| Archivo | Qué |
|---|---|
| `src/house-bots/plan.ts` | selección (operador y streamer, sin filtro por `operatorManaged`), opción, monto, clave de idempotencia (puro) |
| `src/house-bots/client.ts` | `PlotSession`: login SIWS con `tweetnacl`, reintento ante 401, llamadas que devuelven `ApiResult` |
| `src/house-bots/bet.ts` | `placeBet` |
| `src/house-bots/run.ts` | `guard`, `tick`, `Reporter`, `runHouseBots` |
| `src/house-bots/main.ts` | env (zod), lectura de keypairs, señales, códigos de salida |
| `src/cloud/plot/operation-analytics.ts` | `houseBotWallets(env)` y el parámetro `excludedWallets` de `operationReporter`, con valor por defecto |
| `package.json` | script `"house-bots": "tsx src/house-bots/main.ts"` |
| `deploy/house-bots/plot-house-bots.service`, `deploy/house-bots/env.example` | unit de systemd de usuario y ejemplo de env, sin secretos |
| `docs/house-bots.md` | keypairs, fondeo, correr, desplegar, operar |
| `tests/house-bots.test.ts` | unitarios con API y RPC falsos |
| `tests/house-bots.e2e.ts` | integración real contra `cloudApp` y el provider Byte con `byteFixture` (demo de la PR) |
| `tests/analytics.test.ts` | caso de exclusión |

## Decisiones tomadas

1. **Mercados elegidos.** Se incluyen los que cumplen todo esto, contra el feed:
   - `providerId === BYTE_PROVIDER_ID` y `asset.id === BYTE_USDC_MINT`;
   - `gameId === LOL_TWITCH_GAME_ID` (`'21779'`);
   - `twitchStatus === 'open'` y `chainStatus === 'open'`;
   - `venue.by === 'Byte'`;
   - exactamente 2 opciones con `optionIndex` distintos y no nulos;
   - `closesAt - now > closeMargin`.

   Se usa el id del juego y no `gameName` porque el nombre sale de una tabla que cambia y el id es la constante que usa `LolCreation`. No se mira `operatorManaged`: entran los mercados del operador y los del streamer (DQ1 resuelta, opción A).
2. **Opción por bot.** Se calcula `flip = sha256(marketIdentity)[0] & 1`. Con las opciones ordenadas por `optionIndex`, el bot `a` toma `options[flip]` y el `b` la otra. Es determinista, no depende del orden del feed ni de un contador y sobrevive al reinicio. Una alternancia por posición dentro de la tanda cambiaría la opción si el feed muestra la tanda incompleta, y daría `Idempotency conflict`.
3. **Se manda `optionIndex`, no `id`.** El prepare pide `option: int 0..5` y el feed separa `id` (`"0"`/`"1"`) de `optionIndex`.
4. **Clave de idempotencia.** Es `house-bot:v1:${marketIdentity}:${wallet}` (121 caracteres, el límite es 128) y `sequence` siempre `"0"`. El servidor ya garantiza una apuesta por `(user_id, key)`, así que no hay archivo de estado local y no se escribe nada en disco.
5. **Reinicio a mitad de una apuesta.**
   - Si el prepare devuelve el intent existente en `submitted` o `confirmed`, la apuesta ya está hecha (`already_placed`).
   - Si está en `prepared`, primero se llama `/reconcile`, que en Byte recupera una firma que ya aterrizó y la registra. Recién si sigue en `prepared` y abierto se firma de nuevo.
   - Si está en `failed`, se loguea una vez y no se reintenta: un intent abandonado pasa a `failed` a los 3 minutos de vencer.

   Evidencia: el prepare devuelve el intent existente cuando la clave y el hash coinciden (`managed-intents.ts:87-89`); `reconcile` usa `recover` y después `submit` (`:151-160`).
6. **Esperar la confirmación antes del submit.** Entre broadcast y submit va `confirmTransaction({signature, blockhash, lastValidBlockHeight}, 'confirmed')`, porque `submit` busca la transacción en `finalized` y después en `confirmed`, y si no la encuentra falla (`managed-intents.ts:116-117`). Es el mismo patrón de `byte-devnet-evidence.ts:111-112`. Si aterrizó con error, se llama igual al submit para que el server la marque `failed` (`failedOnChain`) y se informa `landed_with_error`.
7. **Verificar la instrucción preparada antes de firmar.** Se exige:
   - `programId === BYTE_PROGRAM`;
   - que `data` mida 33 bytes, empiece con `PLACE_BET_TOKEN`, tenga `option` en el byte 8 y `amount` como u64le en el byte 9, y que ambos coincidan con lo pedido;
   - que los únicos firmantes sean la wallet del bot.

   Si algo no coincide, devuelve `unexpected_instruction` y no firma. No arma instrucciones (ticket): solo controla la que recibe, porque firma con una clave propia algo que viene de la red.

   Prototipo (scratchpad, `buildPlaceBetToken` y JSON de ida y vuelta): discriminador y layout correctos, firmantes `[bot, bot]`, transacción base64 de 580 caracteres (el límite del broadcast es 2000), `verifySignatures()` en true y flags intactos tras `Transaction.from`.
8. **Login.** La firma ed25519 del `message` se hace con `nacl.sign.detached(utf8(message), keypair.secretKey)` y se manda en base64. Prototipo: 88 caracteres (límite 128), y verifica. El token vive solo en memoria. Ante un 401, `PlotSession` vuelve a entrar una vez y repite la llamada una vez. Si sigue fallando, devuelve `ApiFailure`. No hay más reintentos.
9. **Monto.** Es `HOUSE_BOTS_AMOUNT` (entero en unidades base, opcional) o, si no está, `venue.minBet`. Si queda fuera de `[minBet, maxBet]` o supera `maxPool - Σ stake`, el mercado se salta con `limit`. Nunca se recorta en silencio: el servidor también rechaza con `below_min`, `above_max` o `pool_full`, que se mapean a `limit`.
10. **Margen y frecuencia.**
    - `HOUSE_BOTS_POLL_SECONDS` vale 15 por defecto y nunca menos de 15. Cada tick empieza cuando termina el anterior, así que no se superponen.
    - `HOUSE_BOTS_CLOSE_MARGIN_SECONDS` vale 20 por defecto, con un mínimo de 16 porque el servidor exige que falten más de 15 s para el cierre. Se vuelve a chequear justo antes de cada prepare (`closing`).
    - Dentro del tick, los mercados van por cierre más cercano y los dos bots apuestan en paralelo.
11. **Saldos antes del prepare.**
    - USDC con `getParsedTokenAccountsByOwner(wallet, {mint})`: si es menor que el monto, devuelve `insufficient_usdc`.
    - SOL con `getBalance`: si es menor que `HOUSE_BOTS_MIN_SOL_LAMPORTS` (10 000 000 por defecto, 0,01 SOL), devuelve `insufficient_sol`.

    El prepare no revisa el USDC (research §4). Con SOL propio el sponsor no paga rent (`fundRent` devuelve false si `have>=rent`, `managed-intents.ts:192-194`), así que los bots no consumen el cupo del sponsor. Un `preflight_rejected` cubre el resto de los casos.
12. **Errores.** Se mapean así:
    - 409 con mensaje `This bet expired` → `expired`;
    - 409 `market_closed` → `market_closed`;
    - 409 `option_conflict` o `stale_sequence` → `option_conflict`;
    - 409 sin `code` en el prepare → `idempotency_conflict`;
    - 422 `preflight_rejected` → `preflight_rejected`;
    - 422 `below_min`, `above_max` o `pool_full` → `limit`;
    - 5xx o red → `api_unavailable`;
    - RPC caído → `rpc_unavailable`;
    - otros 4xx → `rejected`.

    Cada valor va al `Reporter`, que escribe una línea JSON a stdout por `(bot, mercado, causa)`. Las apuestas hechas también se loguean una vez. Nunca se loguean la clave, el token, el `message` firmado ni la transacción.
13. **Devnet.** Al arrancar y en cada tick se exige que `/config` traiga `network === 'devnet'` y que el RPC devuelva `getGenesisHash() === DEVNET_GENESIS`, como hace `byte-devnet-evidence.ts`. Si no se cumple, se loguea `house_bots_refused` y el proceso sale con código 78, con `RestartPreventExitStatus=78` en la unit. Si `/config` no responde, se salta el tick (`api_unavailable`) y no sale. `HOUSE_BOTS_API_URL` tiene que ser `https://`, salvo `localhost` o `127.0.0.1` para los tests.
14. **Keypairs.** Se leen de `HOUSE_BOTS_KEYPAIR_A_FILE` y `HOUSE_BOTS_KEYPAIR_B_FILE`, en formato `solana-keygen` (JSON de 64 bytes), con `Keypair.fromSecretKey` como en `byte-devnet-evidence.ts:412-416`. Se rechaza el archivo si tiene permisos de grupo u otros (`mode & 0o077`), si las dos wallets son iguales o si no parsea. El error dice qué variable falló, nunca el contenido.
15. **Dónde vive el código.** En `src/house-bots/`, porque es un proceso de larga vida y no un script de un solo uso. El entry es `main.ts`. No importa nada de `src/cloud/` salvo constantes livianas (`src/markets/byte/program.ts` y `LOL_TWITCH_GAME_ID`). Lint, typecheck y `tsconfig` ya cubren `src/`.
16. **Empaquetado.** Corre con `tsx` desde un checkout fijo de `main` en PVE (`npm ci` y `npm run house-bots`). No se agrega al build ni a la imagen Docker. Es el mismo modo que `npm start`, que ya usa tsx, y evita correr el build completo de la UI en PVE.
17. **Despliegue.**
    - Va en `deploy/house-bots/plot-house-bots.service`, un servicio de usuario de `meeting` en PVE con `Restart=on-failure`, `RestartSec=30`, `RestartPreventExitStatus=78` y `EnvironmentFile=%h/.config/plot-house-bots/env`. Las keypairs van en `%h/.config/plot-house-bots/` con modo 600, y los logs se ven con `journalctl --user -u plot-house-bots`.
    - No lleva `tailscale serve` porque no expone ningún puerto.
    - Los pasos (clonar, `npm ci`, `loginctl enable-linger`, `systemctl --user enable --now`, actualizar) van en la doc y en la PR como pasos manuales. Por eso y por el riesgo alto, la PR no se encola.
18. **Analytics.**
    - `houseBotWallets(env = process.env): ReadonlySet<string>` lee `PLOT_HOUSE_BOT_WALLETS` (separada por comas, con trim, y descarta lo que no sea una `PublicKey`).
    - `operationReporter` recibe un quinto parámetro `excludedWallets` con ese valor por defecto, y `intent()` sale antes de la consulta si `actor.wallet` está en el set. `solana-provider.ts` no cambia.
    - Hoy no afecta a Byte (ver "What we're not doing"), y la doc y la PR lo dicen. Configurar la variable en el API es un paso manual opcional.
19. **Demo de la PR (check `PR demo`).** Va en `tests/house-bots.e2e.ts`, un Playwright sin página con `test.skip(!testDatabaseUrl)`, igual que `market-feed.e2e.ts` y `lol-operator.e2e.ts`.
    - Levanta `cloudApp` en proceso con el provider Byte real sobre `byteFixture`, como el harness de `tests/byte-bet-intents.test.ts:28-75`.
    - Registra un mercado LoL Byte, deja que el lifecycle lo cree y escribe la vista con `marketViewRefresher`.
    - Corre `tick` con dos keypairs reales que usan como RPC la conexión del fixture, que ya implementa `getGenesisHash`, `getLatestBlockhash`, `getBalance` y `getParsedTokenAccountsByOwner` (`byte-transport.ts:318-340`).
    - Verifica que haya dos intents `submitted/confirmed` en opciones opuestas y que un segundo `tick` con sesiones nuevas (reinicio) no cree ninguno más.

    Prueba el contrato real de login, feed, prepare, broadcast y submit sin devnet. `byte-bet-intents.test.ts` no se toca: el harness se copia en el e2e, que es el cambio más chico.
20. **Variables de entorno.**
    - Bots: `HOUSE_BOTS_API_URL`, `HOUSE_BOTS_RPC_URL` (obligatoria, sin valor por defecto, como en el script de evidencia), `HOUSE_BOTS_KEYPAIR_A_FILE`, `HOUSE_BOTS_KEYPAIR_B_FILE`, y las opcionales `HOUSE_BOTS_AMOUNT`, `HOUSE_BOTS_POLL_SECONDS`, `HOUSE_BOTS_CLOSE_MARGIN_SECONDS` y `HOUSE_BOTS_MIN_SOL_LAMPORTS`.
    - API: `PLOT_HOUSE_BOT_WALLETS`.

## Design Questions
(ninguna abierta)

## Resolved Design Questions

### DQ1 · ¿Los bots apuestan también en los mercados LoL automáticos que pertenecen a un streamer con cuenta en Plot?
**Decisión del dueño: A. Todos los mercados Byte de LoL, del operador y del streamer.** El filtro de `planBets` no mira `operatorManaged`.

**Rationale.** El problema del ticket es que un viewer nunca ve un mercado abierto ni resuelto, y el resultado esperado pide apostar "en cada mercado que abre la creación automática de LoL". `LolCreation` registra el mercado a nombre del streamer (`operatorManaged=false`) cuando el canal tiene cuenta de streamer con wallet, y a nombre del operador (`operatorManaged=true`) solo cuando no la tiene (`lol-creation.ts:256-262`); es el único camino que crea mercados Byte (los manuales de streamers van al provider PLOT, `app.ts:238`). Filtrar por `operatorManaged` dejaría vacíos justamente los canales registrados. El costo aceptado: en los mercados de un streamer, este cobra su comisión (`streamerBps`) sobre el pozo de la casa y puede cerrarlos, resolverlos o cancelarlos a mano (`/api/plot/manage/action` solo rechaza los `operator_managed`). Es USDC de devnet y la doc lo dice.

**Descartadas.**
- **B. Solo `operatorManaged === true` (lectura literal del ticket).** La plata de la casa quedaría solo en mercados que controla el operador, pero un canal con cuenta de streamer seguiría cerrando vacío, que es el problema que el issue quiere resolver.
- **C. A, más una lista de canales excluidos por variable de entorno.** Da control fino sin redeploy, pero suma una variable y un caso de prueba que hoy nadie pidió. Si hace falta, se agrega después en `planBets` sin cambiar ninguna otra forma.

## Patterns to follow

**Keypair desde archivo y guard de devnet** (actual, `scripts/byte-devnet-evidence.ts:410-439`):
```ts
const keypair=Keypair.fromSecretKey(Uint8Array.from(JSON.parse(await readFile(file,'utf8'))));   // sin mostrar el error de parseo
const connection=new Connection(rpc,'confirmed');
if(await connection.getGenesisHash()!==DEVNET_GENESIS)throw new Error('Not devnet');
```
Propuesto (`main.ts` y `run.ts`):
```ts
if((await stat(file)).mode&0o077)return configError(`${name} must be chmod 600`);
const guardResult=await guard(sessions[0],rpc); // /config network==='devnet' && genesis===DEVNET_GENESIS
if(!guardResult.ok){log({event:'house_bots_refused',reason:guardResult.reason});return 78;}
```

**Firma y confirmación** (actual, `byte-devnet-evidence.ts:107-114`):
```ts
const {blockhash,lastValidBlockHeight}=await connection.getLatestBlockhash('confirmed');
const tx=new Transaction({feePayer,blockhash,lastValidBlockHeight}).add(ix);tx.sign(kp);
const signature=await connection.sendRawTransaction(tx.serialize());
await connection.confirmTransaction({signature,blockhash,lastValidBlockHeight},'confirmed');
```
Propuesto (`bet.ts`: el broadcast lo hace el API, la clave queda en la sesión):
```ts
const tx=new Transaction({feePayer:new PublicKey(session.wallet),blockhash,lastValidBlockHeight}).add(toInstruction(intent.instruction));
session.sign(tx);
const sent=await session.broadcast(intent.id,tx.serialize().toString('base64'));
if(!sent.ok)return failure(sent.error);
const {value}=await rpc.confirmTransaction({signature:sent.value.signature,blockhash,lastValidBlockHeight},'confirmed');
const done=await session.submit(intent.id,sent.value.signature);
```

**Log una vez por causa** (actual, `lol-creation.ts` `logOnce`):
```ts
if(previous?.key===key&&now-previous.at<LOG_DEDUPE_MS)return; this.logged.set(channel,{key,at:now}); write();
```
Propuesto (`run.ts`):
```ts
reporter.once(`${bot}:${marketId}:${outcome.kind==='failed'?outcome.reason:outcome.kind}`,{event:'house_bot_bet',bot,wallet,marketId,...outcome});
reporter.forget(activeMarketIds); // poda al final de cada tick
```

**Harness de cloudApp con Byte falso** (actual, `tests/byte-bet-intents.test.ts:28-75`): `byteFixture()` más `createByteUsdcProvider({database,key:fixture.key,fetch,runtime:{connection,sponsorPool,genesis:DEVNET_GENESIS,…}})`, y `cloudApp(database,{AUTH_ORIGIN,DATABASE_URL},new MarketProviders(plot,[byte])).listen(0)`. Propuesto: lo mismo en `tests/house-bots.e2e.ts`, con `HOUSE_BOTS_API_URL=http://127.0.0.1:<port>` y `rpc=fixture.connection`.

**Exclusión en analytics** (propuesto, `operation-analytics.ts`):
```ts
export function houseBotWallets(env:NodeJS.ProcessEnv=process.env):ReadonlySet<string>{/* split(',') → trim → PublicKey válida */}
export function operationReporter(analytics,database,sponsorPool,program,excludedWallets=houseBotWallets()){
 const intent=async(actor,id,managed)=>{if(actor.wallet&&excludedWallets.has(actor.wallet))return; /* … igual que hoy */};
```
