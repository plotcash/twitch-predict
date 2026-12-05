---
date: 2026-12-05
git_commit: f4c798f
branch: agent/issue-110-crear-y-liquidar-todos-los-mercados-con-db7p
repository: plotcash/twitch-predict
topic: Proveedores de mercado, apuestas gestionadas, recarga y Byte (API partner y programa devnet)
type: research
tags: [markets, provider, byte, usdc, solana, crossmint, swig]
status: complete
---

# Research · estado actual

## Research Question
Ver `01-research-questions-byte-usdc-adapter.md` (8 preguntas en 4 áreas) más una ronda extra sobre la apuesta en token del programa Byte.

## Research Methodology
Cinco `factory-researcher` (sonnet) en paralelo: A proveedores y despacho; B apuestas, firma y recarga; C cliente Byte histórico (`git show 8e947a0:src/byte*.ts`) y API pública; C2 bundle JS público de app.bytearena.fun, binario del programa (ProgramData) y transacciones devnet por RPC público, solo GET; D tests, E2E y despliegue. Sin credenciales, sin firmar nada.

## Summary
- Hay un solo adapter (`solana-devnet`, PLOT, decimals 0). La fábrica rechaza otro `PLOT_MARKET_PROVIDER`. El registro `MarketProviders` ya admite varios proveedores y despacha por `provider_id` persistido en lecturas, acciones con mercado, worker y reconciliación. Varios puntos todavía usan `current` o `plot` fijo.
- Los mercados se registran en `plot_twitch_markets` (manual `POST /api/plot/manage/create`, LoL automático en el worker, `POST /markets` del streamer para predicciones de Twitch) y la creación en cadena la hace el reconciliador con `lifecycle.create`. La columna `provider_market_id` (migración 014, índice único parcial) existe pero nadie la escribe.
- Las apuestas gestionadas se construyen en el servidor (`ManagedIntents.prepare`, una instrucción del programa), se firman con Crossmint `executeInstructions` (Swig) y se verifican on-chain en `submit`. Phantom por deep link en móvil hoy solo firma mensajes de login; las transacciones de Phantom van por Wallet Standard (wallet inyectada).
- La recarga por intención (`fundMarketIntent`) existe, pero ningún adapter real implementa `fundingTarget`.
- Byte: API partner con `Bearer byk_…`; el cliente histórico solo creaba mercados SOL. El programa devnet tiene `PlaceBetToken`, `CreateMarketToken`, `ClaimToken`, `Resolve`, `Invalidate`, `SweepToken`; no hay `refund`. No hay IDL publicado ni documentación pública de partner. No hay `BYTE_API_KEY` en este entorno.

## Detailed Findings

### 1. Contrato `MarketProvider` (src/markets/provider.ts:6-32)
- `ProviderConfig={id;network;asset:{id;symbol;decimals};execution:'solana'|'server'|'handoff';program?;mint?;handoffOrigins?}`.
- Métodos: `packages()`, `account(wallet,markets)`, `marketView(b,p)`, `marketIdentity(b,p)`, `lifecycle:ReconciledPlotMarketChain`, `invoke(action,actor,input)`, `managedWalletConfig()`, `paymentBalance(wallet)`, `blockhash()`, opcionales `fundingTarget?(actor,market,intentId)` y `topUpUsdc?(wallet,email,units)`, `onramp()`, `close()`.
- `ReconciledPlotMarketChain` (src/cloud/plot/twitch.ts:10,47-48): `lock/resolve(b,p,winner)/cancel`, `read()→{phase,winner?,pool?,sides?}`, opcionales `exists?`, `create?({broadcaster,prediction,outcomes,close,timeout,wallet})→string`, `landed?(sig)`, `payOut?()→pagos pendientes` ("Providers that pay on their own omit it").
- `solana-provider.ts:121`: `id 'solana-devnet'`, asset PLOT decimals 0, `execution 'solana'`. `invoke` (l.55-115) maneja `intent.*` (place_prediction, claim), `order.*`, `payment.*`; el resto lanza "This provider requires Solana signing". No implementa `fundingTarget`.
- Testing: `tests/fixtures/provider.ts` (`fixtureProvider(overrides)`, id `fixture-service`).

### 2. Selección y despacho
- `factory.ts:4-8`: `PLOT_MARKET_PROVIDER??'solana-devnet'`, cualquier otro valor lanza. `registry.ts`: `MarketProviders(current, others)`, `get(id)` (503 si falta), `get plot`, `forMarket(db,b,p)` lee `provider_id,phase,closes_at`.
- Por `provider_id` persistido: `provider-router.ts:47-48` (rutas con mercado), `:23-27` (`/account?providerId=`), `markets/read.ts:7`, `markets/funding.ts`, `worker.ts:35,48`, `twitch.ts:114-115 lifecycleFor`, `app.ts:215`.
- Por `current`/`plot` fijo: `provider-router.ts:2` (`/config`, `/packages`, `/account` sin providerId), `:50` (acciones sin mercado → `providers.plot??provider`), `:36` y `app.ts:210` (`TwitchProjection(...,plot.config.id)`), `app.ts:222` (`registerMarket(...,plot.config.id,...)`), `app.ts:33` (`walletProvider=providers.plot??plot`), `worker.ts:30` (`LolCreation(...,providers.current.config.id)`).

### 3. Creación de mercados e idempotencia
- Manual: `app.ts:220-224` → `registerMarket` (`create-market.ts:18`), `prediction='plot-'+sha256([owner,intentId])`, `pg_advisory_xact_lock`, `ON CONFLICT ... WHERE` en `TwitchProjection.register` (`twitch.ts:14-28`, exige 2 outcomes).
- LoL automático: `lol-creation.ts:256-258`. Predicciones de Twitch: el streamer registra con `POST /markets`; `TwitchProjection.ingest`/Helix (`twitch-adapter.ts`) solo aplican lock/resolve/cancel.
- En cadena: `reconcileTwitchMarket` (`twitch.ts:83-89`) llama `chain.exists`/`chain.create` vía `send(...,'create',...)`; `claim()` (`twitch.ts:56-69`) registra en `plot_chain_commands` con `ON CONFLICT DO NOTHING` y reintenta solo pasados 120 s si la firma no aterrizó. Sin creación pasado close+60 s → `never_created`.
- Pagos: `payOut` con backoff (20 s a 6 h), columnas `payouts_*` (020).
- Tablas: `plot_twitch_markets` (PK namespace,broadcaster,prediction; `provider_id` default `solana-devnet`, `provider_market_id` con índice único parcial — 014), `plot_chain_commands` (004/013), `market_funding_orders` (014), `plot_managed_intents` (007), rent grants (012).

### 4. Apuesta gestionada y Phantom
- `ManagedIntents.prepare` (`managed-intents.ts:77-96`): idempotente por usuario+`idempotency_key`, hash canónico; exige una instrucción del programa configurado y la wallet como firmante; `fundRent` (`:170-213`) y límites `reserve` (`:214+`); expira en 5 min.
- Cliente `ManagedIntentClient.signAndSubmit` (`src/plot/managed-wallet.ts:126+`): valida, firma con `executeInstructions([ix],{idempotencyKey})` de Crossmint, envía la firma.
- `submit`/`verifyManagedIntent` (`managed-intents.ts:57-120`): firma única, transacción sin error dentro de la ventana, una instrucción del programa con la misma data y cuentas; con Swig lee `innerInstructions` (`swig-execution.ts:34-69`, programas Swig `XmSwiXQs…` y `swigypWH…`).
- Recuperación ante respuesta perdida: `crossmint-recovery.ts` busca en el historial de la wallet Crossmint una tx que coincida con la intención.
- Phantom inyectado: `plot-transaction-policy.ts:9-27` deriva PDAs, compara cuentas, discriminador y data; `plot-wallet-validation.ts` compara bytes y firma. Phantom deep link móvil (`src/ui/lib/phantom-mobile.ts:9-32`): solo `connect` y `signMessage`.
- Pagos USDC de paquetes: `usdc-payment.ts:16-34` valida `transferChecked`, mint `USDC_DEVNET`, ATAs, monto y memo.
- Testing: `tests/plot-transaction-policy.test.ts`, `plot-intent-client`, `plot-swig-execution`, `plot-crossmint-recovery`, `plot-managed-*`; E2E `managed-app`, `phantom-mobile-deeplink`, `phantom-handoff`.

### 5. Recarga por intención
- `fundMarketIntent` (`src/markets/funding.ts:7-49`, ruta `POST /markets/:b/:p/actions/:id/onramp`, `provider-router.ts:79-86`): rechaza streamer y mercados no abiertos; exige `fundingTarget`+`topUpUsdc`, mint `USDC_DEVNET`, 6 decimales; reserva idempotente en `market_funding_orders`; `EnoughUsdcError` → 409 `enough_usdc`.
- `createUsdcTopUpOrder` (`onramp.ts:49-75`): faltante con mínimo 1 USDC, orden Crossmint exact-out a la wallet de la sesión.
- UI: `PlotFundingPanel` (`src/ui/plot-funding-panel.tsx:207-212`) elige por `config.execution`. No se encontró consumidor UI de `/actions/:id/onramp`.
- Testing: `tests/plot-onramp.test.ts`, `tests/market-provider-funding.test.ts` (fixtures `solana-devnet` y `byte-fixture` con asset USDC).

### 6. Byte histórico (árbol de `8e947a0`: `src/byte.ts`, `byte-model.ts`, `byte-bet-core.ts`, `byte-signed-transaction.ts`, `byte-refund.ts`, `byte-twitch.ts`)
- Auth `Authorization: Bearer <BYTE_API_KEY>`, timeout 20 s, `redirect:'error'`, sin reenviar cuerpos de error. Errores: 401, 403, 404, 409, 429 (límite de mercados), 502 (no abrió en cadena), 503 (sin fondos devnet).
- Endpoints: `GET /api/bets/open`; `GET /api/partner/markets?status=open|closed`; `GET /api/partner/markets/{id}`; `POST /api/partner/markets {title, options[2..6], windowSecs 60..604800, currency, wallet?}` → `{market}`; `POST …/{id}/resolve {winner}`; `POST …/{id}/invalidate {reason}`; `POST /api/predictions/{id}/chain-sync?wallet=` sin auth.
- Modelo: `id pm_…`, `status open|resolved|invalid`, `bettable`, `resolvable`, `openMs`, `closeMs`, `chain:{market,settled}`, `pools[]`, `total`, `bettors`, `winner`, `invalidReason`.
- Idempotencia: operación `pending` con `requestId` persistida antes del POST; timeout → queda `pending`, sin reintento; `reconcile` compara título, moneda y opciones contra `GET /api/partner/markets`.
- Resolución: decisión persistida antes de llamar; ganador solo tras `closeMs`; `open` tras resolver → 503 reintentable; ganador distinto → 409. Liquidación SOL automática por Byte (`chain.settled`), sin claim; `byte-refund.ts` calcula el principal devuelto de un mercado `invalid`+`settled`.
- Tests históricos: transporte Byte falso (`tests/fixtures/byte-preload.mjs`), firmas Ed25519 reales, valida firma, programa, PDAs y montos.
- `BYTE_MARKETS.md` hoy describe la integración SOL retirada (`/byte` → `/app`) y cita un `partner-markets.md` inexistente.

### 7. Byte hoy (público, 2026-12-05)
- `GET /api/bets/open` → `sol: {programId 24Vpfc…, cluster devnet, rpcUrl, authority/escrow BUKuDv…, maxBet, maxPool, usdcMaxBet 25000000, usdcMaxPool 500000000, byte{mint GXvk…, decimals 6, Token-2022, sponsor 8NR76x…}, usdc{mint 4zMMC9…, decimals 6, tokenProgram Tokenkeg…, sponsor 8NR76x…}, incentives}`. Mercados con campos nuevos (`odds`, `weightNow`, `incentives`, `mine`…), sin `resolvable`.
- `GET /api/partner/markets` sin key → 401 `needs a partner key: Authorization: Bearer byk_…`.
- Programa (logs del binario): `PlaceBet`, `PlaceBetToken`, `CreateMarket`, `CreateMarketToken`, `Claim`, `ClaimToken`, `Resolve`, `Invalidate`, `Sweep`, `SweepToken`, `SetConfig`. Sin `refund`/`settle`/`cancel`. Sin IDL de Anchor.
- `PlaceBetToken` (bundle `/_next/static/chunks/2391-*.js`, coincide con tx devnet `4WJDoh…`): discriminador `9f8dd94084a55f84` (`sha256("global:place_bet_token")[:8]`); data 33 B = disc + `option u8` + `amount u64 LE` + `nonce u64 LE` + `minWeight u64 LE`; cuentas: market(W), mint(R), ATA del market(W), ATA del apostador(W), PDA bet `["bet",market,bettor,nonce_le]`(W), bettor(S/W si paga), payer(S/W), tokenProgram, SystemProgram. Mínimo cliente 100000 unidades. CPI `transferChecked` apostador→ATA del market; crea PDA bet (146 B).
- Camino patrocinado del frontend Byte: `POST /api/predictions/{id}/sponsor-bet {option, amount, wallet}` → `{tx}` base64 con `feePayer==sponsor` y una instrucción; el usuario firma y envía; luego `chain-sync`. Si falla, la arma el cliente con el usuario como payer. No se vio ninguna tx patrocinada en devnet.
- `CreateMarketToken` e `Invalidate` firmados por la authority de Byte. No se observaron `Resolve`, `Claim` ni `ClaimToken` en 300 tx. Quién ejecuta `ClaimToken` y cómo se devuelve tras `Invalidate`: no encontrado.
- Errores del programa: 6003 no abierto, 6004 ventana cerrada, 6005 opción inválida, 6006 bajo mínimo, 6007 odds movidas, 6015 tope de apuesta, 6016 pool lleno.

### 8. Tests y despliegue
- `scripts/with-postgres.sh`: Postgres desechable, flock, puerto E2E fijo 1358.
- E2E: `scripts/e2e-server.ts` construye el `env` y pasa `fixtureProvider` a `cloudApp(database,env,provider)`; `PLOT_MARKET_PROVIDER` no interviene. `tests/mobile-responsive.e2e.ts` usa 360×800 y recorre 320..1440.
- Variables: `.env.example:41 PLOT_MARKET_PROVIDER=solana-devnet`; `src/cloud/probe.ts:4`; `docs/plot-provider-design.md:24,68`; `BYTE_API_KEY` en `BYTE_MARKETS.md` y `docs/deployment/vercel-plan.md:95`; `PLOT_BYTE_API_KEY` no aparece. `deploy/plot-deploy.sh:43,46` carga `env_file` desde `$secure/plot-onchain.env` etc., fuera del repo.

## Code References
`src/markets/{provider,factory,registry,solana-provider,read,funding,client}.ts`, `src/cloud/{provider-router,app,worker,create-market,lol-creation}.ts`, `src/cloud/plot/{twitch,twitch-adapter,managed-intents,swig-execution,crossmint-recovery,onramp,usdc-payment}.ts`, `src/plot/{managed-wallet,plot-transaction-policy}.ts`, `src/ui/plot-funding-panel.tsx`, `src/ui/lib/phantom-mobile.ts`, `migrations/014-market-provider.sql`, `scripts/e2e-server.ts`, `tests/fixtures/provider.ts`, `tests/market-provider-funding.test.ts`.

## Architecture Documentation
```text
register (manual/LoL/POST /markets) ─► plot_twitch_markets(provider_id=current|plot)
worker ─► reconcileTwitchMarket ─► providers.get(provider_id).lifecycle.create|lock|resolve|cancel|payOut
UI ─► provider-router ─► forMarket(provider_id).invoke(intent.*) ─► ManagedIntents (build → Crossmint/Swig → verify)
```

## Open Questions
- Contrato partner USDC: ¿`currency:'usdc'` en `POST /api/partner/markets`? ¿Idempotency key o marcador propio? ¿`sponsor-bet` para partners? (sin documentación ni key).
- Liquidación USDC: ¿Byte ejecuta `ClaimToken` por cada ganador o lo inicia el apostador? ¿Devolución tras `Invalidate` por `ClaimToken`?
- Layout de la cuenta `bet` (146 B) para leer posiciones on-chain: no encontrado.
- ¿Acepta `PlaceBetToken` un bettor Swig (PDA firmante por CPI) y un payer distinto?
- Evidencia devnet requiere `BYTE_API_KEY` habilitada: no disponible en este entorno.

### 9. Cobro y devolución en Byte (ronda extra, RPC devnet, 2136 firmas, ~330 decodificadas)
- `Claim` (SOL) y `ClaimToken` no tienen cuenta firmante propia: cualquiera los ejecuta (crank). Data = solo discriminador (`3ec6d6c1d59f6cd2` / `74ce1bbfa6130049`).
- `ClaimToken` (tx `5bEcbDrh4q7pcNiCogju3vrwr3X3KWWnijrT4wSkhZK757ySqGR5XvHgPJdZaTJi2UPCacvUkfJgxqk8itNrq8r3`): cuentas market(W), mint(R), vault=ATA del market(W), bet(W, se cierra), bettor(W), bettor_token=ATA del apostador(W), rent_payer(W), token_program(R). Precedido por `CreateIdempotent` del ATA pagado por el fee payer. El bettor no firma.
- Fondos: transferencia interna vault → ATA del apostador; `bet` se cierra y su rent va al `rent_payer` (error del binario `rent payer does not match the bet`). Un claim de apuesta perdedora solo devuelve el rent.
- Automático: tras `Resolve`/`Invalidate`, claims en ráfaga 1–2 s después, firmados por la authority `BUKuDv…` (SOL) o por el sponsor `8NR76x…` (tokens, mercado `ATVmyW…`: resolve `3JGd4v…` → claim_token `5bEcbD…` → sweep_token `5t1TGW…`, 2026-12-05). Luego `Sweep`/`SweepToken` (authority), que exige `some bets are still unclaimed` = falso.
- Mercado inválido (SOL `5FhXSP…`): invalidate → claim devuelve stake + rent → sweep. En token, inferido por el error `market is not resolved or void yet`; sin tx token invalidada observada.
- Errores del binario: `bet belongs to another wallet`, `bet belongs to another market`, `market is not resolved or void yet`.
