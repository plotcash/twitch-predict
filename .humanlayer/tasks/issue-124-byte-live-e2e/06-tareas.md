---
task: issue-124-byte-live-e2e
type: tareas
functional: 04-spec-funcional.md
technical: 05-spec-tecnica.md
---

# Tareas: flujo Byte en el live suite (#124)

Reglas para todas las tareas:

- **Prohibido** correr `npm run test:live`, `playwright test -c playwright.live.config.ts` sin `--list`, `scripts/byte-devnet-evidence.ts` o cualquier cosa que firme en devnet. No tocar variables de producción ni la key.
- Leer antes: `05-spec-tecnica.md` § "Interfaces" (la parte de tu archivo) y los CA citados de `04-spec-funcional.md`.
- Estilo del repo: código compacto como `tests/live/bet-step.ts`; imports con `.js`; unit tests con `node:test` + `node:assert/strict` como `tests/plot-live-bet-step.test.ts`.

## Agrupación sugerida

| Implementador | Tareas | Motivo |
|---|---|---|
| **I1 (live suite)** | T1 → T2 → T3 → T4 → T5 | Acopladas: T3 y T4 usan las interfaces de T1/T2 (`LiveMarket`, `ByteLiveConfig`) y escriben el mismo estado (`watchApp`, conexiones de navegador en `session.ts`); T4 y T5 editan `session.ts`/`plot-live.live.ts` y crean `byte-live.live.ts` |
| **I2 (UI)** | T6 | Independiente: solo `src/ui/plot-streamer-manager.tsx` y sus tests |
| **I1** | T7 | Documenta lo que hace T5 (variables, nombres de tests) |

T6 puede ir en paralelo con T1–T5. T7 después de T5. T8 cierra.

---

## T1 · Helpers puros de mercados y montos

- **Archivos:** `tests/live/markets.ts` (nuevo), `tests/plot-live-markets.test.ts` (nuevo).
- **Estado que escribe:** ninguno (funciones puras).
- **CA:** CA-4, CA-5, CA-8, CA-9, CA-10, CA-11, CA-13 (`msUntilClose`), CA-15, CA-16, CA-17.
- **Qué:** implementar exactamente las firmas de `05-spec-tecnica.md` § `tests/live/markets.ts`. Mensajes de `providerSkip` y `balanceError` literales de CA-4, CA-5 y CA-17. `usdcStakeLabel` usa `formatAssetAmount` de `src/markets/amount.ts` con `USDC`. `parseUsdc` acepta `+`, `-`, `−` (U+2212) y separador de miles `,`.
- **Tests** (nombres exactos de la tabla CA → test): `providerSkip skips the Byte flow on a PLOT market`, `providerSkip skips the PLOT flow on a Byte market`, `parseMarkets keeps providerId, venue, incentives, closesAt and optionIndex and drops invalid entries`, `parseMarkets reports canAdd false when incentives are off`, `parseLimits reads the bounty sheet limits in USDC units`, `bountyOf and stakeOf read option totals`, `usdcStakeLabel matches the card label`, `msUntilClose leaves the margin and never goes negative`, `parseUsdc reads signed USDC amounts including U+2212`, `winReceiptError accepts net = payout − stake > 0 and rejects the rest`, `balanceError reports the USDC difference`. Fixtures de mercado: copiar la forma de `byteMarket`/`plotMarket` de `tests/byte-usdc-bet.e2e.ts:29-31`.
- **Verificación:** `npx tsx --test tests/plot-live-markets.test.ts && npm run typecheck && npx eslint tests/live/markets.ts tests/plot-live-markets.test.ts`
- **Depende de:** —

## T2 · Config Byte del suite y apuesta de contraparte

- **Archivos:** `tests/live/byte-config.ts` (nuevo), `tests/live/counter-bet.ts` (nuevo), `tests/plot-live-byte-config.test.ts` (nuevo).
- **Estado que escribe:** ninguno persistente (`ByteLiveConfig` se calcula al cargar; la clave vive solo dentro de `placeCounterBet`).
- **CA:** CA-1, CA-2, CA-3, CA-13.
- **Qué:** firmas y reglas de `05-spec-tecnica.md` § `byte-config.ts` y § `counter-bet.ts`. Mensajes literales de CA-1 (uno por variable, con su regla), CA-2, CA-3 y CA-13. `placeCounterBet` copia el patrón de `scripts/byte-devnet-evidence.ts:88,106-114,148,397-400` (génesis, `send`, `buildPlaceBetToken`, lectura del keypair). No escribir la clave en ningún log ni error.
- **Tests:** `invalid Byte live variables fail with the variable name and rule`, `Byte live defaults are 1 USDC, 1 USDC, min bounty and 300 s`, `a counter keypair inside the repository is rejected`, `without a counter keypair the resolution test is skipped with a clear message`, `counterBetInstruction is a PlaceBetToken on No signed by the counter keypair` (decodificar con `decodePlaceBetToken` y comparar `market`, `bettor`, `option:1`, `amount`), `loadKeypair errors never include the file contents` (archivo temporal en `os.tmpdir()` con contenido inválido que incluya un marcador; el mensaje no lo contiene). `placeCounterBet` **no** se ejecuta en tests (hace red).
- **Verificación:** `npx tsx --test tests/plot-live-byte-config.test.ts && npm run typecheck && npx eslint tests/live/byte-config.ts tests/live/counter-bet.ts tests/plot-live-byte-config.test.ts`
- **Depende de:** T1 (`units`). **Acoplada con T1, T5.**

## T3 · Extraer `session.ts` del spec PLOT

- **Archivos:** `tests/live/session.ts` (nuevo), `tests/live/plot-live.live.ts` (modificado).
- **Estado que escribe:** conexiones de navegador (`opened`) y el snapshot de `watchApp` por página, ambos dentro de `session.ts`.
- **CA:** CA-6, CA-7.
- **Qué:** mover sin cambiar comportamiento `base`, `answerCodePrompt` (+ `otpFile`), `plotPage`, `timeline`, `step`, el cierre de conexiones (`openBrowsers()`/`closeBrowsers()` que encapsulan `opened` y el `beforeAll`/`afterAll` actual) y el bucle de espera de la apuesta como `awaitBetPlaced(viewer,card,label)`. Agregar `watchApp` y `createMarket` según `05-spec-tecnica.md` § `session.ts` (`watchApp` usa `page.on('response')`, filtra `GET` de `/api/plot/v1/markets` y `/api/plot/v1/account?providerId=byte-usdc-devnet`, parsea con `parseMarkets`; ignora cuerpos que fallan). `plot-live.live.ts` queda con los mismos nombres de test, pasos, textos y anotaciones; aún sin skip (eso es T4).
- **Tests:** `tests/plot-live-bet-step.test.ts` sin cambios; typecheck; `--list` con los mismos nombres de test PLOT que antes (correr `--list` antes de editar, guardar la salida en el scratchpad y compararla después).
- **Verificación:** `npm run typecheck && npx eslint tests/live && npx tsx --test tests/plot-live-bet-step.test.ts && npx playwright test -c playwright.live.config.ts --list`
- **Depende de:** T1. **Acoplada con T4, T5** (mismo `session.ts`).

## T4 · Skip del spec PLOT cuando el mercado es Byte

- **Archivos:** `tests/live/plot-live.live.ts`.
- **Estado que escribe:** ninguno nuevo (lee `watchApp` del streamer).
- **CA:** CA-5, CA-6.
- **Qué:** el paso de creación usa `createMarket(streamer,streamerApp,{title,window:windowSeconds})`; luego `const skip=providerSkip(market,'solana-devnet');test.skip(skip!==null,skip??'');`. Nada más cambia.
- **Tests:** `providerSkip skips the PLOT flow on a Byte market` (de T1); typecheck; `--list`.
- **Verificación:** `npm run typecheck && npx eslint tests/live/plot-live.live.ts && npx playwright test -c playwright.live.config.ts --list`
- **Depende de:** T1, T3. **Acoplada con T3, T5.**

## T5 · Spec Byte: resolución con pago y anulación con devolución

- **Archivos:** `tests/live/byte-live.live.ts` (nuevo). Si hace falta un helper Playwright compartido, en `tests/live/session.ts`.
- **Estado que escribe:** conexiones y `watchApp` vía `session.ts`; ningún estado propio fuera del test.
- **CA:** CA-1 (carga), CA-3, CA-4, CA-8 a CA-18.
- **Qué:** seguir `05-spec-tecnica.md` § `byte-live.live.ts` (estructura, nombres de test, pasos de A y B) y los snippets de `03-design-discussion-byte-live-e2e.md` § "Patterns to follow". `repoRoot` = `fileURLToPath(new URL('../../',import.meta.url))` (o el equivalente que compile con el `tsconfig`). `byteLiveConfig` se llama al nivel superior. En A, `counterSkip` va antes de crear el mercado. Todos los textos y selectores salen de `02-research-byte-live-e2e.md` § "La UI Byte…" y de `src/ui/components/plot-resolution-card.tsx`. Cada test con `test.setTimeout(25*60_000)`; no tocar `playwright.live.config.ts`. Anotaciones: `byte-market`, `bounty` (CA-10), `top-up` (CA-12), `counter-bet` (solo firma y pubkey).
- **Tests:** unit de T1/T2 (lógica); typecheck; `--list` muestra, en orden, `byte market resolves and pays: create, bounty, bet 1 USDC, resolve, payout` y `byte market voids and refunds: create, bounty, bet 1 USDC, void, refund`; con `PLOT_LIVE_BYTE_WINDOW=30 npx playwright test -c playwright.live.config.ts --list` falla con el mensaje de CA-1.
- **Verificación:** `npm run typecheck && npx eslint tests/live && npx playwright test -c playwright.live.config.ts --list && ! PLOT_LIVE_BYTE_WINDOW=30 npx playwright test -c playwright.live.config.ts --list && git diff --exit-code playwright.live.config.ts`
- **Depende de:** T1, T2, T3. **Acoplada con T2, T3, T4.**

## T6 · Pozos Byte en USDC en la consola del streamer

- **Archivos:** `src/ui/plot-streamer-manager.tsx`, `tests/plot-streamer-manager.test.ts` (nuevo), `tests/byte-streamer-console.e2e.ts` (nuevo). `tests/fixtures/plot-manager-harness.tsx` sin cambios.
- **Estado que escribe:** ninguno (render).
- **CA:** CA-19, CA-20, CA-21.
- **Qué:** `05-spec-tecnica.md` § `src/ui/plot-streamer-manager.tsx`: `asset?:Asset` en el tipo local `Market`, `optionStakeLabel` exportada, reemplazar `${formatPlot(o.stake)} PLOT` en los dos usos (radio y resultado, mismo `const stake`). No tocar `Your fee`.
- **Tests:**
  - unit `tests/plot-streamer-manager.test.ts`: `optionStakeLabel shows Byte pools in USDC` (`'1000000'` → `1 USDC`, `'250000'` → `0.25 USDC`, `null` → `null`), `optionStakeLabel keeps PLOT when the market has no asset` (`'100'` → `100 PLOT`, `'1000'` → `1,000 PLOT`).
  - E2E `tests/byte-streamer-console.e2e.ts`: `Byte pools show in USDC in the streamer console at 360 and 320`. Patrón de `tests/plot-manager-layout.e2e.ts` (bundle esbuild del harness, `page.route` de `/api/plot/v1/markets?plotBroadcaster=123` y `/api/plot/manage/action`, `emulateMedia({reducedMotion:'reduce'})`). Un mercado Byte (`asset:{id:'usdc',symbol:'USDC',decimals:6}`, stakes `1000000`/`250000`) y uno PLOT sin `asset` (stake `100`). Para 360×800 y 320×740: fase `open` (ver `1 USDC`, `0.25 USDC`, `100 PLOT`; la tarjeta Byte no contiene `PLOT`); `Close bets` → fase `locked` (radios con montos USDC); fase `resolved` con `winnerId` (ver `Winner · 1 USDC`, `Lost · 0.25 USDC`); `scrollWidth<=innerWidth`; alto de opciones y botones ≥ 44 px; capturas en `test-results/issue/byte-streamer-console-{360,320}.png`.
- **Verificación:** `npx tsx --test tests/plot-streamer-manager.test.ts tests/byte-docs.test.ts && npm run typecheck && npm run lint && INSTABOX_HEADLESS=1 bash scripts/with-postgres.sh npx playwright test tests/byte-streamer-console.e2e.ts tests/plot-manager-layout.e2e.ts`
- **Depende de:** —. **Independiente.**

## T7 · Documentación

- **Archivos:** `tests/live/README.md`, `docs/deployment/byte-usdc.md`.
- **Estado que escribe:** ninguno.
- **CA:** CA-22, CA-23.
- **Qué:** README en inglés, como el actual: sección "Byte flow (USDC + bounties)" con lo que pide CA-22 (qué recorre A y B; `npm run test:live -- byte-live`; tabla de variables de `04-spec-funcional.md`; preparación de viewer y contraparte fuera del repo; tabla de fondos por corrida; recarga manual con la tarjeta de prueba de Crossmint staging y subir `PLOT_LIVE_BYTE_WINDOW` para hacerla; skips simétricos con los mensajes literales; si A falla, B no corre en esa corrida: `-g "voids"` para correr solo B). Actualizar la línea "Resolving with a winner needs a second bettor on No, so this suite does not cover it" para decir que el flujo Byte lo cubre con la contraparte. En `docs/deployment/byte-usdc.md` § Habilitación, agregar el paso 5 de CA-23 (en español, como el doc), sin marcar el checklist ni quitar "pendiente del operador".
- **Tests:** `tests/byte-docs.test.ts` (debe seguir pasando: 7 casillas sin marcar en el checklist, "OK explícito del usuario", "evidencia devnet", "pendiente del operador", sin `byk_`).
- **Verificación:** `npx tsx --test tests/byte-docs.test.ts`
- **Depende de:** T5 (nombres de tests y variables definitivos).

## T8 · Verificación final y PR

- **Archivos:** ninguno nuevo (salvo `07-progreso.md`).
- **CA:** todos (tabla CA → test de `05-spec-tecnica.md`).
- **Qué:** correr la verificación global de `05-spec-tecnica.md`. Abrir la PR con: resumen, capturas de T6 (antes/después a 360 y 320 px), salida de `--list`, los **pasos manuales de `ram4-dev`** de `04-spec-funcional.md` copiados tal cual, y `Closes #124`. **No encolar** (`gh pr merge --auto` no): label `agent:review`.
- **Verificación:** el bloque "Verificación global" de `05-spec-tecnica.md`, todo en verde.
- **Depende de:** T1–T7.
