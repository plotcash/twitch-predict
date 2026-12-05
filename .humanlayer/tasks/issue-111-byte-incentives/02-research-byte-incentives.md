---
date: 2026-12-05
git_commit: 8046cd9
branch: agent/issue-111-conectar-la-ui-de-incentivos-con-los-inc-jnm5
repository: plotcash/twitch-predict
topic: Incentivos de mercado — proveedores, API, UI y API pública de Byte
type: research
tags: [byte, incentives, providers, ui, usdc]
status: complete
---

# Research · incentivos (issue-111)

## Research Question
Las 7 preguntas de `01-research-questions-byte-incentives.md`.

## Research Methodology
4 `rstack:factory-researcher` en paralelo: (A) interfaz de proveedor y adapter Byte, (B) rutas, sesión, idempotencia y validación on-chain, (C+D) UI de incentivos, diseño y tests, (E) API pública de Byte (GET/OPTIONS/POST sin credenciales, bundle JS de app.bytearena.fun, IDL devnet). El coordinador verificó en el bundle el helper de fetch y el valor de `tx`.

## Summary
- `MarketProvider` (`src/markets/provider.ts:17-33`) tiene un único patrón de capacidad opcional: métodos opcionales (`fundingTarget?`, `topUpUsdc?`) que el consumidor chequea con `if(!provider.x)`. No hay nada de incentivos en proveedores, adapter, rutas ni `PlotReadMarket`.
- El adapter Byte habla con Byte solo con key de partner (`Bearer`), por `BytePartnerClient` con `fetch` inyectable; ignora `incentives`, `incentiveTotals` y `sol.incentives`/`sol.escrow`.
- Las apuestas Byte usan `ManagedIntents` (tabla `plot_managed_intents`, idempotencia `(user_id, idempotency_key)` + `request_hash`) y validan la instrucción byte a byte antes y después de firmar.
- La UI de incentivos existe (`IncentiveBar`, `IncentiveSheet`, `IncentiveResult`) pero ninguna pantalla le pasa datos; `IncentiveSheet` no se usa.
- En Byte, un incentivo **no es una instrucción del programa**: es una transferencia SPL plana (`createATA idempotente` + `transferChecked`) del usuario al ATA USDC del `escrow` (BUKuDv…, la authority de Byte), seguida de `POST /api/predictions/{id}/incentives {option, tx:<firma>}` con cookie de sesión de Byte. El dinero va al "agent"/callsign de Byte si gana la opción respaldada; si gana otra o se anula, vuelve al incentivador. Hay rutas partner `/api/partner/markets/{id}/incentive(s)` que piden key; su payload no se pudo ver.
- `cutoff`/`ratio` no aparecen en el cliente de Byte. La web usa `GET /api/predictions/{id}/incentive-quote?option=i&bet=n` → `{min, room, max?, deadline, open, reason}`.

## Detailed Findings

### 1. Capacidad opcional = método opcional del proveedor
- `provider.ts:29` `fundingTarget?(actor,market,intentId)`, `:30` `topUpUsdc?(wallet,receiptEmail,requiredUnits)`; consumidos en `src/markets/funding.ts:20` (`if(!provider.fundingTarget…) reject`). Byte implementa `fundingTarget` (`byte-provider.ts:349`), PLOT `topUpUsdc` (`solana-provider.ts:125`).
- `MarketView` (`provider.ts:14-16`) ya tiene un campo opcional `venue?` que `read.ts:16` expone como `venue:chain?.venue??null` → llega a la UI como `PlotReadMarket.venue`.
- `ProviderAction` no tiene acciones de incentivos. `byte-provider.ts` `invoke` acepta solo `INTENT_ACTIONS` (`:105`), el resto 404.
- Selección: `factory.ts:15-34` (`PLOT_MARKET_PROVIDER`, key `PLOT_BYTE_API_KEY||BYTE_API_KEY`), `registry.ts:38-70` (`MarketProviders.get/forMarket/plot/current`).

### 2. Adapter Byte: cliente partner, transporte, montos y estados
- `src/markets/byte/partner-client.ts`: `config()` GET `/api/bets/open` (sin auth, caché 60 s, `:68`), `create` POST `/api/partner/markets` (idempotency-key, `:80`), `market(id)` GET `/api/partner/markets/{id}` (caché 3 s, `:86`), `resolve`, `invalidate`, `chainSync` (`:93-102`). Auth `authorization: Bearer ${key}` (`:119`). Timeout 20 s, `redirect:'error'`. `ByteError(kind:'ambiguous'|'rejected'|'mismatch')`: 4xx rejected, 5xx/red ambiguous; mensajes fijos, nunca reenvía el cuerpo de Byte (`:4-28`).
- Esquemas zod `:30-41`: `amount` entero o string → `bigint` (unidades base, USDC 6 decimales). `configSchema` solo lee `sol.{programId,cluster,usdcMaxBet,usdcMaxPool,usdc}`; `config()` exige constantes de programa/mint/decimales o lanza `mismatch` 503 "Byte bets are paused." (`:67-72`).
- `ByteMarket={id;title;options;currency;status:'open'|'resolved'|'invalid';openMs;closeMs;chain:{market;settled};pools:bigint[];total;winner;weightNow}`.
- Estados (`byte/lifecycle.ts:223-231`): resolved→`resolved`, invalid→`canceled`, si no `open` hasta `closeMs` y `locked` después. Opciones por índice contra `outcomes[]` de `plot_twitch_markets`.
- `byte-provider.ts`: config `{id:'byte-usdc-devnet',asset:{id:BYTE_USDC_MINT,symbol:'USDC',decimals:6},execution:'solana'}` (`:286`); `marketView` llena `venue` (`:290-296`); `position` (`:184-204`) payout = stake si anulado, 0 si perdió, USDC observado on-chain si ganó.
- Mercado abierto para apostar (`byte/bet-builder.ts:20-60`): SQL `phase='open' AND closes_at>now()+15s AND provider_market_id IS NOT NULL` + `partner.market(pm).status==='open'` y `closeMs>now+15s`; si no, `ProviderError('This market is closed.',409,'market_closed')`; Byte caído → 503 "Nothing was charged."

### 3. Rutas, sesión, errores
- `src/server.ts` importa `src/cloud/server.js`; rutas en `src/cloud/app.ts` y `src/cloud/provider-router.ts` (montado en `/api/plot/v1`, `app.ts:123`). Middleware: `no-store`, 403 a origin ajeno y `sec-fetch-site: cross-site`, CORS permite `Idempotency-Key`.
- `GET /markets?plotBroadcaster=` (`provider-router.ts:37`, caché 3 s por filtro) → `read.ts`.
- Intents Byte: `/providers/:providerId/managed-intents` (`:75-81`). Todo pasa por `invoke(action,options)` (`:44-54`): sesión `accounts.me(Bearer)` (`SessionError`→401), `user.wallet` o 403 `Wallet not verified`, streamers no apuestan, proveedor por `:providerId` o `providers.forMarket`, `Idempotency-Key` del header → `input.key`.
- En el proveedor Byte, `requireWallet` → `accounts.ownsWallet` o 403 `Wallet no longer linked` (`byte-provider.ts:136`); `Wallet mismatch` 403 (`:262`).
- `respondError` (`:41-43`): `ProviderError`→`{error,code}` con su status, `ZodError` 400, resto 409 genérico.

### 4. Idempotencia y validación on-chain de la apuesta Byte
- `migrations/007-plot-managed-intents.sql`: `plot_managed_intents(id, user_id, idempotency_key, request_hash, wallet, operation, program_id, instruction, accounts jsonb, created_at, expires_at, status, signature)` con `UNIQUE(user_id,idempotency_key)` e índice único parcial por `signature`. Vive en la base del sponsor; `initializeManagedIntents` la aplica con advisory lock (`managed-intents.ts:25-35`). Byte la reutiliza filtrando `program_id`.
- `ManagedIntents.prepare` (`managed-intents.ts:81-100`): `requestHash=sha256(canonical(...))`; misma clave+hash → mismo intent; otro hash → `Idempotency conflict`. `submit` (`:101-125`) `FOR UPDATE`, misma firma idempotente, otra firma → error, `Signature already used`. `recoverIntentOwner` (`solana-provider.ts:24-29`).
- Validación (`byte/program.ts:64-90`, `managed-intents.ts:57-76`): una sola instrucción, programa, data canónica, cuentas exactas (mint y ATAs incluidos), firmante = wallet (o CPI Swig/Crossmint), `blockTime` dentro de la ventana; broadcast de Phantom (`byte-provider.ts:194-213`) compara tx firmada con el intent.
- Compra PLOT con USDC (`src/cloud/plot/usdc-payment.ts:25`) verifica un `transferChecked` con mint, authority, source, destination y amount exactos y guarda en `plot_private.plot_usdc_payments` con `ON CONFLICT` — único verificador existente de una transferencia SPL plana.
- Cliente: `IntentState.key` persistida (`src/plot/managed-wallet.ts:130-143`); repite la clave al reintentar.

### 5. UI de incentivos y pantalla de mercado
- `src/ui/components/optimistic-incentive.tsx`: `MarketIncentive={outcomeId;amount;goal?;backers}` (`:14`, unidades base string); `usdcAsset={id:'usdc',symbol:'USDC',decimals:6}`; `incentiveProgress` (`:19-23`); `IncentiveBar({incentive,outcomeTitle,channel,asset,management,onAdd?})` (`:26-35`, "☀ X bounty", `135 / 200 USDC`, `role="img"`, notas "Be the first · goes to @canal if X", "For @canal if X", botón Add 44 px con `aria-label="Add USDC bounty to X"`); `IncentiveSheet` (`:38-55`, `Sheet` + `AmountField` quick 5/10/25, "Not a bet: you don't win anything.", resumen "If X wins · @canal gets…", sin uso); `IncentiveResult` (`:58-65`, `135 USDC → @canal` / `Not paid · X lost`, `Backers N`, null si monto 0 o sin ganador).
- `plot-market-card.tsx:15-35` props `incentive?`, `onAddIncentive?`; muestra `IncentiveBar` si `outcomeId` coincide; Add solo si `ready&&enabled` (`:41,68`). Solo un incentivo (una opción) por tarjeta.
- `plot-resolution-card.tsx:12-30` props `incentive?`; `IncentiveResult` solo si resuelto (`:107`); anulado no lo pinta. Bloque personal separado (`section.resolution-personal`).
- Pantalla: `src/ui/plot-market-panel.tsx` (pestaña Active `:246` con `PlotMarketCard`, My bets `:255` con `PlotResolutionCard paidBy={market.venue?.by}`); datos de `PlotClientController.readMarkets()` (`src/plot/client-controller.ts:108-115`) → `PlotHttpReadClient.markets()`; `poll` cada 10 s (`:118`). `PlotReadMarket` (`src/plot/plot-read-client.ts:5-15`) sin incentivo. `streamer-app.tsx:16` usa la tarjeta con `enabled={false}`.
- Showcase estático `public/optimistic-incentive-options.html` (no importa React).

### 6. Diseño
- `DESIGN.md`: tokens Ember; incentivo `--incentive-rgb:245 196 81`, `--incentive-ink:#ffd77a` (`public/mobile-app.css:482-503`, `.phone-incentive-add` min 44×44); texto secundario ≥ `#8f8a86`; Space Grotesk tabular para cifras; UI en inglés (§9); §6 describe el incentivo como "todavía no en main" y nombra `IncentiveGoal` y "(optimistic)" que no existen; §7 incentivo en bloque aparte, signos `+`/`−`.
- `AmountField` y `BetSheet` (`src/ui/components/bet-sheet.tsx`): límites con alertas, `cap`, `quick` limitado por venue, botón `phone-confirm`.

### 7. Tests (patrones)
- Unit: `node:test`; `tests/fixtures/byte-transport.ts` `byteFixture()` → `{state,fetch,connection,key}` (sin incentivos en `FixtureMarket`; `/api/bets/open` sin `incentives`/`escrow`, `:75-81`); `tests/byte-bet-intents.test.ts` monta `cloudApp` real con `withDatabase` y `call(method,path,token,body,key)`; `tests/byte-partner-client.test.ts` con `stub(...replies)`.
- E2E: `tests/byte-usdc-bet.e2e.ts` compila `tests/fixtures/byte-market-harness.tsx` (renderiza `PlotMarketExperience` con wallet de prueba) e intercepta `/api/plot/v1/**` con `page.route` desde un `State`; `sizes=[360×800, 320×740]`, `reducedMotion:'reduce'`, helper `fits(page)` (sin scroll horizontal, botones ≥ 44 px); test `settlement states at 360 and 320` (`:231-274`). `tests/optimistic-incentive.test.ts` 5 casos con `renderToStaticMarkup`.

### 8. API pública de Byte (observado 2026-12-05, sin credenciales)
- `GET /api/bets/open` 200: `markets:[]` (no había mercados abiertos), `sol.escrow`=`sol.authority`=BUKuDv…, `sol.usdc={mint 4zMMC9…,decimals 6,tokenProgram Tokenkeg…,sponsor}`, `sol.incentives={cutoff:0.5,ratio:1}`.
- `GET|POST /api/predictions/x/incentives`, `GET /api/predictions/x/incentive-quote?option=0` → 404 `no such prediction` (id inexistente; el ticket observó `login required` con un id real). `GET|POST /api/partner/markets/x/incentive(s)` → 401 `needs a partner key: Authorization: Bearer byk_…`. OPTIONS 204, CORS `*`.
- Bundle (`/_next/static/chunks/2391-*.js`): fetch con `credentials:"same-origin"` (cookie de Byte). Incentivo suelto: `G5({rpcUrl,escrow,amount,token})` arma `createAssociatedTokenAccountIdempotent(payer, ataEscrow, escrow, mint)` + `transferChecked([12, amount u64 LE, decimals])`, envía y confirma, devuelve la **firma**; luego `POST /incentives {option, tx:<firma>}` → `{market}`. Con apuesta: `sponsor-bet {option,amount,wallet,incentive}` devuelve tx con 3 instrucciones (apuesta, ATA, transferChecked). Monto `BigInt(Math.round(n*10**decimals))`.
- Reglas visibles: `incentive-quote` → `{min ("at least what is bet against this side"), room ("the average volume per side"), max?, deadline, open, reason}`; errores "this server takes no incentives" (sin escrow), "this prediction isn't on-chain yet", regex `/incentive|cap |nothing is bet|no wallet to pay|too late/`.
- Textos: "Your money waits in escrow and goes to {callsign} only if that side happens", "Refunded if another side wins or the prediction is voided."
- `incentiveTotals`: `number[]` alineado a opciones, se formatea con helper por moneda → probablemente unidades humanas (inferido). `market.incentives` por mercado: forma no encontrada.
- IDL Anchor del programa devnet: no existe (`getAccountInfo` null). `/docs` y rutas de OpenAPI: 404.

## Code References
`src/markets/provider.ts:14-33` · `src/markets/funding.ts:20` · `src/markets/read.ts:16` · `src/markets/factory.ts:15-34` · `src/markets/registry.ts:38-70` · `src/markets/byte-provider.ts:105,136,184-213,262-296,349` · `src/markets/byte/partner-client.ts:4-131` · `src/markets/byte/lifecycle.ts:188-239` · `src/markets/byte/bet-builder.ts:14-62` · `src/markets/byte/program.ts:64-90` · `src/cloud/provider-router.ts:17-98` · `src/cloud/app.ts:26-123` · `src/cloud/plot/managed-intents.ts:25-170` · `src/cloud/plot/usdc-payment.ts:25-47` · `migrations/007-plot-managed-intents.sql` · `src/plot/managed-wallet.ts:130-143` · `src/plot/plot-read-client.ts:5-15` · `src/plot/client-controller.ts:108-115` · `src/ui/plot-market-panel.tsx:113-255` · `src/ui/components/optimistic-incentive.tsx` · `plot-market-card.tsx:15-96` · `plot-resolution-card.tsx:12-130` · `public/mobile-app.css:482-503` · `tests/fixtures/byte-transport.ts:58-81` · `tests/byte-bet-intents.test.ts:55-200` · `tests/byte-usdc-bet.e2e.ts:7-77,231-274` · `tests/fixtures/byte-market-harness.tsx`

## Architecture Documentation
```
UI (plot-market-panel) --poll 10s--> GET /api/plot/v1/markets --> read.ts --> provider.marketView (venue)
UI --Idempotency-Key--> /providers/:id/managed-intents --> provider-router.invoke --> byte-provider.invoke
     --> ManagedIntents.prepare/submit (plot_managed_intents) --> BytePartnerClient (Bearer partner key) --> Byte
Byte web (incentivo): wallet --transferChecked--> ATA USDC del escrow Byte --firma--> POST /api/predictions/{id}/incentives (cookie)
```

## Open Questions
1. Payload y semántica de `/api/partner/markets/{id}/incentive(s)` (requiere key `byk_`).
2. Significado de `cutoff` y `ratio`; forma de `market.incentives`.
3. Quién cobra el incentivo en un mercado creado por partner (la web dice "el agent/callsign").
4. Unidades de `incentiveTotals` (inferido: unidades humanas).
