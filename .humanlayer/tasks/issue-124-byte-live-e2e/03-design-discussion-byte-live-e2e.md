---
task: issue-124-byte-live-e2e
type: design-discussion
repo: plotcash/twitch-predict
branch: agent/issue-124-probar-byte-usdc-incentivos-de-punta-a-p-b89y
sha: 58715704ae18c0481438c6fbfd33f9b6c0e399be
---

# Design discussion: flujo Byte en el live suite (#124)

## Summary of change request

Agregar al live suite un flujo que, contra plot.cash con Byte habilitado, recorra un mercado Byte de punta a punta con dos navegadores reales: creación con `byte-usdc-devnet`, apuesta en USDC desde la wallet gestionada (con recarga si falta saldo), bounty, resolución con pago y anulación con devolución de apuesta y bounty. El flujo se saltea con un mensaje claro si plot.cash sigue creando mercados PLOT, y el spec PLOT se saltea si el mercado creado es Byte. Documentarlo en `tests/live/README.md` con los fondos de devnet que gasta. Arreglar en la misma PR los bugs del adapter o de la UI Byte que aparezcan. El agente no corre el suite ni gasta fondos: lo corre `ram4-dev` después de habilitar Byte.

## Current State

- El live suite recorre un solo ciclo PLOT: el streamer crea un mercado Sí/No, el viewer apuesta 50 PLOT con la wallet gestionada (con el código por email de Crossmint si el dispositivo es nuevo), la apuesta aparece en My bets, el streamer cierra y, como solo hay apuestas de un lado, el mercado se cancela solo y llega el reembolso sin comisiones.
- No hay forma de resolver con ganador en vivo: un viewer solo puede apostar a una opción por mercado ("You already picked another option in this market.") y un mercado bloqueado con apuestas de un solo lado se cancela solo.
- El suite no sabe qué proveedor creó el mercado: espera textos PLOT (`PLOT to bet`, `you bet N PLOT`, `Streamer / treasury fee`). Con Byte habilitado fallaría en el sheet.
- En un mercado Byte el viewer ve `USDC to bet`, límites, sin estimación de cobro; si le falta USDC, `Add {faltante} USDC by card` abre el checkout de Crossmint (`Pay by card`, `Waiting for your USDC…`, `Your USDC arrived.`). Puede agregar un bounty a la opción respaldable (`Add USDC bounty to {Opción}`), que pasa por `Registering your bounty with Byte…` hasta `Bounty added: …`. Al liquidar, My bets separa el resultado del mercado (Won/Lost/Voided por opción) del resultado personal (apuesta, cobro total, neto en USDC, entrega en la wallet) y muestra aparte el resultado del bounty.
- En Byte, "Close bets" no acorta la ventana: el mercado queda en "Closing" hasta que vence la ventana on-chain, y recién ahí el streamer ve "Confirm winner" y "Cancel and refund".
- La consola del streamer muestra el pozo de cada opción como `{monto} PLOT` con el monto en unidades crudas, también en mercados Byte: 1 USDC apostado se ve como `1,000,000 PLOT`.
- Ninguna API devuelve el `pm_…` de Byte. El mercado listado trae `providerId`, `asset`, `venue` (con la cuenta on-chain de Byte) e `incentives`; `venue` solo existe si el mercado quedó vinculado a un `pm_…`.

## Desired End State

- `npm run test:live` corre los dos specs. Con PLOT, el spec PLOT pasa como hoy y el spec Byte termina salteado con `Byte flow skipped: plot.cash created a solana-devnet market (PLOT_MARKET_PROVIDER is not byte-usdc-devnet)`. Con Byte, el spec PLOT termina salteado con el mensaje simétrico y corre el spec Byte.
- El spec Byte tiene dos tests en serie:
  1. **Resolución con pago.** Si falta `PLOT_LIVE_BYTE_COUNTER_KEYPAIR`, se saltea antes de crear nada con `Byte resolution skipped: set PLOT_LIVE_BYTE_COUNTER_KEYPAIR to a funded devnet keypair (outside the repo) to bet on No`. El streamer crea el mercado A; el suite confirma `providerId: 'byte-usdc-devnet'` y `venue` no nulo. El viewer agrega un bounty a Sí (opción respaldable, monto = mínimo del quote) y el total de Sí sube en la card y en la respuesta de `/markets`. El viewer apuesta `PLOT_LIVE_BYTE_AMOUNT` (1 USDC) en Sí (con recarga si falta USDC). El keypair de contraparte apuesta `PLOT_LIVE_BYTE_COUNTER_AMOUNT` (1 USDC) en No directo en Byte. El streamer cierra, espera "Bets closed", elige Sí y confirma. En My bets del viewer: el mercado muestra Sí ganadora y No perdedora, y aparte "Your net profit", `Your bet`, `Total payout (includes stake)` y `Net` en USDC con neto = cobro − apuesta, entrega `Paid to your wallet` y el bounty `paid out by Byte`.
  2. **Anulación con devolución.** El streamer crea el mercado B. El viewer anota su saldo USDC, agrega un bounty a Sí y apuesta en Sí. El streamer cierra; con un solo lado, el worker anula. En My bets: `Voided`, `Bet refunded · No gain or loss`, `Total payout (refund)` = apuesta, `Refunded to your wallet`, el bounty `refunded to backers · market voided`, y el saldo USDC vuelve al valor anotado.
- Si `incentives.canAdd` es falso, los pasos de bounty se saltean con una anotación `PLOT_BYTE_INCENTIVES is off` y el resto corre.
- El README explica variables, preparación y fondos por corrida.
- La consola del streamer muestra los pozos Byte en USDC.

## What we're not doing

- No exponemos el `pm_…` en ninguna API: `venue` no nulo ya prueba el vínculo y el operador verifica el `pm_…` en la base (paso de `ram4-dev`).
- No automatizamos el checkout de Crossmint (tarjeta). Lo completa una persona, igual que el código por email.
- No cubrimos Phantom en el live suite: en móvil no firma transacciones por deep link, y la evidencia del script ya lo cubre.
- No probamos topes 6015/6016, reintentos idempotentes ni creación ambigua: son del script de evidencia.
- No corremos `npm run test:live` ni el script de evidencia, no tocamos producción, variables ni la key.
- No agregamos migraciones ni tocamos el programa de PLOT.
- No rediseñamos la etapa "Closing" de Byte en la consola del streamer.

## Proposed End State Architecture

### Forma de los datos

El cambio cruza el límite entre el spec y la app desplegada: el spec necesita saber qué proveedor creó el mercado, si está vinculado, cuánto bounty tiene cada opción, cuánto stake tiene No y cuál es el saldo USDC del viewer.

**Forma A: cada spec raspa la UI.** El proveedor se deduce de textos (`USDC to bet` vs `PLOT to bet`), el bounty de `.phone-incentive`, el saldo de algún texto. Cada paso lleva su propia espera con `reload`.
- Contra: la UI no muestra el stake de No a tiempo ni el saldo USDC del viewer en un lugar estable; el proveedor sale de un texto que aparece recién al abrir el sheet (después de gastar el paso de creación); la misma lectura se repite en dos specs.

**Forma B: un observador de respuestas por página, dueño único del estado leído, y helpers puros.**

```ts
// tests/live/markets.ts (puro, con unit tests)
export type LiveMarket={id:string;title:string|null;providerId:string|null;chainStatus:string|null;
  options:{id:string;label:string|null;stake:string|null}[];
  venue:{account:string}|null;
  incentives:{canAdd:boolean;backedOutcomeId:string|null;options:{outcomeId:string;amount:string}[]}|null};
export function parseMarkets(body:unknown):LiveMarket[];                 // tolera campos extra, descarta lo inválido
export function providerSkip(m:LiveMarket,want:'byte-usdc-devnet'|'solana-devnet'):string|null; // mensaje o null
export function units(decimal:string,decimals:number):bigint;            // "0.8" → 800000n
export function parseUsdc(text:string):bigint;                            // "+0.8 USDC" / "−1 USDC" (U+2212) → unidades con signo
export const usdcStakeLabel:(amount:string)=>string;                      // "you bet 1 USDC"
export function parseLimits(text:string):{min:bigint;max:bigint};         // "Min 0.5 USDC · Max 25 USDC" → unidades

// tests/live/byte-config.ts (puro salvo leer env; con unit tests)
export type ByteLiveConfig={amount:string;counterAmount:string;bounty:string|null;window:string;
  counter:{keypairFile:string;rpcUrl:string}|null};
export function byteLiveConfig(env:NodeJS.ProcessEnv,repoRoot:string):ByteLiveConfig; // valida o lanza con mensaje
export function counterSkip(c:ByteLiveConfig):string|null;                // mensaje de skip del test A o null

// tests/live/counter-bet.ts (I/O a devnet; nunca imprime la clave)
export async function placeCounterBet(o:{keypairFile:string;rpcUrl:string;market:string;option:number;amount:bigint}):Promise<{signature:string;bettor:string}>;

// tests/live/session.ts (Playwright; sin lógica de negocio)
export function watchApp(page:Page):{
  market(title:string):LiveMarket|undefined;             // último snapshot de GET /api/plot/v1/markets visto por esa página
  usdcBalance():bigint|undefined;                         // último `balance` de GET /api/plot/v1/account?providerId=byte-usdc-devnet
  until<T>(read:()=>T|undefined,ok:(v:T)=>boolean,ms:number,what:string):Promise<T>; // recarga y espera; error con `what`
};
export async function plotPage(role,cdp):Promise<Page>;  // extraído del spec PLOT
export async function createMarket(streamer:Page,app:ReturnType<typeof watchApp>,o:{title:string;window:string}):Promise<LiveMarket>;
export function timeline(page:Page), step(name,fn), answerCodePrompt(page);  // extraídos tal cual
```

Elegimos **B**. El estado leído de la app tiene un solo dueño por página (`watchApp`), que solo escucha las respuestas que la propia app ya pide: el spec no arma requests, no lee el token de sesión ni conoce rutas de auth. Quien llama pregunta `market(title)` y `usdcBalance()` y no sabe de URLs ni de formatos. La lógica de parseo y de montos es pura y se prueba con unit tests, igual que `bet-step.ts`. La detección del proveedor sale del mercado recién creado en la respuesta del streamer, así que los dos specs usan el mismo `createMarket` + `providerSkip`.

### Módulos

```text
tests/live/
  session.ts        plotPage, watchApp, createMarket, timeline, step, answerCodePrompt   (extraído de plot-live.live.ts)
  markets.ts        LiveMarket, parseMarkets, providerSkip, units, parseUsdc, usdcStakeLabel, parseLimits   (puro)
  byte-config.ts    PLOT_LIVE_BYTE_* → ByteLiveConfig, counterSkip   (puro)
  bet-step.ts       sin cambios de contrato (BET_FAILURE, betOutcome, assertPlaced); stakeLabel sigue PLOT
  counter-bet.ts    PlaceBetToken en No desde un keypair de devnet (Q1 = A), con chequeo de génesis
  plot-live.live.ts usa session.ts; test.skip tras createMarket si providerSkip(m,'solana-devnet')
  byte-live.live.ts test A (resolución con pago; skip sin keypair) y test B (anulación con devolución)
tests/plot-live-markets.test.ts   unit tests de markets.ts
tests/plot-live-byte-config.test.ts unit tests de byte-config.ts y de la parte pura de counter-bet.ts
src/ui/plot-streamer-manager.tsx  pozos con formatAssetAmount(stake, asset) en vez de `formatPlot … PLOT`
tests/fixtures/plot-manager-harness.tsx + E2E de harness con un mercado Byte (360 y 320 px)
```

### Secuencia del test A

```mermaid
sequenceDiagram
  participant S as Streamer (navegador)
  participant V as Viewer (navegador)
  participant P as plot.cash
  participant B as Byte / devnet
  S->>P: Create market (ventana PLOT_LIVE_BYTE_WINDOW)
  P->>B: POST partner/markets → pm_…
  S-->>S: watchApp: providerId=byte-usdc-devnet y venue≠null (si no: skip)
  V->>P: Add bounty a Sí (mínimo del quote)
  P->>B: registra /incentives
  V-->>V: espera incentives Sí > antes (respuesta) y texto en la card
  V->>P: Bet en Sí (recarga si falta USDC; humano completa el checkout)
  Note over B: counter-bet.ts: keypair de devnet apuesta 1 USDC en No (PlaceBetToken)
  V-->>V: espera options[No].stake > 0 antes del cierre
  S->>P: Close bets → espera "Bets closed" (vence la ventana on-chain)
  S->>P: Confirm winner Sí
  P->>B: /resolve → ClaimToken
  V-->>V: My bets: Won/Lost, Your net profit, recibo, Paid to your wallet, bounty paid out
```

El test B es el mismo inicio sin contraparte; tras "Close bets" el worker anula por un solo lado y el viewer espera `Refunded to your wallet`, el texto del bounty y el saldo USDC igual al anotado antes del bounty.

## Decisiones tomadas

1. **No hay prototipo.** Todo lo que se resolvería corriendo algo (Byte real, Crossmint, devnet) gasta fondos o necesita la key, y el perfil lo prohíbe. Lo demás se deduce del código.
2. **Prueba de vínculo: `providerId === 'byte-usdc-devnet'` y `venue` no nulo, sin exponer el `pm_…`.** `venue` sale de `marketView`, que exige `lifecycle.binding()` con el `pm_…` asociado y verificado por `assertUsdcMarket` (`byte-provider.ts:220-228`, `lifecycle.ts:17-83`). Exponerlo sería tocar la API pública fuera del alcance (solo bugs en `src/markets/byte/**`). El test anota `venue.account` en el reporte; el `pm_…` lo verifica el operador en la base, como pide `docs/deployment/byte-usdc.md` (Habilitación, paso 4).
3. **El proveedor se detecta después de crear, desde la respuesta de `/markets` del streamer.** `/api/plot/v1/config` siempre informa PLOT (`BYTE_MARKETS.md`, "Compra de puntos, `/config`… siguen en PLOT"), así que no sirve para decidir antes. El mercado que queda sin apuestas se cancela solo al cierre (`twitch.ts`, `closedEmpty`): no gasta fondos del viewer.
4. **Skip simétrico con `test.skip(true, mensaje)` justo después de crear.** El spec PLOT se saltea si el mercado es Byte (sus textos asumen PLOT) y el spec Byte si no lo es. Lo pide el ticket.
5. **Specs separados que comparten `session.ts`.** Un archivo por proveedor; la conexión y los helpers se extraen sin cambiar el comportamiento del spec PLOT. Con el relay (`npm run cdp:relay`, recomendado en el README) la segunda conexión no pide otra aprobación. El flujo Byte solo se corre con `npm run test:live -- byte-live`.
6. **Gana la opción del viewer (Sí, la respaldable por defecto).** Así se ejercita lo que más riesgo tiene: `ClaimToken` hacia la ATA de la wallet Swig, el recibo con ganancia y el bounty pagado. El camino perdedor no tiene entrega y ya lo cubren los E2E de harness.
7. **La anulación usa la cancelación automática por un solo lado.** "Cancel and refund" solo aparece con el mercado bloqueado (`plot-streamer-manager.tsx:30`), y para entonces el worker ya canceló un mercado de un solo lado (`twitch.ts:105-107`). Es el mismo camino que el spec PLOT y no necesita contraparte. Termina en `invalidate`, así que Byte devuelve la apuesta y el bounty.
8. **Bounty antes de la apuesta, en los dos mercados.** Byte acepta bounties solo si su `deadline` está a más de 135 s (`incentives.ts:27,85`), así que va primero. Ponerlo en A además prueba el pago del bounty, y como el viewer es el único que apuesta a la opción ganadora, ese monto vuelve a la misma cuenta del dueño.
9. **Ventana Byte por defecto de 300 s (`PLOT_LIVE_BYTE_WINDOW`, entre 60 y 1800).** El mínimo de Byte es 60 s y el del composer, 1800 s. Necesita margen para el bounty (más de 135 s), la apuesta y la contraparte. Cada test Byte usa `test.setTimeout(25 min)`, porque el bloqueo espera la ventana completa y el pago de respaldo tarda 10 min (`payout.ts`, `GRACE_MS`). La config global no cambia.
10. **Se espera a que Byte cuente el stake de No antes de cerrar.** `sides` se calcula sobre `market.pools` de Byte (`lifecycle.ts:94`), que es lo que `/markets` expone como `options[].stake`. El test espera `stake(No) > 0` hasta 30 s antes del cierre; si no llega, falla con `Byte has not counted the bet on No: the market would be canceled as one-sided`, en vez de dejar que se cancele en silencio.
11. **Las aserciones de cobro son aritméticas, no montos fijos.** Byte fija el pago según el pozo final y el momento de la apuesta, y Plot no lo estima (`BYTE_MARKETS.md`, Limitaciones). El test lee `Your bet`, `Total payout (includes stake)` y `Net`, y verifica que `Your bet` sea el monto apostado, que neto = cobro − apuesta, que el neto sea positivo y que diga "Your net profit". Ganadora y perdedora se distinguen por `.resolution-outcome` (`winner`/`loser`) y su texto `Won`/`Lost`, aparte de `section[aria-label="Your result"]` (AGENTS.md: no solo color, resultado de mercado separado del personal).
12. **La devolución del bounty se prueba con el saldo USDC.** El texto `refunded to backers · market voided` sale del estado de Byte, no de una transferencia observada. El test anota el saldo USDC (último `balance` de `/api/plot/v1/account?providerId=byte-usdc-devnet` que pidió la app) antes del bounty de B y espera, recargando, hasta 10 min a que vuelva a ese valor. B corre después de que A ya mostró `Paid to your wallet`, así no se mezclan cobros pendientes. Si no vuelve, el error muestra la diferencia en USDC.
13. **El saldo y el estado se leen sin manejar el token.** `watchApp` escucha las respuestas que ya pide la app. No se lee el bearer ni se arman requests autenticadas desde el test.
14. **Recarga solo cuando falta saldo, completada por una persona.** El CA dice "si le falta USDC". Si el sheet muestra `Add … USDC by card`, el suite lo toca, deja un log y una anotación una sola vez (`[live] the viewer needs USDC: finish the Crossmint card checkout in the viewer window`), y espera `Your USDC arrived.` hasta el cierre del mercado (la app corta la espera al cerrar, `plot-market-panel.tsx:183`). Después sigue con `Confirm bet`. No se automatiza el checkout: es UI de terceros que cambia, y escribir datos de tarjeta desde código no aporta. El README indica la tarjeta de prueba de Crossmint staging y que para probar la recarga conviene subir `PLOT_LIVE_BYTE_WINDOW`.
15. **Sin `PLOT_BYTE_INCENTIVES`, los pasos de bounty se saltean con una anotación.** Sigue el orden de habilitación del ticket: primero el proveedor, después los bounties. Así el operador puede correr el suite entre los dos pasos. La anotación deja claro que esa corrida no prueba bounties.
16. **El OTP de Crossmint usa el mismo mecanismo que hoy** (`answerCodePrompt`, `PLOT_LIVE_OTP_FILE`), movido a `session.ts`.
17. **Se arregla la etiqueta de pozos de la consola del streamer.** `plot-streamer-manager.tsx` pinta `${formatPlot(o.stake)} PLOT` aun para Byte, o sea unidades crudas con la unidad equivocada. El live run lo mostraría y AGENTS.md pide unidades explícitas. El arreglo usa `asset` del mercado con `formatAssetAmount` (`src/markets/amount.ts`) y tiene un E2E de harness a 360 y 320 px. Entra en "UI de mercados Byte".
18. **Mobile-first.** El suite ya usa 390×844. Los E2E de harness del arreglo de UI van a 360×800 y 320×740, igual que `tests/byte-usdc-bet.e2e.ts`.
19. **La PR no se encola.** Tiene pasos manuales de `ram4-dev` (ticket, AGENTS.md).

## Design Questions

Ninguna abierta. Q1 y Q2 las respondió `ram4-dev` (ver abajo).

## Resolved Design Questions

### Q1 · De dónde sale el stake en No para resolver con pago

> **Revisado (2026-12-06, pedido de `ram4-dev`):** la contraparte pasa a ser la opción B, una segunda cuenta de Plot. "Tiene que funcionar a través de una wallet de Plot": el keypair apostaba directo en Byte y se salteaba la app, la wallet gestionada y la recarga, que son justo lo que hay que probar, y además obligaba a fondear a mano una wallet externa con USDC de devnet (no hay faucet sin captcha). Ahora la contraparte es otra cuenta de viewer en un tercer navegador (`PLOT_COUNTER_CDP` o el perfil `counter` de `npm run test:live:login`), apuesta No desde `/app` con su wallet gestionada, se fondea con la recarga por tarjeta de la app si le falta USDC y, al final, ve su pérdida en My bets. Se eliminan `counter-bet.ts`, `PLOT_LIVE_BYTE_COUNTER_KEYPAIR` y `PLOT_LIVE_RPC_URL`. Una corrida que pasa es además la evidencia de que Byte acepta Swig como apostador y como aportante de bounty (`docs/deployment/byte-usdc.md`, "Qué evidencia sale de dónde"). Lo de abajo queda como historia.

**Opción A: keypair de devnet que apuesta No directo en Byte** - Es el setup más chico para el dueño (puede reusar el keypair del script de evidencia), no agrega cuentas ni navegadores y no toca código de producto. El keypair vive fuera del repo (`PLOT_LIVE_BYTE_COUNTER_KEYPAIR`, el suite se niega a leer una ruta dentro del repo) y nunca se imprime. Sin la variable, el test de resolución se saltea con mensaje antes de crear el mercado y el de anulación corre igual. El RPC sale de `PLOT_LIVE_RPC_URL` (default `https://api.devnet.solana.com`) y se verifica el génesis de devnet antes de firmar. Que Byte indexe una apuesta hecha fuera de Plot lo cubre la espera de la decisión 10. - Patrón: `scripts/byte-devnet-evidence.ts` (`placeBet` con `buildPlaceBetToken`, `nonce=BigInt(Date.now())`, `send` con `Transaction` firmada por el keypair, chequeo `DEVNET_GENESIS`, error de lectura del keypair sin contenido).

Descartadas: B (tercer navegador con otra cuenta gestionada: más cuentas, OTP y relay) y C (no resolver en vivo: no cumple el CA).

### Q2 · Montos por defecto y fondos de devnet por corrida

**Opción A: 1 USDC por apuesta del viewer y 1 USDC de la contraparte, bounty = mínimo del quote, todo configurable** - Deja un neto visible en el recibo y una devolución medible, y coincide con `BET_AMOUNT=1 USDC` del script de evidencia, así los resultados se comparan. Casi todo vuelve a cuentas del dueño. Variables: `PLOT_LIVE_BYTE_AMOUNT` (default `1`), `PLOT_LIVE_BYTE_COUNTER_AMOUNT` (default `1`), `PLOT_LIVE_BYTE_BOUNTY` (default vacío = el `Min` que muestra el sheet `Add bounty`), todas en USDC decimal, mínimo 0.1 (`BYTE_MIN_BET`). Fondos por corrida completa: viewer ≈ 2 USDC + 2 bounties mínimos de saldo inicial (recupera todo y gana lo de la contraparte menos lo que cobre Byte); contraparte 1 USDC + ≈ 0,002 SOL; sponsor el rent de dos cuentas `bet`. - Patrón: `PLOT_LIVE_AMOUNT` en `tests/live/plot-live.live.ts` (validación al cargar el spec con mensaje claro) y la tabla de opciones de `tests/live/README.md`.

Descartada: B (mínimos de 0,1 USDC: el neto puede quedar casi en cero tras comisiones y redondeo).

## Patterns to follow

**Paso del spec actual (PLOT), que se mantiene y se mueve a `session.ts`/`plot-live.live.ts`:**

```ts
await step('streamer creates the market',async()=>{
  if(await panel.getByRole('button',{name:'Create market'}).isVisible())await panel.getByRole('button',{name:'Create market'}).click();
  await streamer.getByLabel('Question').fill(title);
  await streamer.getByLabel('Option 1').fill('Sí');await streamer.getByLabel('Option 2').fill('No');
  await streamer.getByLabel('Betting window (seconds)').fill(windowSeconds);
  await streamer.locator('#plot-market-composer').getByRole('button',{name:'Create market'}).click();
  await expect(managed.locator('.phone-status')).toHaveText('Bets open',{timeout:90_000});
});
```

**Propuesto: crear, detectar el proveedor y saltear.**

```ts
const market=await step('streamer creates the market',()=>createMarket(streamer,streamerApp,{title,window:byteWindow}));
const skip=providerSkip(market,'byte-usdc-devnet');
test.skip(skip!==null,skip??'');
expect(market.venue,'the Byte market must be linked to a pm_… (venue is null)').not.toBeNull();
test.info().annotations.push({type:'byte-market',description:market.venue!.account});
```

**Lógica pura con unit tests y fakes, como `bet-step.ts` + `tests/plot-live-bet-step.test.ts`:**

```ts
export function providerSkip(m:LiveMarket,want:'byte-usdc-devnet'|'solana-devnet'):string|null{
  if((m.providerId??'solana-devnet')===want)return null;
  return want==='byte-usdc-devnet'
    ?`Byte flow skipped: plot.cash created a ${m.providerId??'solana-devnet'} market (PLOT_MARKET_PROVIDER is not byte-usdc-devnet)`
    :`PLOT flow skipped: plot.cash created a ${m.providerId} market; run byte-live instead`;
}
```

**Espera humana acotada, como el OTP:**

```ts
if(await viewer.getByRole('button',{name:/^Add .+ USDC by card$/}).isVisible()){
  await viewer.getByRole('button',{name:/^Add .+ USDC by card$/}).click();
  console.log('[live] the viewer needs USDC: finish the Crossmint card checkout in the viewer window');
  test.info().annotations.push({type:'top-up',description:'Crossmint card checkout'});
  await expect(viewer.getByText('Your USDC arrived.')).toBeVisible({timeout:msUntilClose(market)});
}
```

**Recibo de resolución (selectores de `plot-resolution-card.tsx`, igual que los E2E de harness):**

```ts
const own=viewer.getByRole('article',{name:`Resolution of ${title}`});
const row=(label:string)=>own.locator('dt',{hasText:label}).locator('xpath=following-sibling::dd[1]');
const stake=parseUsdc(await row('Your bet').innerText()),payout=parseUsdc(await row('Total payout (includes stake)').innerText());
expect(parseUsdc(await row('Net').innerText())).toBe(payout-stake);
await expect(own.getByRole('region',{name:'Your result'})).toContainText('Your net profit');
```

**Arreglo de UI (consola del streamer):**

```tsx
// antes
const stake=o.stake===null?null:`${formatPlot(o.stake)} PLOT`;
// después: el tipo local Market suma `asset?:Asset` (ya viene en /markets); sin asset sigue siendo PLOT,
// igual que `assetOf` de plot-market-panel.tsx:218
const asset=m.asset??plotAsset;
const stake=o.stake===null?null:`${formatAssetAmount(o.stake,asset)} ${asset.symbol}`;
```
