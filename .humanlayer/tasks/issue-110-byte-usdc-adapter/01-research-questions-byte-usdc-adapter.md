---
type: research-questions
task: issue-110-byte-usdc-adapter
---

# Preguntas de investigación

## A · Proveedores de mercado y despacho
1. ¿Cómo está definido el contrato `MarketProvider` (`src/markets/provider.ts`), qué métodos y config expone, y cómo lo implementa `src/markets/solana-provider.ts` (creación, lectura, resolución, anulación, posiciones, cuenta, capacidades, activo/precisión)?
2. ¿Cómo se elige y registra un proveedor hoy (`src/markets/factory.ts`, `registry.ts`), y en qué puntos (API `src/cloud/plot/router.ts`, `src/cloud/provider-router.ts`, worker `src/cloud/worker.ts`, reconciliación `src/cloud/plot/reconcile.ts`, lecturas `src/markets/read.ts`, cliente UI `src/markets/client.ts`) se despacha por el `provider_id` persistido vs. por el proveedor "current"?
3. ¿Cómo se crea un mercado automático desde una predicción de Twitch y uno manual (`src/cloud/plot/twitch.ts`, `twitch-adapter.ts`, `src/cloud/create-market.ts`, `src/cloud/twitch-bot.ts`, LoL `src/cloud/lol-creation.ts`)? ¿Qué tablas/columnas (migraciones `014-market-provider.sql`, `013`, `020`, etc.) guardan provider_id, ID externo, fase, resolución y pagos, y cómo se garantiza hoy la idempotencia ante reintentos?

## B · Apuestas, firma, wallet gestionada y recarga
4. ¿Cómo se prepara, valida y firma hoy una apuesta: intención persistida (`src/cloud/plot/managed-intents.ts`), validación de transacción (`program-verification.ts`, `swig-execution.ts`, `src/plot-wallet-validation.ts`, `usdc-payment.ts`, `sol-payment.ts`, `payment.ts`), firma con wallet gestionada Crossmint/Swig y con Phantom por deep link en móvil? ¿Qué se valida (programa, cuentas, mint, montos, comisiones) y dónde?
5. ¿Cómo funciona la recarga Crossmint FIAT → USDC por intención (`src/cloud/plot/onramp.ts`, `crossmint-recovery.ts`, `src/markets/funding.ts`, `src/ui/plot-funding-panel.tsx`) y cómo decide la UI el recorrido según capacidades del proveedor?

## C · Byte: cliente histórico y API pública
6. ¿Qué hacía el cliente Byte histórico (commit `8e947a0`: `src/byte.ts`, `src/byte-model.ts`, sus tests) — endpoints, payloads, autenticación, resolución/anulación, chain-sync, construcción y firma de la apuesta, PDAs, modelo de liquidación? ¿Qué dice `BYTE_MARKETS.md` hoy?
7. ¿Qué publica hoy `GET https://app.bytearena.fun/api/bets/open` (sección `sol`, campos de `usdc`, programa, sponsor, límites) y qué documentación pública existe de la API de partner de Byte o de su programa on-chain (IDL, instrucciones de apuesta/claim/refund)? Solo lectura (GET), sin credenciales.

## D · Tests, E2E y despliegue
8. ¿Cómo se testean hoy proveedores, transportes de prueba y apuestas (tests `tests/plot-*.test.ts`, `tests/market-provider-funding.test.ts`, fixtures, `scripts/with-postgres.sh`), cómo están armados los E2E móviles a 360/320 px (`tests/*.e2e.ts`, `playwright.config.ts`, modo mock del servidor) y qué documenta `docs/deployment/` y `deploy/` sobre variables de entorno de producción (`PLOT_MARKET_PROVIDER`, `BYTE_API_KEY`, `PLOT_BYTE_API_KEY`)?

## Key Context Pointers
- `src/markets/`, `src/cloud/plot/`, `src/cloud/worker.ts`, `src/cloud/create-market.ts`, `src/cloud/provider-router.ts`
- `migrations/014-market-provider.sql`, `migrations/020-plot-payouts.sql`
- `BYTE_MARKETS.md`, `docs/plot-provider-design.md`, `docs/crossmint-integration.md`, `docs/deployment/`, `deploy/`
- `.humanlayer/tasks/byte-usdc-devnet/` (research previo)
- `git show 8e947a0 -- src/byte.ts src/byte-model.ts`
- https://app.bytearena.fun/api/bets/open
- Programa Byte devnet `24Vpfc8vEZtTnC9yLmbBHx13PyV8aEHVYBF5YE4BgRYK`, mint USDC devnet `4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU`
