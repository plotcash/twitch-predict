---
task: issue-110-byte-usdc-adapter
type: spec-tecnica
base_sha: db66773
---

# Spec técnica · Adapter Byte USDC (issue #110)

Referencias: `04-spec-funcional.md` (CA-1…CA-28), research §6, §7 y §9, y las decisiones de `03-design-discussion`.

## 1. Arquitectura

```text
factory ─ createPlotRuntimeFromEnv (1 vez) ─┬─ solanaProviderFromRuntime  → 'solana-devnet'
                                            └─ createByteUsdcProvider     → 'byte-usdc-devnet' (si hay key y génesis devnet)
register (manual / POST /markets / LoL) ─► provider_id = providers.current.config.id   (ya es así; no cambia)
worker/advance ─► providers.get(provider_id).lifecycle  (byteLifecycle: create/exists/landed/read/lock/resolve/cancel/payOut)
UI ─► /api/plot/v1/providers/byte-usdc-devnet/managed-intents[/:id/{submit,reconcile,recover,broadcast}]
   ─► ByteUsdcProvider.invoke(intent.*) ─► ManagedIntents(sponsorPool, buildBytePlaceBet, BYTE_PROGRAM, rentFunding, recovery, rentScope)
UI ─► /api/plot/v1/markets/:b/:p/actions/:intentId/onramp ─► fundMarketIntent ─► byte.fundingTarget + plot.topUpUsdc (existente)
UI ─► /api/plot/v1/account?providerId=byte-usdc-devnet ─► byte.account (posiciones desde intenciones verificadas + entrega observada)
```

Sin migraciones: se usan `plot_twitch_markets.provider_id/provider_market_id` (014), `plot_chain_commands` (004/013), `market_funding_orders` (014) y `plot_managed_intents`/`plot_managed_rent_grants` (007/012, base sponsor), que ya existen. El código anterior ignora `provider_market_id` y las intenciones de otro `program_id`.

## 2. Módulos nuevos

### 2.1 `src/markets/byte/program.ts` (compartido navegador/servidor; sin `node:*`)
Importa `Buffer` de `'buffer'` y `PublicKey`, `TransactionInstruction` y `SystemProgram` de `@solana/web3.js`.
```ts
export const BYTE_PROVIDER_ID='byte-usdc-devnet';
export const BYTE_PROGRAM='24Vpfc8vEZtTnC9yLmbBHx13PyV8aEHVYBF5YE4BgRYK';
export const BYTE_USDC_MINT='4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU';   // === USDC_DEVNET
export const BYTE_TOKEN_PROGRAM='TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA';
export const ATA_PROGRAM='ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL';
export const BYTE_USDC_DECIMALS=6, BYTE_MIN_BET=100_000n;
export const DEVNET_GENESIS='EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG';
export const PLACE_BET_TOKEN=Buffer.from('9f8dd94084a55f84','hex');
export const CLAIM_TOKEN=Buffer.from('74ce1bbfa6130049','hex');
export function associatedTokenAddress(owner:string,mint=BYTE_USDC_MINT):string;          // findProgramAddressSync([owner,TOKEN,mint],ATA) — admite owner fuera de la curva (Swig)
export function betAddress(market:string,bettor:string,nonce:bigint):string;              // ["bet",market,bettor,u64le(nonce)]
export type PlaceBet={market:string;bettor:string;option:number;amount:bigint;nonce:bigint;minWeight:bigint};
export function buildPlaceBetToken(p:PlaceBet):TransactionInstruction;
/** data: disc(8)+option u8+amount u64le+nonce u64le+minWeight u64le = 33 B. Cuentas (9, en orden):
 * market W · mint R · ATA(market) W · ATA(bettor) W · bet W · bettor S+W · payer(=bettor) S+W · Tokenkeg R · System R */
export function decodePlaceBetToken(ix:{programId:string;accounts:{pubkey:string;isSigner:boolean;isWritable:boolean}[];data:string}):PlaceBet; // lanza si algo no es exacto
export function validateBytePlaceBet(ix:ManagedInstruction,request:PlotRequest,marketAccount:string|undefined):void;
/** Cliente (CA-11): decode + market===marketAccount, bettor===request.wallet, option===parameters.option,
 *  amount===BigInt(parameters.amount), nonce===BigInt(parameters.sequence), sin otros firmantes. Lanza Error('Invalid Byte instruction.'). */
export function buildClaimToken(p:{market:string;bettor:string;nonce:bigint;rentPayer:string}):TransactionInstruction;
/** data = CLAIM_TOKEN; cuentas: market W · mint R · ATA(market) W · bet W · bettor W · ATA(bettor) W · rentPayer W · Tokenkeg R (research §9). */
export function createAtaIdempotent(payer:string,owner:string):TransactionInstruction;       // programa ATA, data [1]
```

### 2.2 `src/markets/byte/partner-client.ts`
```ts
export class ByteError extends Error{constructor(readonly kind:'ambiguous'|'rejected'|'mismatch',readonly status:number|null,message:string)}
export type ByteMarket={id:string;title:string;options:string[];currency:string;status:'open'|'resolved'|'invalid';openMs:number;closeMs:number;
  chain:{market:string;settled:boolean};pools:bigint[];total:bigint;winner:number|null;weightNow:bigint|null};
export type ByteConfig={programId:string;cluster:'devnet';usdc:{mint:string;decimals:number;tokenProgram:string};maxBet:bigint;maxPool:bigint};
export class BytePartnerClient{
  constructor(o:{key:string;base?:string;fetch?:typeof fetch;timeoutMs?:number;now?:()=>number});
  config():Promise<ByteConfig>;                         // GET /api/bets/open sin auth, sección sol; caché 60 s; si program/mint/tokenProgram/decimals/cluster ≠ fijados → ByteError('mismatch',503)
  create(body:{title:string;options:[string,string];windowSecs:number;currency:'usdc'},o:{idempotencyKey:string}):Promise<ByteMarket>;
  market(id:string):Promise<ByteMarket>;                // GET /api/partner/markets/{id}; caché 3 s por id
  resolve(id:string,winner:number):Promise<void>;       // POST …/resolve {winner}
  invalidate(id:string,reason:string):Promise<void>;    // POST …/invalidate {reason}
  chainSync(id:string,wallet:string):Promise<void>;     // POST /api/predictions/{id}/chain-sync?wallet= sin auth; best effort, nunca lanza
}
```
- Base: `BYTE_BASE_URL` (por defecto `https://app.bytearena.fun`). Solo `https:`; `http:` solo para `127.0.0.1`/`localhost`. Sin credenciales, query ni hash (patrón de `8e947a0:src/byte.ts`).
- Requests con `Authorization: Bearer <key>` (solo `/api/partner/*`), header `Idempotency-Key` en el create, `AbortSignal.timeout(20_000)` y `redirect:'error'`.
- Clasificación de errores:
  - excepción de red o abort, 5xx, o JSON inválido → `ambiguous`;
  - 4xx → `rejected` con su status.
- El mensaje es propio, por status (tabla del cliente histórico, en inglés). Nunca incluye el cuerpo upstream ni la key.
- Montos: zod acepta un entero seguro o un string decimal y lo normaliza a `bigint`. `winner` es un índice; `weightNow` es opcional.

### 2.3 `src/markets/byte/lifecycle.ts`
```ts
export type ByteLifecycleDeps={database:Database;partner:BytePartnerClient;connection:Pick<Connection,'getAccountInfo'|'getMinimumBalanceForRentExemption'|'getLatestBlockhash'|'sendRawTransaction'|'confirmTransaction'|'getSignaturesForAddress'|'getTransaction'>;
  alert:(event:'create_ambiguous'|'create_mismatch'|'resolve_conflict',m:{broadcaster:string;prediction:string;detail?:string})=>void;now?:()=>number;payout?:BytePayout};
export function byteLifecycle(d:ByteLifecycleDeps):ReconciledPlotMarketChain&{binding(b:string,p:string):Promise<{pm:string;market:ByteMarket;outcomes:string[]}|null>};
```
Marcadores en `plot_chain_commands.signature` para la operación `create`:
- `pm_…`: creado y asociado;
- `ambiguous:<requestId>`;
- `rejected:<pm_…>`: creado, pero no coincide.

- `exists(b,p)`: `provider_market_id IS NOT NULL`.
- `create(input)`:
  1. Lee título y etiquetas del mercado. `requestId=sha256(JSON[namespace,b,p]).hex.slice(0,32)` y `windowSecs=close-now`. Fuera de 60..604800 lanza `ProviderError` local, sin red.
  2. Llama a `partner.config()`; si no coincide, lanza.
  3. Llama a `partner.create({title,options,windowSecs,currency:'usdc'},{idempotencyKey:requestId})`.
  4. Llama a `assertUsdcMarket(m,options)`: `currency==='usdc'`, opciones iguales, 2 pozos, `getAccountInfo(m.chain.market).owner===BYTE_PROGRAM` y `getAccountInfo(ATA(market)).owner===Tokenkeg`.
  5. Si pasa, hace `UPDATE … SET provider_market_id=$pm WHERE … AND provider_market_id IS NULL` y devuelve `pm`. Si no actualiza ninguna fila, alerta `create_mismatch` y devuelve `rejected:pm`.
  6. Si `assertUsdcMarket` falla, alerta `create_mismatch` y devuelve `rejected:pm`.
  7. Si hay `ByteError ambiguous`, alerta `create_ambiguous` y devuelve `ambiguous:<requestId>` (sin lanzar).
  8. Si hay `rejected`, lanza: `send` deja `sent_at` y `claim` reintenta pasados 120 s (CA-8).
- `landed(sig)`: siempre `true`. Ningún marcador habilita un reenvío automático; el único reenvío es el del operador (§2.4).
- `read(b,p)`: `partner.market(pm)`. El mapeo:
  - `open` con `now<closeMs` → `open`;
  - `open` con `now>=closeMs` → `locked`;
  - `resolved` → `resolved` con `winner=outcomes[m.winner]`;
  - `invalid` → `canceled`.

  Además `pool=m.total` y `sides` = cantidad de pozos mayores que 0. Sin `pm`, lanza `ProviderError('Market not created',409)`.
- `lock()`: no-op y devuelve `undefined` (CA-20).
- `resolve(b,p,winner)`: `partner.resolve(pm,outcomes.indexOf(winner))`. Un 409 dispara `resolve_conflict` y relanza.
- `cancel(b,p)`: `partner.invalidate(pm,'plot_canceled')`.
- `payOut`: delega en `BytePayout` (§2.6).
- La alerta la cablea el provider: `console.error(JSON.stringify({event:'byte_'+event,broadcaster,prediction}))` más `analytics.fact('market_create_ambiguous',…)` solo para `create_ambiguous`. Hay que agregar `market_create_ambiguous:MarketFact` a `FactEvents` en `src/analytics/events.ts`.

### 2.4 `src/markets/byte/ambiguous.ts` + `scripts/byte-ambiguous.ts`
```ts
export async function associateByteMarket(d:{database:Database;partner:BytePartnerClient;connection:…},m:{broadcaster:string;prediction:string;pm:string}):Promise<void>;
export async function declareByteMarketAbsent(database:Database,m:{broadcaster:string;prediction:string}):Promise<void>;
```
- `associate`: exige un comando `create` con firma `ambiguous:%` y `provider_id='byte-usdc-devnet'`, y un `pm` con formato `^pm_[A-Za-z0-9_-]{1,64}$`. Corre `partner.market(pm)` y `assertUsdcMarket` con las mismas opciones. En una transacción hace `UPDATE provider_market_id … WHERE provider_market_id IS NULL` (el índice único 014 impide asociar el mismo `pm` a otro mercado; ese error se traduce a `pm already linked`) y `UPDATE plot_chain_commands SET signature=pm`.
- `absent`: `DELETE FROM plot_chain_commands WHERE operation='create' AND signature LIKE 'ambiguous:%'` para ese mercado. El próximo ciclo reserva y envía una sola vez; si vuelve a ser ambiguo, queda marcado otra vez.
- CLI: `npx tsx scripts/byte-ambiguous.ts associate <broadcaster> <prediction> <pm_…>` o `absent <broadcaster> <prediction>`. Usa `cloudConfig()` (DB y namespace) y lee la key del entorno. Imprime solo el resultado.

### 2.5 `src/markets/byte-provider.ts`
```ts
export type ByteRuntime={connection:Connection;sponsorPool:Pool;rentFunding:ManagedRentFunding;managedRecovery?:ManagedIntentRecovery;sponsor:Keypair;genesis:string};
export function createByteUsdcProvider(d:{database:Database;key:string;runtime:ByteRuntime;env:NodeJS.ProcessEnv;analytics?:Analytics;fetch?:typeof fetch;now?:()=>number}):MarketProvider;
```
- `config`: `{id:'byte-usdc-devnet',network:'devnet',asset:{id:BYTE_USDC_MINT,symbol:'USDC',decimals:6},execution:'solana',program:BYTE_PROGRAM,mint:BYTE_USDC_MINT}`. Si `runtime.genesis!==DEVNET_GENESIS`, lanza al construir. Construir no hace llamadas de red.
- `marketIdentity`: `twitchMarketHash`.
- `marketView(b,p)`: usa `binding` + `config()`. Devuelve:
  - `chainStatus` según `read`;
  - `options[i]={id:outcomes[i],optionIndex:i,stake:pools[i]}`;
  - `streamerBps:0`, `treasuryBps:0`, `streamerFee:null`, `treasuryFee:null`;
  - `venue:{by:'Byte',account:market.chain.market,minBet:'100000',maxBet,maxPool}`.
- `account(wallet,markets)`:
  1. `balance` = `usdcBalanceUnits(connection,wallet)`.
  2. Intenciones: `SELECT * FROM plot_managed_intents WHERE wallet=$1 AND program_id=BYTE_PROGRAM AND operation='place_prediction' AND status IN ('submitted','confirmed')`. Se decodifican con `decodePlaceBetToken`.
  3. Las intenciones se agrupan por `accounts[0]` y se cruzan con `binding()` de cada mercado de `markets`.
  4. Cada posición queda así:
     - `optionIndex` y `optionId` de la apuesta;
     - `stake` = suma de montos;
     - `sequence` = cantidad de apuestas, es decir el próximo nonce;
     - `chainStatus` según `read`.
  5. Entrega, solo con el mercado terminado. Por cada `bet`, `getAccountInfo`:
     - si existe, la apuesta no está cobrada;
     - si está cerrada, se toma la última firma de `getSignaturesForAddress(bet)` y se calcula el delta USDC de `ATA(bettor)` con `getTransaction` (pre/post token balances). Ese valor se cachea en memoria por PDA.
  6. Con eso se arman `payout` y `claimed`:
     - anulado: `payout=stake` y `claimed` = todas las `bet` cerradas;
     - resuelto y perdido: `payout='0'` y `claimed=true`;
     - resuelto y ganado: `payout` = suma observada si todas las `bet` están cerradas; si no, `null` y `claimed=false`.
  7. `readStatus='confirming'` si hay alguna intención `submitted`, o si la posición de algún mercado con apuestas de la wallet no se pudo leer; si no, `finalized`.
     - Los mercados candidatos son los de Plot con `provider_market_id` que estaban abiertos (`created_at`/`closes_at`, con margen de reloj) cuando se preparó alguna de esas apuestas; solo esos se consultan a Byte.
     - Cada mercado se lee por separado. Cada apuesta pertenece a la cuenta on-chain de su mercado (`accounts[0]`): se juntan las cuentas de los mercados leídos bien y, si alguna cuenta con apuestas queda sin cubrir, `confirming`.
     - Si falla la lectura de un mercado candidato donde la wallet no apostó (otro mercado abierto en la misma ventana), no cambia `readStatus`.
- `invoke(action,actor,input)`: `requireWallet` como en solana-provider; streamer → 403.
  - `intent.prepare`: usa el mismo zod `place_prediction` que solana-provider, `recoverIntentOwner(sponsorPool,'plot_managed_intents',…)` y `managed.prepare`. `claim` responde 404.
  - `intent.get` / `intent.recover` / `intent.reconcile`: los de `ManagedIntents`.
  - `intent.submit`:
    1. Si la intención quedó abandonada (`abandoned()`), responde `{signature:null,status:'failed'}`. `abandoned()` marca `failed` una intención `prepared` sin firma y vencida cuya cuenta `bet` no tiene ninguna tx exitosa; ignora las firmas con `err`.
    2. Si la tx de la firma aterrizó con `meta.err`, lleva exactamente la instrucción de la intención (misma verificación que una apuesta exitosa: firmada por la wallet, dentro de la ventana de la intención) y la cuenta `bet` no tiene ninguna tx exitosa, la intención pasa a `failed` con esa firma y responde `{signature,status:'failed'}`.
    3. Si no, `managed.submit(user,id,signature)` y después `partner.chainSync(pm,wallet)` (best effort).
  - `intent.broadcast` (CA-14): body `{transaction}` en base64 de hasta 2000 caracteres.
    1. `Transaction.from` con `verifySignatures()` y `feePayer===wallet`.
    2. Exactamente 1 instrucción, igual (programa, cuentas y data) a la de la intención `prepared` y no vencida.
    3. `sendRawTransaction` (preflight `confirmed`).
    4. Devuelve `{signature}`.

    No marca la intención; el cliente llama después a `/submit`.
  - Cualquier otra acción → `ProviderError('Not supported by this provider',404)`.
- `buildBytePlaceBet` es la función `build` de `ManagedIntents`:
  1. Busca el mercado: `SELECT broadcaster,prediction,outcomes,provider_market_id FROM plot_twitch_markets WHERE namespace=$1 AND provider_id=$2 AND phase='open' AND closes_at>now()+interval '15 seconds' AND provider_market_id IS NOT NULL` y filtra por `twitchMarketHash===marketIdentity`. Si no hay ninguno, `ProviderError('This market is closed.',409,'market_closed')`.
  2. `partner.market(pm)` debe dar `status==='open'` y `closeMs>now+15s`.
  3. `config()`:
     - si no coincide, `503 'Byte bets are paused.'`;
     - si falla, `503 'Byte is not available right now. Nothing was charged.'`.
  4. Monto:
     - `amount<100000` → `422 below_min`;
     - `amount>maxBet` → `422 above_max`;
     - `total+amount>maxPool` → `422 pool_full`.
  5. `option<outcomes.length`. Si el usuario ya tiene intenciones `submitted/confirmed` en ese mercado con otra opción → `409 option_conflict`.
  6. `nonce=BigInt(sequence)` debe ser igual a la cantidad de esas intenciones y `getAccountInfo(betAddress)` debe ser nulo. Si no → `409 stale_sequence`.
  7. `minWeight = market.weightNow ?? 0n`.
  8. Devuelve `{transaction:new Transaction().add(ix),lastValidBlockHeight:0,newAccounts:1,rentLamports:BigInt(await getMinimumBalanceForRentExemption(146))}`.
- `ManagedIntents` del provider: `new ManagedIntents(sponsorPool,buildBytePlaceBet,connection,new PublicKey(BYTE_PROGRAM),undefined,runtime.rentFunding,runtime.managedRecovery,rentScope)` con `rentScope=p=>sha256hex(`${marketIdentity}:${sequence}`)`. Así hay una recarga de rent por cada cuenta `bet`.
- `fundingTarget(actor,market,intentId)` (CA-21/22):
  1. Busca la intención por `id` y `wallet=actor.wallet` (uuid; si no existe → 404).
  2. Exige `program_id=BYTE_PROGRAM`, `status='prepared'`, `expires_at>now()` y `accounts[0]===binding(market).market.chain.market`. Si no → `ProviderError` 404, 409 o 422.
  3. Devuelve `{mint:BYTE_USDC_MINT,requiredUnits:amount}`.
- `paymentBalance`: el balance USDC. `blockhash`: el de `connection`. `packages`: `{offers:[]}`. `managedWalletConfig` y `onramp` responden 404. `close`: no-op (el pool es del runtime PLOT).

### 2.6 `src/markets/byte/payout.ts`
```ts
export type BytePayout=(b:string,p:string,o:{single:boolean;canRun:()=>Promise<boolean>})=>Promise<number>;
export function bytePayout(d:{database:Database;sponsorPool:Pool;connection:…;sponsor:Keypair;binding:…;graceMs?:number/*600_000*/;now?:()=>number}):BytePayout;
```
1. Lista las `bet` de intenciones Plot `submitted/confirmed` del mercado (`accounts[0]===chain.market`) y conserva las que siguen abiertas (`getAccountInfo`).
2. Si no queda ninguna, devuelve 0.
3. Si `now - chain_settled_at < graceMs`, devuelve la cantidad pendiente sin enviar nada.
4. Si no, por cada `bet` (de a una si `single`, de a 4 si no) arma una tx `feePayer=sponsor` con `[createAtaIdempotent(sponsor,bettor), buildClaimToken({market,bettor,nonce,rentPayer:bettor})]`, la firma con el sponsor, la envía y la confirma (`confirmed`).
5. Devuelve la cantidad de `bet` que siguen abiertas. Un error en una tx no frena las demás (patrón `payFinishedMarkets`).

## 3. Cambios en módulos existentes

| Archivo | Cambio |
|---|---|
| `src/markets/provider.ts` | `ProviderAction` suma `'intent.broadcast'`. `MarketView` suma `venue?:{by:string;account:string;minBet:string;maxBet:string;maxPool:string}`. |
| `src/markets/factory.ts` | Pseudocódigo de §3.1. |
| `src/markets/read.ts` | `providers.get` dentro de try: si el proveedor falta, el mercado sale sin cadena y con `asset:null` (CA-28). Suma `venue:chain?.venue??null` a la salida. |
| `src/cloud/plot/runtime.ts` | `createPlotRuntime` también devuelve `rentFunding` (el objeto que hoy se pasa a `ManagedIntents`), `managedRecovery`, `sponsor` y `genesis`. |
| `src/cloud/plot/managed-intents.ts` | El constructor suma un 8.º parámetro opcional, `rentScope?:(parameters:unknown)=>string`, que por defecto es `marketIdentity`. `prepare` usa `rentScope(request.parameters)` en `fundRent`. `warm` no cambia. Sin cambios de esquema. |
| `src/cloud/provider-router.ts` | (1) `/config`, `/packages` y `/account` sin `providerId` usan `providers.plot??providers.current`. (2) Rutas `/providers/:providerId/managed-intents` (POST prepare), `/:id` (GET), `/:id/submit`, `/:id/reconcile`, `/:id/recover` con `managed:true`, y `/:id/broadcast` → `intent.broadcast`. (3) En `invoke`, si existe `req.params.providerId` (zod `^[a-z0-9-]{1,64}$`), el target es `providers.get(id)`. `POST /markets` sigue usando `providers.current.config.id`. |
| `src/analytics/events.ts` | Suma `market_create_ambiguous:MarketFact`. |
| `src/plot/plot-read-client.ts` | Parsea opcionales `providerId` (string ≤64), `asset` (`{id,symbol,decimals 0..18}`) y `venue` (strings enteros; si es inválido, `null`). `PlotReadMarket` suma esos campos opcionales. |
| `src/plot/plot-account-client.ts` | `PlotAccountClient(transport,wallet,providerId?)` → `/api/plot/v1/account?providerId=`. |
| `src/plot/managed-wallet.ts` | `ManagedIntentClient` suma un último parámetro opcional `path=MANAGED_INTENTS_PATH`, usado en prepare, submit y reconcile. La `storageKey` no cambia: el llamador pasa un scope distinto. |
| `src/plot/client-controller.ts` | Carriles por proveedor (§4). |
| `src/plot/phantom-instruction-client.ts` (nuevo) | `PhantomInstructionClient implements ManagedWalletClient` (§4). |
| `src/ui/components/bet-sheet.tsx` | Variante con `market.venue` (§5). |
| `src/ui/components/bet-top-up-sheet.tsx` (nuevo) | Sheet "Pay by card" para la apuesta (§5). |
| `src/ui/plot-market-panel.tsx` | Asset por mercado, posiciones de todos los carriles, flujo de recarga. Props `managed.email` y `managed.checkout`; `PlotMarketPanel` los pasa desde `useManagedWallet()`. |
| `src/ui/components/plot-resolution-card.tsx` | Prop opcional `paidBy?:string`, con los textos de 04 §2.5. No se tocan las líneas de `incentive`/`IncentiveResult`. |
| `.env.example`, `BYTE_MARKETS.md`, `docs/deployment/byte-usdc.md` (nuevo), `docs/plot-provider-design.md` | §8. |

No se tocan `src/ui/components/optimistic-incentive.tsx`, el cableado de incentivos, `.github/workflows/`, `migrations/` ni `scripts/e2e-server.ts`.

### 3.1 Factory
```ts
const KNOWN=['solana-devnet','byte-usdc-devnet'];
const wanted=env.PLOT_MARKET_PROVIDER??'solana-devnet';
if(!KNOWN.includes(wanted))throw new Error(`Unknown PLOT_MARKET_PROVIDER: ${wanted}`);
const key=env.PLOT_BYTE_API_KEY||env.BYTE_API_KEY;
if(wanted==='byte-usdc-devnet'&&!key)throw new Error('byte-usdc-devnet requires PLOT_BYTE_API_KEY');
const runtime=await createPlotRuntimeFromEnv(database,env);
const plot=solanaProviderFromRuntime(database,env,runtime,analytics);
let byte:MarketProvider|null=null;
if(key){
  if(runtime.genesis!==DEVNET_GENESIS){if(wanted==='byte-usdc-devnet')throw new Error('byte-usdc-devnet requires Solana devnet');console.error('Byte provider disabled: not devnet');}
  else byte=createByteUsdcProvider({database,key,runtime,env,analytics});
}
return wanted==='byte-usdc-devnet'?new MarketProviders(byte!,[plot]):new MarketProviders(plot,byte?[byte]:[]);
```
Para testearla sin RPC, `createMarketProviders` acepta un 4.º parámetro opcional `deps={runtime?:…}`.

## 4. Cliente (navegador)

- `PlotClientController` mantiene `lanes:Map<providerId,{account:PlotAccountClient;intents:ManagedIntentClient}>`, además del carril por defecto que existe hoy.
- Un mercado usa el carril por defecto si `!market.providerId` o si `market.providerId===config.id` (PLOT).
- Con `market.providerId==='byte-usdc-devnet'` usa el carril Byte, que se crea en `loginWithSession` cuando hay `client` o `signer`:
  - `account=new PlotAccountClient(transport,wallet,'byte-usdc-devnet')`;
  - `intents=new ManagedIntentClient(store,transport,scope+'.byte-usdc-devnet',wallet,client??new PhantomInstructionClient(signer,transport,wallet),(ix,req)=>validateBytePlaceBet(ix,req,marketByIdentity(req)?.venue?.account),'/api/plot/v1/providers/byte-usdc-devnet/managed-intents')`.
- Otro `providerId` desconocido es solo lectura (no apostable).
- `snapshot` suma `accounts:Record<string,PlotAccount|null>`. `account` sigue siendo el carril por defecto, así `onAccount` y el header no cambian.
- `refresh` lee el carril Byte solo si hay mercados Byte.
- `intent` es la del carril con operación pendiente; si no hay, la del último usado. `predictionAvailable` y `preparePrediction` usan la cuenta del carril del mercado.
- `warmPrediction` no aplica a carriles no PLOT.
- `preparePrediction` en Byte exige `market.venue` y valida min, max y pozo con los mismos mensajes que el sheet.
- `PhantomInstructionClient.executeInstructions([ix],{onPrepared})`:
  1. `GET /api/managed-wallet/blockhash`.
  2. Arma `Transaction({feePayer:wallet,recentBlockhash})` con esa única instrucción y llama a `signer.signTransaction(tx)`.
  3. Verifica que la tx firmada tenga 1 instrucción idéntica y la firma del fee payer.
  4. `sig=bs58(tx.signature)` y `await onPrepared(sig)`.
  5. `POST …/providers/byte-usdc-devnet/managed-intents/:id/broadcast {transaction}`. El `id` sale de `idempotencyKey` `plot-intent-<id>`.
  6. Devuelve `{hash:sig}`.

  `lookup(ref)` devuelve `{sent:true,hash:ref}`. `pay` lanza.

## 5. UI

- **`BetSheet`** (`market.venue` presente):
  - Sin `plotEstimate` ni porcentaje de comisión.
  - Filas `.phone-bet-estimate`: "Your bet", "Limits", "Closes", "Network fee", y la nota (textos de 04 §2.3).
  - `disabled` si `value<min||value>max||value>maxPool-total`, con un mensaje `role="alert"`.
  - Prop nueva `onTopUp?:(amount:string)=>void`. Si está presente y `overBalance`, el botón principal pasa a `Add {missing} USDC by card` (`missing=max(value-balance,1 USDC)`, solo estimativo) y llama a `onTopUp`.
  - Reusa `Sheet`, `AmountField` y `Button` (44 px, tono de la opción).
- **`BetTopUpSheet`**: `{order,amount,stage:'waiting'|'arrived'|'closed'|'timeout',busy,onConfirm,onClose,children}`.
  - Título `Pay {amountUsd} USD by card` y el texto de 04 §2.4.
  - `.onramp-frame` con `children`, que es el `checkout(order)` inyectado.
  - Estados con `role="status"`. En `arrived`, un solo botón principal `Confirm bet {amount} USDC`.
- **Panel**: `topUp(amount)` en `run(…)` protegido por `busy`.
  1. `controller.preparePrediction` sin firmar.
  2. `POST /api/plot/v1/markets/:b/:p/actions/:intentId/onramp {receiptEmail:managed.email}`:
     - 200 → sheet;
     - 409 `enough_usdc` → `confirm` directo;
     - 409 `Market is closed` → `closed`.
  3. Poll a `/api/managed-wallet/usdc-balance` cada 4000 ms, hasta 30 min:
     - si el saldo alcanza el monto → `arrived`;
     - si el mercado deja de estar disponible (`predictionAvailable` falso) → `closed`.
  4. `onConfirm`: `preparePrediction` (clave nueva) y `signAndSubmitIntent`.

  Sin `managed.email` o sin `managed.client` no se pasa `onTopUp`.
- **Tarjetas y recibos**: `asset=market.asset??config.asset`. "My bets" junta las posiciones de `snapshot.accounts` y las ordena por fecha. `PlotResolutionCard` recibe `paidBy={market.venue?.by}`.
- **CSS**: reusar las clases `phone-*`, `.onramp-sheet` y `.onramp-frame`. Si hace falta CSS, va en `public/mobile-app.css`, sin colores nuevos.

## 6. Seguridad

- La key solo vive en el servidor (`PLOT_BYTE_API_KEY`/`BYTE_API_KEY`). No va en `ProviderConfig`, respuestas, logs ni mensajes de `ByteError`.
- El bundle web no importa `partner-client.ts`. Un test recorre los imports de `src/ui/**` y `src/plot/**` y falla si alguno alcanza `src/markets/byte/partner-client.ts`, `lifecycle.ts`, `payout.ts` o `byte-provider.ts`. Del lado web solo se permite `src/markets/byte/program.ts` (CA-27).
- Programa, mint, token program, decimales y génesis devnet quedan fijos en código. La config pública solo aporta topes; si contradice lo fijado, se falla cerrado.
- Doble validación de la instrucción (cliente y servidor) y verificación en cadena antes de contar una apuesta. Intenciones con vencimiento de 5 min, idempotentes por usuario y clave.
- `intent.broadcast` solo difunde bytes firmados que contienen exactamente la instrucción persistida, con la wallet de la sesión como fee payer.
- El cobro de respaldo firma solo con el sponsor como fee payer. El destino de los fondos lo fija el programa (`bet.bettor`); Plot no puede redirigirlos.
- Rent: límites existentes de `ManagedRentFunding` (por usuario, global y cantidad de cuentas).
- Script de evidencia y CLI de operador: devnet obligatorio (génesis), la key solo por entorno y nunca se imprime.

## 7. Transporte Byte de prueba: `tests/fixtures/byte-transport.ts`

```ts
export type ByteFixtureState={markets:FixtureMarket[];balances:Record<string,bigint>;accounts:Map<string,{owner:string;data?:Buffer}>;
  transactions:Map<string,VersionedTransactionResponse>;failNext?:{create?:'timeout'|500|409|'wrong-currency'|'wrong-owner';resolve?:409};
  config?:Partial<{programId:string;mint:string;tokenProgram:string;decimals:number;maxBet:number;maxPool:number}>;calls:string[]};
export function byteFixture(state?:Partial<ByteFixtureState>):{state:ByteFixtureState;fetch:typeof fetch;connection:FakeConnection;key:'byte-test-only'};
export function swigExecution(ix:TransactionInstruction,wallet:string):VersionedTransactionResponse; // tx con la ix en innerInstructions de un call Swig
```
- `fetch` atiende:
  - `/api/bets/open`, con la config real de research §7, sobrescribible;
  - `/api/partner/markets` (POST): exige `Bearer byte-test-only`, `currency==='usdc'`, 2 opciones y `windowSecs` en rango; crea una cuenta market del programa y su ATA USDC en `accounts`;
  - `GET /{id}`, `/resolve`, `/invalidate` y `chain-sync`.

  Registra cada llamada en `calls` sin headers.
- `connection.sendRawTransaction`: `Transaction.from` + `verifySignatures()`. Cada instrucción tiene que ser:
  - **PlaceBetToken**: programa, discriminador, 33 B, `PublicKey.isOnCurve`/PDA `bet` recalculado, ATA(market) y ATA(bettor) recalculados, mint `4zMMC9…`, Tokenkeg, System, bettor y payer firmantes, `100000≤amount≤maxBet`, `total+amount≤maxPool`;
  - **ClaimToken**, con cuentas recalculadas y la `bet` existente;
  - **ATA CreateIdempotent**.

  Cualquier otra cosa lanza `Error('fixture rejected: <motivo>')`. Si la acepta, actualiza pozos y saldos, crea o cierra la cuenta `bet` y guarda un `VersionedTransactionResponse` con pre/post token balances.
- También implementa `getAccountInfo`, `getMinimumBalanceForRentExemption` (146 → 1_906_800), `getBalance`, `getLatestBlockhash`, `confirmTransaction`, `getSignatureStatuses`, `getTransaction`, `getSignaturesForAddress`, `getParsedTokenAccountsByOwner` y `getGenesisHash`.
- Sin red: cualquier URL que no sea Byte lanza.

## 8. Configuración y documentación

- `.env.example`: deja `PLOT_MARKET_PROVIDER=solana-devnet` y agrega, comentados, `# PLOT_MARKET_PROVIDER=byte-usdc-devnet`, `# PLOT_BYTE_API_KEY=` y `# BYTE_BASE_URL=https://app.bytearena.fun`.
- `BYTE_MARKETS.md`: reescrito para USDC.
  - Proveedor, variables, topes, ciclo de creación, ambigüedad y CLI, apuesta, recarga, entrega y respaldo.
  - Limitaciones: Phantom deep link sin firma de transacciones; `sponsor-bet` sin usar; ventana on-chain abierta tras `locked`.
  - Se quita la referencia a `partner-markets.md`.
- `docs/deployment/byte-usdc.md`:
  - variables por servicio (API y worker necesitan la key; Vercel no);
  - pasos de habilitación: 1) evidencia devnet revisada, 2) OK explícito del usuario, 3) operador cambia `PLOT_MARKET_PROVIDER` en el entorno seguro y reinicia API y worker;
  - rollback: volver a `solana-devnet` **manteniendo la key** mientras haya mercados Byte sin liquidar. No revertir el código por debajo de esta PR con mercados Byte vivos: el código anterior responde 503 en ellos;
  - checklist de evidencia (los 7 puntos de 03 §(c)).
- `docs/plot-provider-design.md`: una línea con los IDs válidos.

## 9. CA → test

| CA | Test | Tipo |
|---|---|---|
| CA-1 | `tests/byte-factory.test.ts` · "defaults to solana-devnet" + `/config` devuelve PLOT con Byte por defecto | unit |
| CA-2 | `tests/byte-factory.test.ts` · selección, sin key, no devnet, valor desconocido, Byte como otro | unit |
| CA-3 | `tests/byte-lifecycle.test.ts` · "creates a USDC market and stores pm_" | unit+pg |
| CA-4 | `tests/byte-mixed.test.ts` · "streamer POST /markets, manual create and LoL register with the current provider" | unit+pg |
| CA-5 | `tests/byte-lifecycle.test.ts` · "wrong currency/options/owner is never linked nor resent" | unit+pg |
| CA-6 | `tests/byte-lifecycle.test.ts` · "ambiguous create is never resent and ends never_created" | unit+pg |
| CA-7 | `tests/byte-ambiguous.test.ts` | unit+pg |
| CA-8 | `tests/byte-lifecycle.test.ts` · "a 4xx create is retried after 120 s" | unit+pg |
| CA-9 | `tests/byte-program.test.ts` (layout) + `tests/byte-bet-intents.test.ts` · prepare y rechazos | unit / unit+pg |
| CA-10 | `tests/byte-bet-intents.test.ts` · topes, config ilegible/contradictoria; `tests/byte-partner-client.test.ts` · mismatch | unit+pg / unit |
| CA-11 | `tests/byte-program.test.ts` · `validateBytePlaceBet` mutaciones; `tests/byte-client.test.ts` · no llama a la wallet; `tests/byte-usdc-bet.e2e.ts` · "tampered instruction is never signed" | unit / E2E |
| CA-12 | `tests/byte-bet-intents.test.ts` · submit top-level y Swig; tx con error o fuera de ventana | unit+pg |
| CA-13 | `tests/byte-usdc-bet.e2e.ts` · "managed bet in USDC at 360 and 320" | E2E |
| CA-14 | `tests/byte-phantom-client.test.ts` + `tests/byte-bet-intents.test.ts` · broadcast | unit / unit+pg |
| CA-15 | `tests/byte-client.test.ts` · Phantom sin signer: carril Byte solo lectura; `tests/byte-usdc-bet.e2e.ts` · aviso "Open in Phantom" a 360 | unit / E2E |
| CA-16 | `tests/byte-lifecycle.test.ts` · resolve tras closeMs, 409 alerta | unit+pg |
| CA-17 | `tests/byte-lifecycle.test.ts` · invalidate (cancelado, vacío, un lado, timeout) | unit+pg |
| CA-18 | `tests/byte-provider-account.test.ts` (payout/claimed) + `tests/byte-usdc-bet.e2e.ts` · "settlement states at 360 and 320" | unit+pg / E2E |
| CA-19 | `tests/byte-payout.test.ts` | unit+pg |
| CA-20 | `tests/byte-lifecycle.test.ts` · lock no-op; `tests/byte-bet-intents.test.ts` · prepare en locked → 409 | unit+pg |
| CA-21 | `tests/byte-funding.test.ts` + `tests/byte-usdc-bet.e2e.ts` · "short balance tops up by card and confirms again" | unit+pg / E2E |
| CA-22 | `tests/byte-funding.test.ts` · rechazos y enough_usdc; `tests/byte-usdc-bet.e2e.ts` · doble toque, cierre en recarga | unit+pg / E2E |
| CA-23 | `tests/byte-mixed.test.ts` · "PLOT position keeps resolving and paying after switching" | unit+pg |
| CA-24 | `tests/byte-program.test.ts` · "fixture rejects bad signature/program/PDA/mint/amount"; suite completa en T15 | unit |
| CA-25 | `tests/byte-devnet-evidence.test.ts` (transporte falso); evidencia real pendiente del operador | unit |
| CA-26 | `tests/byte-docs.test.ts` | unit |
| CA-27 | `tests/byte-partner-client.test.ts` · key fuera de errores y logs; `tests/byte-docs.test.ts` · ningún import web alcanza el cliente partner | unit |
| CA-28 | `tests/byte-factory.test.ts` · Byte caído → PLOT OK, 503 Byte, worker sigue; `tests/byte-provider-account.test.ts` · proveedor ausente en `readMarkets` | unit+pg |

Convenciones: `node:test` + `assert/strict`. Los tests con base usan `sqlOptions`/`withDatabase` y `initializeManagedIntents(database.pool)` como sponsor pool, como en `tests/plot-managed-*.test.ts`. Como `plot_managed_intents` no tiene namespace, usan wallets y usuarios únicos por test.

## 10. E2E sin red externa

- `scripts/e2e-server.ts` no cambia: inyecta un `fixtureProvider` PLOT del que dependen las demás suites.
- El E2E USDC usa el patrón de `tests/plot-market-onchain.e2e.ts`:
  - bundle esbuild de un harness nuevo `tests/fixtures/byte-market-harness.tsx`, que renderiza `PlotMarketExperience` con un `ManagedWalletClient` falso (registra en `window.byteTestInstructions` las instrucciones que recibe y devuelve una firma de 88 caracteres), `managed.email='buyer@example.com'` y `checkout={order=><p data-testid="checkout">Checkout {order.orderId}</p>}`;
  - `page.route('**/api/plot/v1/**')` y `'**/api/managed-wallet/**'` servidos desde un estado en el proceso de test.
- Estado de la ruta:
  - mercado `providerId:'byte-usdc-devnet'`, `asset:{id:'4zMMC9…',symbol:'USDC',decimals:6}` y `venue:{by:'Byte',account:<pubkey>,minBet:'100000',maxBet:'25000000',maxPool:'500000000'}`;
  - un mercado PLOT;
  - `/account` (PLOT) y `/account?providerId=byte-usdc-devnet` con saldo USDC mutable;
  - `/providers/byte-usdc-devnet/managed-intents`, que devuelve la instrucción de `buildPlaceBetToken` para la wallet del test (o una alterada en el caso de CA-11);
  - `/submit` y `/reconcile`;
  - `/markets/:b/:p/actions/:id/onramp` cuenta las órdenes;
  - `/api/managed-wallet/usdc-balance`;
  - `/api/managed-wallet/blockhash`.
- Viewports 360×800 y 320×740. Verifica `scrollWidth<=clientWidth` y alto de botones ≥ 44 px.
