---
task: issue-124-byte-live-e2e
type: spec-tecnica
functional: 04-spec-funcional.md
design: 03-design-discussion-byte-live-e2e.md
---

# Spec técnica: flujo Byte en el live suite (#124)

## Restricción de verificación

El agente **nunca** corre `npm run test:live`, el script de evidencia ni nada que firme en devnet. Los CA del live suite se verifican con:

1. `npm run typecheck` (el `tsconfig.json` incluye `tests/**/*.ts`, o sea `tests/live/*.ts`) y `npm run lint`.
2. Unit tests `node:test` de los helpers puros: `npx tsx --test tests/plot-live-markets.test.ts tests/plot-live-byte-config.test.ts tests/plot-live-bet-step.test.ts` (no necesitan base de datos).
3. `npx playwright test -c playwright.live.config.ts --list` sin variables `PLOT_*`: carga los specs (ejecuta su nivel superior) sin abrir navegadores.

El arreglo de UI se verifica con unit test y E2E de harness: `INSTABOX_HEADLESS=1 bash scripts/with-postgres.sh npx playwright test tests/byte-streamer-console.e2e.ts tests/plot-manager-layout.e2e.ts`.

## Forma de los datos

El spec vive fuera de la app y necesita leer de ella: proveedor del mercado, vínculo con Byte, bounty por opción, stake por opción, cierre y saldo USDC del viewer.

- **Forma A (descartada): cada spec raspa la UI.** El proveedor sale de `USDC to bet` / `PLOT to bet` (visible recién al abrir el sheet, después de gastar la creación); el stake de No y el saldo no tienen un lugar estable en pantalla; dos specs repiten esperas con `reload`.
- **Forma B (elegida): un observador de respuestas por página + helpers puros.** `watchApp(page)` es el único dueño del estado leído: escucha las respuestas `GET /api/plot/v1/markets` y `GET /api/plot/v1/account?providerId=byte-usdc-devnet` que la app ya pide, y guarda el último snapshot. Quien llama pregunta `market(title)` y `usdcBalance()`; no conoce URLs, formatos ni el token. El parseo y la aritmética de montos son puros (`markets.ts`, `byte-config.ts`) y tienen unit tests, como `bet-step.ts`.

Estado y dueño único:

| Estado | Dueño | Lo escribe | Lo leen |
|---|---|---|---|
| Último snapshot de mercados por página | `watchApp` (closure por página) | listener `response` | `createMarket`, specs vía `market(title)` |
| Último saldo USDC del viewer | `watchApp` del viewer | listener `response` | spec Byte (test B) |
| Config Byte del suite | `byteLiveConfig(process.env, repoRoot)` al cargar el spec | una vez | spec Byte |
| Clave privada de la contraparte | `placeCounterBet` (variable local, nunca sale de la función) | lectura del archivo | nadie más |

## Interfaces

### `tests/live/markets.ts` (nuevo, puro, sin imports de Playwright)

```ts
import {formatAssetAmount} from '../../src/markets/amount.js';
export const USDC={id:'usdc',symbol:'USDC',decimals:6} as const;
export type LiveMarket={id:string;title:string|null;providerId:string|null;chainStatus:string|null;closesAt:string|null;
  options:{id:string;label:string|null;stake:string|null;optionIndex:number|null}[];
  venue:{account:string}|null;
  incentives:{canAdd:boolean;backedOutcomeId:string|null;options:{outcomeId:string;amount:string}[]}|null};
/** `{markets:[…]}` → mercados válidos; tolera campos extra; descarta entradas sin `id` u `options`; body inválido → []. */
export function parseMarkets(body:unknown):LiveMarket[];
/** null si el mercado es del proveedor pedido (providerId null cuenta como 'solana-devnet'); si no, el mensaje exacto de CA-4 / CA-5. */
export function providerSkip(m:LiveMarket,want:'byte-usdc-devnet'|'solana-devnet'):string|null;
/** "1" → 1000000n, "0.25" → 250000n (decimals 6). Lanza si tiene más decimales o no es número. */
export function units(decimal:string,decimals:number):bigint;
/** "+0.8 USDC" | "-1 USDC" | "−1 USDC" (U+2212) | "1,000.5 USDC" | "0 USDC" → unidades con signo. Lanza si no termina en USDC. */
export function parseUsdc(text:string):bigint;
/** "you bet 1 USDC", "you bet 0.25 USDC" (mismo formato que la card: formatAssetAmount). */
export function usdcStakeLabel(amount:string):string;
/** Texto `.phone-incentive-limits` "Min 0.5 USDC · Max 25 USDC" → {min,max} en unidades. Lanza si no matchea. */
export function parseLimits(text:string):{min:bigint;max:bigint};
/** Monto del bounty de la opción (0n si no hay entrada). */
export function bountyOf(m:LiveMarket,outcomeId:string):bigint;
/** Stake de la opción con esa etiqueta (0n si null). */
export function stakeOf(m:LiveMarket,label:string):bigint;
/** ms hasta closesAt − marginMs (0 si ya pasó o no hay closesAt). */
export function msUntilClose(m:LiveMarket,now:number,marginMs:number):number;
/** Verifica el recibo ganador: stake === esperado, net === payout − stake, net > 0. Devuelve null o el mensaje de error. */
export function winReceiptError(r:{stake:bigint;payout:bigint;net:bigint},expectedStake:bigint):string|null;
/** null si iguales; si no `USDC balance did not return: expected {a} USDC, got {b} USDC ({±d} USDC)` (CA-17). */
export function balanceError(before:bigint,after:bigint):string|null;
```

### `tests/live/byte-config.ts` (nuevo, puro salvo `path`)

```ts
export type ByteLiveConfig={amount:string;counterAmount:string;bounty:string|null;window:string;
  counter:{keypairFile:string;rpcUrl:string}|null};
/** Valida la tabla de variables de 04 (CA-1, CA-2). Lanza `Error` con el mensaje de CA-1 / CA-2; nunca lee el keypair. */
export function byteLiveConfig(env:Record<string,string|undefined>,repoRoot:string):ByteLiveConfig;
/** null si hay contraparte; si no, el mensaje exacto de CA-3. */
export function counterSkip(c:ByteLiveConfig):string|null;
```

Reglas: monto USDC = `/^\d+(\.\d{1,6})?$/` y `units(...)>=100000n` (`BYTE_MIN_BET`, importado de `src/markets/byte/program.ts`); ventana `/^\d+$/` en [60,1800]; `PLOT_LIVE_BYTE_BOUNTY` vacío o no definido → `null`; "dentro del repo" = `path.resolve(file)` empieza con `path.resolve(repoRoot)+path.sep`; `rpcUrl` default `https://api.devnet.solana.com`.

### `tests/live/counter-bet.ts` (nuevo, I/O)

```ts
/** Lee el keypair (error sin contenido: `PLOT_LIVE_BYTE_COUNTER_KEYPAIR is not a readable Solana keypair JSON file`). */
export async function loadKeypair(file:string):Promise<Keypair>;
/** Instrucción pura: buildPlaceBetToken({market,bettor,option,amount,nonce,minWeight:0n}). */
export function counterBetInstruction(o:{market:string;bettor:string;option:number;amount:bigint;nonce:bigint}):TransactionInstruction;
/** Chequea génesis === DEVNET_GENESIS (si no: `PLOT_LIVE_RPC_URL is not Solana devnet (genesis mismatch)`), firma con el keypair
 *  como feePayer, envía y confirma 'confirmed'. nonce = BigInt(Date.now()). Devuelve firma y pubkey; nunca loguea la clave. */
export async function placeCounterBet(o:{keypairFile:string;rpcUrl:string;market:string;option:number;amount:bigint}):Promise<{signature:string;bettor:string}>;
```

Patrón: `scripts/byte-devnet-evidence.ts` (`send`, `placeBet`, chequeo de génesis, lectura del keypair). Importa solo de `src/markets/byte/program.ts` (compartido, sin `node:*`) y `@solana/web3.js`.

### `tests/live/session.ts` (nuevo, Playwright, sin lógica de negocio)

Extraído de `plot-live.live.ts` sin cambiar comportamiento: `plotPage`, `timeline`, `step`, `answerCodePrompt`, el cierre de conexiones (`openBrowsers()` / `closeBrowsers()`), más:

```ts
export const base:string;                                   // PLOT_LIVE_URL sin '/' final
export function watchApp(page:Page):{
  market(title:string):LiveMarket|undefined;
  usdcBalance():bigint|undefined;
  /** Recarga cada 5 s hasta que ok(read()) o vence ms; lanza `timed out after {s} s waiting for {what}`. */
  until<T>(read:()=>T|undefined,ok:(v:T)=>boolean,ms:number,what:string):Promise<T>;
};
/** Composer → `Create market`, espera `Bets open` (90 s) y el mercado con chainStatus 'open' en watchApp; lo devuelve. */
export async function createMarket(streamer:Page,app:ReturnType<typeof watchApp>,o:{title:string;window:string}):Promise<LiveMarket>;
/** El bucle de espera de la apuesta del spec PLOT (betOutcome + "Confirm it's you" + answerCodePrompt + assertPlaced), 300 s. */
export async function awaitBetPlaced(viewer:Page,card:Locator,label:string):Promise<void>;
```

### `tests/live/plot-live.live.ts` (modificado)

Usa `session.ts`. Tras `createMarket`: `const skip=providerSkip(m,'solana-devnet'); test.skip(skip!==null,skip??'')`. El resto del test, textos y anotaciones quedan iguales (CA-6).

### `tests/live/byte-live.live.ts` (nuevo)

```ts
const cfg=byteLiveConfig(process.env,repoRoot);   // nivel superior: CA-1/CA-2 fallan al cargar
test.describe.configure({mode:'serial'});
// beforeAll: streamer y viewer con openBrowsers(); watchApp de cada uno; exige 'Streamer console'.
test(`byte market resolves and pays: create, bounty, bet ${cfg.amount} USDC, resolve, payout`, async()=>{ test.setTimeout(25*60_000); … });
test(`byte market voids and refunds: create, bounty, bet ${cfg.amount} USDC, void, refund`, async()=>{ test.setTimeout(25*60_000); … });
```

Pasos de A (cada uno en `step`): `counterSkip` → skip; crear (`createMarket`, `providerSkip`, `venue` no nulo con `until` 90 s, anotación `byte-market`); bounty (si `incentives.canAdd`: `Add USDC bounty to Sí`, leer `parseLimits`, llenar `USDC to add`, confirmar, esperar `Bounty added:`, `until(bountyOf>antes)`, card `Sí bounty` con el total; si no, anotación de CA-10); apuesta (sheet `USDC to bet`; si `Add … USDC by card` visible → flujo CA-12; `Confirm bet`; `awaitBetPlaced` con `usdcStakeLabel`); contraparte (`placeCounterBet` con `venue.account`, `optionIndex` de No; `until(stakeOf(No)>0, msUntilClose(m,now,30_000))`); cierre (`Close bets`, `Bets closed` con timeout `msUntilClose+180 s`, radio Sí, `Confirm winner`); resultado (My bets, `Resolution of`, `Market result`, `Your result`, recibo con `parseUsdc` + `winReceiptError`, `Paid to your wallet` hasta 12 min con recargas, `Bounty result` `paid out by Byte`).

Pasos de B: crear igual; anotar `usdcBalance()` (esperar con `until` a que exista, abriendo My bets si hace falta); bounty; apuesta; `Close bets` → `Canceled` + `Canceled · every bet was refunded` (`msUntilClose+180 s`); My bets: `Voided`, `Bet refunded · No gain or loss`, `Total payout (refund)` = apuesta, `Net` `0 USDC`, `Refunded to your wallet`, `refunded to backers · market voided`; `until(balance===antes, 10 min)` → si vence, `balanceError`.

### `src/ui/plot-streamer-manager.tsx` (modificado, arreglo CA-19/CA-20)

```ts
import type {Asset} from '../markets/provider.js';
import {formatAssetAmount,plotAsset} from '../markets/amount.js';
type Market={…;asset?:Asset};                           // ya viene en /markets
/** Etiqueta del pozo de una opción: `${formatAssetAmount(stake,asset)} ${asset.symbol}`; null si stake es null; sin asset, PLOT. */
export function optionStakeLabel(stake:string|null,asset:Asset|undefined):string|null;
```

Reemplaza `${formatPlot(o.stake)} PLOT` por `optionStakeLabel(o.stake,m.asset)`. `Your fee: … PLOT` no cambia (Byte manda `streamerFee:null`). Importar `src/markets/amount.ts` desde `src/ui` ya lo hace `plot-market-panel.tsx`; `tests/byte-docs.test.ts` ("web code … never reaches server-only Byte modules") debe seguir pasando.

## Datos y migraciones

Sin migraciones, sin cambios de API ni de esquema. El suite solo lee respuestas que la app ya pide.

## Seguridad

- La clave de la contraparte: ruta fuera del repo (validada en `byteLiveConfig`), leída solo dentro de `placeCounterBet`/`loadKeypair`; errores sin contenido del archivo; ninguna anotación, `console.log` ni adjunto la incluye (solo la pubkey y la firma).
- Chequeo de génesis de devnet antes de firmar: el suite nunca firma en mainnet.
- El spec no lee el bearer ni arma requests autenticadas (`watchApp` solo escucha).
- Sin cambios en variables de producción, la key de Byte ni el bundle web.
- `byte-live.live.ts` solo corre con `playwright.live.config.ts` (`*.live.ts`); `playwright.config.ts` (`*.e2e.ts`) y CI no lo ven.

## Archivos a tocar

| Archivo | Cambio |
|---|---|
| `tests/live/markets.ts` | nuevo |
| `tests/live/byte-config.ts` | nuevo |
| `tests/live/counter-bet.ts` | nuevo |
| `tests/live/session.ts` | nuevo (extraído de `plot-live.live.ts`) |
| `tests/live/plot-live.live.ts` | usa `session.ts`; skip si es Byte |
| `tests/live/byte-live.live.ts` | nuevo |
| `tests/plot-live-markets.test.ts` | nuevo |
| `tests/plot-live-byte-config.test.ts` | nuevo |
| `src/ui/plot-streamer-manager.tsx` | `asset` + `optionStakeLabel` |
| `tests/plot-streamer-manager.test.ts` | nuevo |
| `tests/byte-streamer-console.e2e.ts` | nuevo (usa `tests/fixtures/plot-manager-harness.tsx` sin cambios) |
| `tests/live/README.md` | sección Byte |
| `docs/deployment/byte-usdc.md` | paso de live suite en Habilitación |

No cambian: `tests/live/bet-step.ts`, `tests/live/profiles.ts`, `playwright.live.config.ts`, `playwright.config.ts`, `src/markets/byte/**`.

## Tabla CA → test

| CA | Verificación | Archivo | Test |
|---|---|---|---|
| CA-1 | unit | `tests/plot-live-byte-config.test.ts` | `invalid Byte live variables fail with the variable name and rule` |
| CA-1 | unit | `tests/plot-live-byte-config.test.ts` | `Byte live defaults are 1 USDC, 1 USDC, min bounty and 300 s` |
| CA-2 | unit | `tests/plot-live-byte-config.test.ts` | `a counter keypair inside the repository is rejected` |
| CA-3 | unit | `tests/plot-live-byte-config.test.ts` | `without a counter keypair the resolution test is skipped with a clear message` |
| CA-3 | listado | `tests/live/byte-live.live.ts` | `--list` muestra `byte market resolves and pays: …` |
| CA-4 | unit | `tests/plot-live-markets.test.ts` | `providerSkip skips the Byte flow on a PLOT market` |
| CA-5 | unit | `tests/plot-live-markets.test.ts` | `providerSkip skips the PLOT flow on a Byte market` |
| CA-6 | unit + typecheck | `tests/plot-live-bet-step.test.ts` | tests existentes sin cambios; `npm run typecheck` sobre `tests/live/plot-live.live.ts` |
| CA-7 | listado | `tests/live/*.live.ts` | `npx playwright test -c playwright.live.config.ts --list` (exit 0, 2 tests Byte + tests PLOT) |
| CA-8 | unit | `tests/plot-live-markets.test.ts` | `parseMarkets keeps providerId, venue, incentives, closesAt and optionIndex and drops invalid entries` |
| CA-9 | unit | `tests/plot-live-markets.test.ts` | `parseLimits reads the bounty sheet limits in USDC units` |
| CA-9 | unit | `tests/plot-live-markets.test.ts` | `bountyOf and stakeOf read option totals` |
| CA-10 | unit | `tests/plot-live-markets.test.ts` | `parseMarkets reports canAdd false when incentives are off` |
| CA-11 | unit | `tests/plot-live-markets.test.ts` | `usdcStakeLabel matches the card label` |
| CA-11 | unit | `tests/plot-live-bet-step.test.ts` | tests existentes de `betOutcome` / `assertPlaced` (reusados por `awaitBetPlaced`) |
| CA-12 | typecheck + listado | `tests/live/byte-live.live.ts` | paso `viewer tops up USDC if needed` (sin test unitario: espera humana en UI de terceros) |
| CA-13 | unit | `tests/plot-live-byte-config.test.ts` | `counterBetInstruction is a PlaceBetToken on No signed by the counter keypair` |
| CA-13 | unit | `tests/plot-live-byte-config.test.ts` | `loadKeypair errors never include the file contents` |
| CA-13 | unit | `tests/plot-live-markets.test.ts` | `msUntilClose leaves the margin and never goes negative` |
| CA-14 | typecheck + listado | `tests/live/byte-live.live.ts` | paso `streamer closes and confirms Sí` |
| CA-15 | unit | `tests/plot-live-markets.test.ts` | `parseUsdc reads signed USDC amounts including U+2212` |
| CA-15 | unit | `tests/plot-live-markets.test.ts` | `winReceiptError accepts net = payout − stake > 0 and rejects the rest` |
| CA-16 | unit | `tests/plot-live-markets.test.ts` | `parseUsdc reads signed USDC amounts including U+2212` (refund y `0 USDC`) |
| CA-17 | unit | `tests/plot-live-markets.test.ts` | `balanceError reports the USDC difference` |
| CA-18 | typecheck + listado | `tests/live/byte-live.live.ts` | `--list` muestra el orden A → B; `git diff --exit-code playwright.live.config.ts` |
| CA-19 | unit | `tests/plot-streamer-manager.test.ts` | `optionStakeLabel shows Byte pools in USDC` |
| CA-19 | E2E harness | `tests/byte-streamer-console.e2e.ts` | `Byte pools show in USDC in the streamer console at 360 and 320` |
| CA-20 | unit | `tests/plot-streamer-manager.test.ts` | `optionStakeLabel keeps PLOT when the market has no asset` |
| CA-20 | E2E harness | `tests/plot-manager-layout.e2e.ts` | tests existentes sin cambios |
| CA-21 | E2E harness | `tests/byte-streamer-console.e2e.ts` | `Byte pools show in USDC in the streamer console at 360 and 320` (overflow, alto ≥ 44 px, reduced motion, capturas `test-results/issue/byte-streamer-console-{360,320}.png`) |
| CA-22 | revisión + unit | `tests/live/README.md` | revisión en review; `tests/byte-docs.test.ts` sigue pasando |
| CA-23 | unit | `tests/byte-docs.test.ts` | `docs/deployment/byte-usdc.md covers enablement with user OK, rollback keeping the key and the evidence checklist` (sin cambios, debe seguir pasando) |

## Verificación global (tarea final)

```sh
npm run typecheck && npm run lint && npm run build
npx tsx --test tests/plot-live-markets.test.ts tests/plot-live-byte-config.test.ts tests/plot-live-bet-step.test.ts tests/plot-streamer-manager.test.ts tests/byte-docs.test.ts
npx playwright test -c playwright.live.config.ts --list
INSTABOX_HEADLESS=1 bash scripts/with-postgres.sh npx playwright test tests/byte-streamer-console.e2e.ts tests/plot-manager-layout.e2e.ts
bash scripts/with-postgres.sh npm test
```
