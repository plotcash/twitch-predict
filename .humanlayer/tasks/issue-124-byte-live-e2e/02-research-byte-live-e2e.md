---
date: 2026-12-05
git_commit: 8016e891abeacfb3b3c7c4582e97e8ec10f90b5f
branch: agent/issue-124-probar-byte-usdc-incentivos-de-punta-a-p-b89y
repository: plotcash/twitch-predict
topic: Live suite, UI y backend de mercados Byte USDC
type: research
tags: [byte, usdc, live-suite, incentives, playwright]
status: complete
---

# Research: live suite, UI y backend Byte

## Research Question

Las 8 preguntas de `01-research-questions-byte-live-e2e.md` (live suite, endpoints, UI Byte, E2E de harness, provider Byte, scripts de evidencia, fondos, config pública).

## Research Methodology

Tres `rstack:factory-researcher` en paralelo (A: live suite y endpoints; B: UI Byte, E2E de harness y config pública; C+D: backend Byte, scripts y fondos), solo lectura, sin red. El coordinador verificó a mano `src/cloud/plot/twitch.ts:80-115`, `src/markets/byte/lifecycle.ts:91-108`, `src/markets/byte-provider.ts:215-230`, `src/plot/client-controller.ts:267`, `src/ui/plot-streamer-manager.tsx:28-71` y `src/ui/proposals-ui.tsx:3-29`.

## Summary

- El live suite tiene un solo spec (`tests/live/plot-live.live.ts`) que recorre PLOT con un solo viewer: crear, apostar, My bets, cerrar, cancelación automática por un solo lado, reembolso. Espera todo por UI (`toPass` + `reload`), no saltea nada y no lee config del provider. Los textos asumen PLOT (`PLOT to bet`, `you bet N PLOT`, `Streamer / treasury fee`).
- Un viewer solo puede apostar a **una opción** por mercado (`client-controller.ts:267`, "You already picked another option in this market.").
- Un mercado `locked` con apuestas de un solo lado (`state.sides===1`, contado sobre `market.pools` de Byte, que incluye apuestas hechas fuera de Plot) se **cancela solo** (`twitch.ts:105-107`). Resolver con ganador exige stake en las dos opciones.
- Byte pasa a `locked` recién al llegar `closeMs` (la ventana on-chain); "Close bets" en Plot no la acorta (`lifecycle.ts:97-98`). El streamer elige ganador ("Confirm winner") solo con `twitchStatus` y `chainStatus` en `locked` (`plot-streamer-manager.tsx:30,48`). También existe "Cancel and refund".
- `GET /api/plot/v1/markets` expone por mercado `providerId`, `asset`, `venue` e `incentives`; **no expone el `pm_…`**. `venue` solo existe si `lifecycle.binding()` encontró el `pm_…` vinculado (`byte-provider.ts:220-228`).
- `GET /api/plot/v1/config` devuelve el provider por defecto (`plot.config`); no informa flags. `incentives.canAdd` refleja `PLOT_BYTE_INCENTIVES` por mercado.
- Bounties: solo la opción respaldable que elige el streamer al crear (radio `name="backed"` en `MarketComposer`, default opción 1) acepta aportes; mínimo y máximo vienen de `incentive-quote`. Byte paga el bounty si la opción gana y lo devuelve a quienes aportaron si pierde o se anula; Plot no ejecuta esa devolución.
- Pago: Byte ejecuta `ClaimToken` solo segundos después de `/resolve`; respaldo del worker a los 10 min. Anulación: Byte devuelve solo; la posición queda `payout=stake`.
- Recarga: solo wallet gestionada con email; botón `Add {faltante} USDC by card`, diálogo `Pay by card` (checkout Crossmint), mínimo 1 USDC.

## Detailed Findings

### El live suite maneja dos navegadores reales y solo cubre PLOT con un viewer

- Config: `playwright.live.config.ts:1-4` (`testMatch:'*.live.ts'`, 15 min, 1 worker, reporter JSON `test-results/plot-live.json`).
- Navegadores: CDP (`PLOT_STREAMER_CDP`, `PLOT_VIEWER_CDP`, relay `npm run cdp:relay`) o perfiles persistentes `~/.plot-live/<role>` (`tests/live/profiles.ts:4`, `scripts/plot-live-login.ts`). Viewport 390×844, `${base}/app` (`plot-live.live.ts:41-52`).
- `beforeAll` exige la región "Streamer console" (`:75-78`). Serial, una conexión para todas las corridas.
- Pasos (`:86-155`): composer (`Question`, `Option 1/2`, `Betting window (seconds)`, `#plot-market-composer` → `Create market`); estado `.phone-manager-chain-market .phone-status` = `Bets open`; card `.phone-market` con `hasText:title`; sheet `PLOT to bet`, `.phone-bet-estimate`, `Confirm bet`; `betOutcome`/`assertPlaced` (`bet-step.ts`) con `BET_FAILURE` y `.phone-outcome-stake` = `you bet N PLOT`; OTP de Crossmint (`answerCodePrompt`, `PLOT_LIVE_OTP_FILE`); My bets (`group "View bets"` → `My bets`, `group "Your bet on …"`); `Close bets` → `Canceled` y `Canceled · every bet was refunded`; `article "Resolution of …"` con `dt`/`dd` (`Total payout (refund)`, `Net`, `Streamer / treasury fee`) y `Refund added to your balance`.
- `timeline(page)` registra requests `/api/plot/` y crossmint y anota `bet-stage`.
- Sin `test.skip`. `live-browsers` no existe en el repo.
- Testing patterns: la lógica pura vive en `bet-step.ts` con unit tests en `tests/plot-live-bet-step.test.ts` (fakes `Probe`); el spec no corre en CI.

### La API expone provider, venue e incentivos por mercado, y el resultado personal por cuenta

- `GET /api/plot/v1/markets[?plotBroadcaster=]` (`provider-router.ts:37`, `src/markets/read.ts:12-17`, caché 3 s): `id`, `predictionId`, `title`, `providerId`, `asset`, `options[{id,label,stake,optionIndex}]`, `twitchStatus`, `chainStatus`, `winnerId`, `venue{by,account,minBet,maxBet,maxPool}`, `incentives{canAdd,backedOutcomeId,options[{outcomeId,amount,backers}]}`. Para Byte el id es `byte:<predictionId>`.
- `GET /api/plot/v1/account?providerId=byte-usdc-devnet` (Bearer): `{wallet,balance,positions[{marketId,optionId,stake,payout|null,claimed,chainStatus}]}` (`byte-provider.ts:115-135`). El neto lo calcula la UI.
- `pm_…`: solo en `plot_private.plot_twitch_markets.provider_market_id` y logs de operador; ningún endpoint lo devuelve.
- `GET /api/health` no informa el provider.

### La UI Byte reutiliza los componentes PLOT y cambia por `venue`, `asset` e `incentives`

- Card (`plot-market-card.tsx`): `Fees included by Byte`, `USDC at stake`, botón de opción con `you bet {monto} USDC`, `data-key`, `data-chosen-outcome`. Sin `data-testid`.
- Sheet (`bet-sheet.tsx`): diálogo `Confirm bet`, campo `USDC to bet`, filas `Limits`, `Closes`, `Network fee`; sin estimación; alertas de mínimo/máximo/pozo.
- Recarga: `canTopUp` (`plot-market-panel.tsx:329`); botón `Add {faltante} USDC by card`; `POST …/actions/{intentId}/onramp`; diálogo `Pay by card` con `Waiting for your USDC…`, `Your USDC arrived.`; `enough_usdc` confirma directo.
- Bounty (`optimistic-incentive.tsx`): `.phone-incentive`, etiqueta `{Opción} bounty`, botón `button.phone-incentive-add` con `aria-label="Add USDC bounty to {Opción}"`; diálogo `Add bounty`, campo `USDC to add`, límites `Min N USDC · Max M USDC`; estado `p.phone-bounty-note[role=status]` con `Bounty added: …`, `Registering your bounty with Byte…` o `Byte did not record this bounty…`.
- Resolución (`plot-resolution-card.tsx`): `article.plot-resolution[data-state=won|lost|void][aria-label="Resolution of {título}"]`; `[aria-label="Market result"]` con `.resolution-outcome` `winner/loser/neutral` y textos `Won/Lost/Voided`; `section[aria-label="Your result"]` con `Your net profit|Your net loss|Bet refunded · No gain or loss|Payout pending`; neto `p[aria-label="Net +0.8 USDC"]` (signo `−` U+2212); `dl.resolution-receipt` con `Your bet`, `Total payout (includes stake)` o `(refund)`, `Net`, `Fees` = `Included by Byte in the payout`; entrega `p.resolution-delivery[role=status]`: `Byte sends it to your wallet automatically.`, `Paid to your wallet`, `Sending your refund to your wallet…`, `Refunded to your wallet`. Bounty aparte: `section.resolution-bounty[aria-label="Bounty result"]` con `dl.phone-incentive-result[data-paid]` (`… paid out by Byte`, `Not paid · …`, `N USDC refunded to backers · market voided`).
- Streamer (`plot-streamer-manager.tsx`): radios de ganador y `Confirm winner` / `Cancel and refund` en `locked`; badges `Resolved` / `Settling`; `MarketComposer` tiene radio `name="backed"` (default 0) para la opción respaldable.
- Testing patterns: `tests/byte-usdc-bet.e2e.ts` y `tests/byte-incentives.e2e.ts` montan `tests/fixtures/byte-market-harness.tsx` con `page.route` sobre `/api/plot/v1/**` y wallet falsa; 360×800 y 320×740; textos exactos.

### El provider Byte crea por API partner, resuelve/anula con una llamada y Byte paga solo

- `PLOT_MARKET_PROVIDER` elige dónde nacen los mercados (`src/markets/factory.ts:9-29`); con key y devnet Byte queda registrado igual.
- Creación `POST /api/partner/markets` con `idempotency-key`, ventana 60–604800 s, verificación `assertUsdcMarket` y `UPDATE … provider_market_id` (`lifecycle.ts:17-83`). Ambiguo → `ambiguous:…`; 4xx → reintento a 120 s; sin `pm_…` tras `close+60 s` → `never_created`.
- `read`: `resolved`/`invalid`→`canceled`/`open` hasta `closeMs`/`locked` (`lifecycle.ts:91-98`). `resolve` → `POST /resolve {winner}`; `cancel` → `invalidate`.
- Reconciler (`twitch.ts:101-115`): cancela vacío al cierre, un solo lado en `locked`, timeout o `phase='canceled'`; resuelve con `m.phase='resolved'`, `locked` y pasado `closes_at`. Worker cada 5 s; la API adelanta al actuar el streamer.
- Pago: `ClaimToken` de Byte; respaldo `payout.ts` con `GRACE_MS=600_000`.
- Bounties: `byte-incentive-worker` con `PLOT_BYTE_INCENTIVES=1`; intent 120 s; `DEADLINE_MARGIN_MS=135_000`.

### Scripts de evidencia y checklist pendientes

- `scripts/byte-devnet-evidence.ts`: mercado A (crear, apostar 1 USDC, top-up, resolver, pago) y B (topes 6015/6016, invalidar, reembolso, reintento idempotente). `--incentive`: bounty de 1 USDC, `incentiveTotals`, `incentive-quote`, reenvío, resolver o `void`. Salidas en `issue-110…/08-evidencia-devnet.md` e `issue-111…/08-evidencia-devnet.md`. No existen todavía.
- `docs/deployment/byte-usdc.md:46-64`: checklist sin marcar. `07-progreso.md` de 110 y 111: evidencia pendiente del operador.

### Fondos de devnet

| Paso | Quién paga | Monto |
|---|---|---|
| Apuesta | USDC del viewer | mínimo 0,1 USDC (`BYTE_MIN_BET`); topes de `/api/bets/open` |
| Rent cuenta `bet` | sponsor de Plot (SOL) | `rentExempt(146 bytes)` |
| Bounty | USDC del viewer al escrow | `incentive-quote` (min/max) |
| Recarga | tarjeta (Crossmint staging) | mínimo 1 USDC |
| Respaldo de pago | sponsor (comisión) | — |

No hay faucet de USDC en el repo.

## Code References

- `tests/live/plot-live.live.ts:1-155`, `tests/live/bet-step.ts:1-28`, `tests/live/README.md`
- `src/cloud/plot/twitch.ts:80-115`
- `src/markets/byte/lifecycle.ts:17-108`, `src/markets/byte-provider.ts:115-135,215-230,295`
- `src/plot/client-controller.ts:158,267,301-314`
- `src/ui/plot-streamer-manager.tsx:16-71`, `src/ui/proposals-ui.tsx:3-29`
- `src/ui/components/{plot-market-card,bet-sheet,optimistic-incentive,plot-resolution-card}.tsx`
- `src/cloud/provider-router.ts:15-82`, `src/markets/read.ts:12-17`

## Architecture Documentation

```text
streamer UI ─/api/plot/manage/action─► API ─advanceTwitchMarket─► Byte lifecycle ─partner API─► Byte
viewer UI ─/providers/byte-usdc-devnet/managed-intents─► API (PlaceBetToken) ─Crossmint/Swig─► devnet
worker (5 s): reconcile (lock/cancel/resolve) · payout respaldo (10 min) · incentive registration
viewer UI ◄─ GET /markets (providerId, venue, incentives) · GET /account?providerId (positions)
```

## Open Questions

- Si Byte acepta Swig como bettor y si la ruta partner `/incentives` existe: solo lo responde la evidencia del operador.
- Cómo se ve la devolución del bounty en la wallet del viewer (solo hay texto `refunded to backers`; el saldo USDC lo da `/api/plot/v1/account?providerId=…`).
