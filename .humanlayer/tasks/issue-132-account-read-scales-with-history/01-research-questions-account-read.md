---
type: research-questions
task: issue-132-account-read-scales-with-history
---

# Research questions

## A. Endpoint de cuenta (servidor, provider PLOT)
1. ¿Cómo se atiende `GET /api/plot/v1/account` de punta a punta? Qué hace el router, qué mercados le pasa a cada provider y de dónde los saca (queries SQL exactas, filtros, límites).
2. En el provider PLOT (`src/cloud/plot/solana.ts`), ¿cómo se arma la respuesta de cuenta? Qué queries hace por mercado, qué cuentas on-chain lee (cuáles, cuántas por mercado, commitment, tamaño y orden de los lotes), y cómo calcula saldo, posiciones, estado (abierta, ganada, perdida, cobrada), cobro total y ganancia/pérdida neta. ¿Qué datos de cada mercado ya están en la base (estado, resultado, bindings, posiciones cobradas) y cuáles solo existen on-chain?
3. ¿Qué cuentas on-chain existen por mercado y por usuario (PDAs, layout de la cuenta de posición) y qué pasa con la cuenta de posición después de cobrar o perder? ¿Hay alguna tabla local que registre en qué mercados participó una wallet (apuestas, intents, cobros)?

## B. Provider Byte e intents gestionados
4. En `src/markets/byte-provider.ts`, ¿cómo se arma la respuesta de cuenta? Cómo busca intents (`plot_managed_intents`), qué reconciliación contra RPC hace dentro del request y con qué límites/timeouts, y cómo vuelve a traer mercados.
5. ¿Qué esquema e índices tiene hoy `plot_managed_intents` (todas las migraciones que la tocan) y qué queries la leen o escriben en todo el repo (con sus `WHERE`)? ¿Cómo se aplican las migraciones (runner, numeración, si corren en transacción, si se puede usar `CREATE INDEX CONCURRENTLY`)?
6. ¿Qué procesos de fondo existen hoy (worker, jobs periódicos) y alguno ya reconcilia intents `submitted` o actualiza mercados/posiciones? ¿Cómo se registra un job nuevo en el worker?

## C. Preparar apuesta
7. ¿Cómo funciona `authorizeMarket` en `src/cloud/plot/runtime.ts` y `recoverIntentOwner` en `src/markets/solana-provider.ts`? Qué recibe, cómo identifica al mercado (qué hash, sobre qué campos) y quién los llama.

## D. Cliente
8. En `src/plot/client-controller.ts` y `src/ui/mobile-app.tsx`, ¿cómo se ordenan y programan las lecturas de mercados y de cuenta por provider (intervalos, dependencias, qué datos de mercados usa la lectura de cuenta)?

## E. Tests y medición
9. ¿Qué cubren `tests/plot-solana.test.ts` y `tests/byte-provider-account.test.ts` y cómo stubean RPC y base? ¿Cómo se levanta localmente el servidor con Postgres y datos (seeds, fixtures) para pedir `/account` con una sesión, y hay algún patrón para contar queries o llamadas RPC en tests?

## Key Context Pointers
- `src/cloud/provider-router.ts:28-31`
- `src/cloud/plot/solana.ts:130-135`, `:214`
- `src/markets/byte-provider.ts:64-71`, `:238-240`
- `src/cloud/plot/runtime.ts:30-35`
- `src/markets/solana-provider.ts:24-28`
- `migrations/007-plot-managed-intents.sql`
- `src/plot/client-controller.ts:214-216`, `src/ui/mobile-app.tsx:118`
- `tests/plot-solana.test.ts`, `tests/byte-provider-account.test.ts`
- `scripts/with-postgres.sh`
- Issue relacionado ya mergeado: #129 (feed de mercados sin RPC en el request).
