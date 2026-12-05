---
task: issue-111-byte-incentives
type: research-questions
---

# Research questions · issue-111

## A · Interfaz de proveedores y adapter Byte
1. ¿Cómo está definida hoy la interfaz de proveedor de mercados (`src/markets/provider.ts`) y cómo se declaran capacidades opcionales (si existe algún patrón de capacidad opcional)? ¿Cómo se elige el proveedor (`factory.ts`, `registry.ts`, `PLOT_MARKET_PROVIDER`) y cómo lo implementan `byte-provider.ts` y `solana-provider.ts`?
2. ¿Qué hace hoy el adapter Byte (`src/markets/byte-provider.ts`, `src/markets/byte/*`): qué endpoints de Byte llama, cómo se autentica (key de partner, sesión), qué transporte usa y cómo se reemplaza en tests (transporte de prueba), cómo mapea mercados, opciones, montos USDC (unidades base vs. decimales) y estados (abierto, cerrado, resuelto, anulado)? ¿Lee hoy `incentives` / `incentiveTotals` o la config `incentives` en algún lado?

## B · API de la app, sesión, wallet e idempotencia
3. ¿Cómo están armadas las rutas HTTP de la app (`src/server.ts` y afines) para mercados y apuestas: cómo verifican sesión, wallet, mercado abierto; qué forma tienen las respuestas y errores; cómo se implementa hoy la idempotencia ante doble toque o reintento de una apuesta (claves, tablas, migraciones)? ¿Cómo se valida una transacción on-chain de apuesta (mint, cuentas, importe) en el flujo Byte y en el flujo PLOT?

## C · UI de incentivos y pantalla de mercado
4. ¿Qué renderizan hoy `src/ui/components/optimistic-incentive.tsx` (`IncentiveBar`, `IncentiveResult`, tipo `MarketIncentive`), `plot-market-card.tsx` y `plot-resolution-card.tsx`; qué props reciben y qué prueba `tests/optimistic-incentive.test.ts`? ¿Qué pantalla de mercado usa esas tarjetas, de dónde saca los datos (fetch, estado, polling) y cómo se muestran el resultado personal y la anulación? ¿Dónde aparecen esas tarjetas en showcases?
5. ¿Qué dicen `DESIGN.md`, `AGENTS.md` y `.agents/skills/responsive-design/SKILL.md` sobre tokens (colores hex, tipografía, espaciado), áreas táctiles, montos con unidades y estados sin depender de color? ¿Qué patrones de sheet/acción principal existen para montos (`bet-sheet.tsx`, `amount-field.tsx`)?

## D · Tests
6. ¿Cómo se escriben los E2E (`tests/*.e2e.ts`, Playwright, `scripts/with-postgres.sh`): cómo se levanta la app con un transporte Byte de prueba, cómo se fijan anchos 360/320, cómo se siembran mercados? ¿Cómo son los tests unitarios del adapter Byte?

## E · API pública de Byte (solo lectura, sin credenciales)
7. ¿Qué publica hoy `GET https://app.bytearena.fun/api/bets/open` en `incentives` e `incentiveTotals` (forma exacta, unidades, moneda, ejemplos reales) y en la config `incentives: {cutoff, ratio}`? ¿Qué respuesta da `POST /api/predictions/{id}/incentives` sin sesión y las rutas `/api/partner/markets/{id}/incentive(s)` sin key (GET/OPTIONS, sin crear nada)? ¿Hay documentación pública, IDL del programa (`24Vpfc8vEZtTnC9yLmbBHx13PyV8aEHVYBF5YE4BgRYK` en devnet) o bundle JS de la web de Byte que muestre cómo se arma un incentivo (payload, firma, moneda, transacción on-chain, significado de `cutoff`/`ratio`, a quién se paga)?

## Key Context Pointers
- `src/markets/provider.ts`, `src/markets/byte-provider.ts`, `src/markets/byte/` (`partner-client.ts`, `bet-builder.ts`, `lifecycle.ts`, `payout.ts`, `program.ts`, `ambiguous.ts`), `src/markets/factory.ts`, `src/markets/registry.ts`
- `src/server.ts`
- `src/ui/components/optimistic-incentive.tsx`, `plot-market-card.tsx`, `plot-resolution-card.tsx`, `tests/optimistic-incentive.test.ts`
- `.humanlayer/tasks/issue-110-byte-usdc-adapter/02-research-byte-usdc-adapter.md` y `05-spec-tecnica.md` (research y diseño previos del adapter Byte)
- `.humanlayer/tasks/byte-usdc-devnet/`
- `DESIGN.md`, `AGENTS.md`, `.agents/skills/responsive-design/SKILL.md`
- https://app.bytearena.fun/api/bets/open · https://app.bytearena.fun
- Programa Byte devnet `24Vpfc8vEZtTnC9yLmbBHx13PyV8aEHVYBF5YE4BgRYK`, mint USDC devnet `4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU`
