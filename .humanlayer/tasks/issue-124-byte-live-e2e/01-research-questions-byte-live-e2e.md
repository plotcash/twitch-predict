---
type: research-questions
task: issue-124-byte-live-e2e
---

# Research questions

## A. Live suite actual

1. ¿Cómo funciona hoy el live suite (`tests/live/`, `playwright.live.config.ts`)? Cómo obtiene los navegadores logueados (perfiles, CDP, `live-browsers`, `scripts/plot-live-login.ts`), qué roles usa (streamer, viewer), qué pasos recorre (creación, apuesta, resolución, anulación, cobro), cómo espera estados del servidor (polling de API vs UI), qué selectores/testids usa y cómo reporta/saltea pasos. Incluir `tests/live/bet-step.ts`, `tests/live/profiles.ts`, `tests/live/README.md` y `tests/plot-live-bet-step.test.ts`.
2. ¿Qué endpoints HTTP de la API exponen el estado de un mercado (incluido `providerId`, id externo `pm_…`, incentivos por opción, resultado personal: apuesta, cobro, neto) y qué devuelven para un mercado Byte vs PLOT?

## B. UI de mercados Byte

3. ¿Cómo se renderiza un mercado Byte en la card del viewer y del streamer: apuesta en USDC, recarga cuando falta USDC (onramp/funding para wallet gestionada Crossmint/Swig), Add bounty y total de incentivos por opción, resolución (ganador/perdedor, apuesta, cobro total, neto) y anulación (devolución de apuesta y bounty)? Qué testids, textos y data-attributes existen, y qué gating (`PLOT_BYTE_INCENTIVES`, provider) controla cada parte.
4. ¿Cómo prueban eso los E2E de harness (`tests/byte-usdc-bet.e2e.ts`, `tests/byte-incentives.e2e.ts`) y qué fixtures/mocks usan (API mockeada, transport falso de Byte)?

## C. Backend Byte

5. ¿Cómo crea, resuelve y anula mercados el provider `byte-usdc-devnet` (`src/markets/byte/**`, factory de providers, `PLOT_MARKET_PROVIDER`)? Cuándo un mercado queda con `pm_…`, cómo se paga al resolver y qué pasa con apuestas y bounties al anular (refund automático vs claim). ¿Cuánto tarda cada transición y de qué depende (worker, polling de Byte)?
6. ¿Qué hacen `scripts/byte-devnet-evidence.ts` (con y sin `--incentive`) y `scripts/byte-ambiguous.ts`, y qué pide el checklist de `docs/deployment/byte-usdc.md`? ¿Qué dicen los `07-progreso.md` de los issues 110 y 111 sobre lo pendiente?

## D. Fondos y config

7. ¿Qué fondos de devnet gasta cada paso (USDC del viewer, SOL/rent del sponsor, montos mínimos de apuesta y de bounty en Byte) y de dónde salen (faucet, recarga, treasury)?
8. ¿Qué expone el frontend sobre el provider activo (config pública, flags) que un test pueda leer para decidir si saltear el flujo?

## Key Context Pointers

- `tests/live/plot-live.live.ts`, `tests/live/bet-step.ts`, `tests/live/profiles.ts`, `tests/live/README.md`, `playwright.live.config.ts`
- `scripts/plot-live-login.ts`, `scripts/byte-devnet-evidence.ts`, `scripts/byte-ambiguous.ts`
- `src/markets/byte/**`, `BYTE_MARKETS.md`, `docs/deployment/byte-usdc.md`
- `tests/byte-usdc-bet.e2e.ts`, `tests/byte-incentives.e2e.ts`, `tests/fixtures/`
- `.humanlayer/tasks/issue-110-byte-usdc-adapter/`, `.humanlayer/tasks/issue-111-byte-incentives/`
- `AGENTS.md`, `DESIGN.md`
