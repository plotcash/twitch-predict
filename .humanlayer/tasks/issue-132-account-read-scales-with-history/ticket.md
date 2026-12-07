# #132 La lectura de cuenta crece con todo el historial de mercados

## Problema
`GET /api/plot/v1/account` (saldo y posiciones del viewer) se pide cada 5–10 s por viewer y por provider (`src/ui/mobile-app.tsx:118`, `src/plot/client-controller.ts:214-216`), y su costo crece con **todos los mercados que existieron**, no con los que el viewer usó:

- El router trae todos los mercados del provider sin filtro ni límite (`src/cloud/provider-router.ts:28-31`).
- PLOT: por cada uno hace una query (`binding`) y después lee `1 + 2N` cuentas con commitment `finalized`, en lotes de 100 **en serie** (`src/cloud/plot/solana.ts:130-135`, `:214`). Con los ~83 mercados PLOT de hoy son 83 queries y 167 cuentas por lectura, por viewer, cada 10 s.
- Byte: busca los intents por `wallet` en `plot_managed_intents`, que no tiene índice por wallet (`migrations/007-plot-managed-intents.sql`), reconcilia contra el RPC dentro del request los que siguen `submitted` (`src/markets/byte-provider.ts:64-71`) y vuelve a traer todos los mercados Byte (`:238-240`).
- Al preparar una apuesta, `authorizeMarket` trae **todos** los mercados y calcula el hash de cada uno para encontrar uno solo (`src/cloud/plot/runtime.ts:30-35`), y `recoverIntentOwner` busca por `wallet` + `idempotency_key` sin índice (`src/markets/solana-provider.ts:24-28`).

En el cliente, la lectura de cuenta de cada provider espera a que termine la de mercados (`client-controller.ts:214`), así que hereda su latencia.

No se pudo medir en producción sin una sesión; el costo sale del código y crece linealmente con el historial.

## Resultado esperado
Leer la cuenta de un viewer cuesta en proporción a sus posiciones y a los mercados activos, no al historial completo, y preparar una apuesta no recorre la tabla de mercados.

## Criterios de aceptación
- [ ] `GET /api/plot/v1/account` no lee de la red mercados terminales en los que el viewer no tiene nada que cobrar ni mostrar; las posiciones ya cobradas o perdidas siguen apareciendo con su resultado.
- [ ] La cantidad de queries y de cuentas leídas por request queda acotada y no crece con mercados en los que el viewer no participó. Un test lo fija con 200 mercados y 2 posiciones.
- [ ] Preparar una apuesta encuentra su mercado sin traer toda la tabla.
- [ ] Las búsquedas de intents por wallet usan un índice. La migración funciona con el código anterior.
- [ ] La reconciliación de intents `submitted` no agrega llamadas al RPC en el camino de lectura de cada poll, o queda acotada en tiempo; un intent que el cliente nunca volvió a reconciliar igual termina `confirmed`.
- [ ] En el cliente, la lectura de cuenta no espera a la de mercados cuando no la necesita.
- [ ] Saldo, posiciones, cobro total y ganancia o pérdida neta dan exactamente lo mismo que antes: tests unitarios con los casos de hoy (`tests/plot-solana.test.ts`, `tests/byte-provider-account.test.ts`) siguen pasando sin cambiar sus expectativas.
- [ ] La PR informa la latencia de `GET /api/plot/v1/account` antes y después (local con 200 mercados y, si el dueño la mide, en plot.cash).

## Módulos y estado
De este issue: el handler `/account` de `src/cloud/provider-router.ts`, `account` de los dos providers (`src/cloud/plot/solana.ts`, `src/markets/byte-provider.ts`), `authorizeMarket` en `src/cloud/plot/runtime.ts`, `recoverIntentOwner`, los índices de `plot_managed_intents` y el orden de lecturas en `src/plot/client-controller.ts`.

No toca: `marketView` ni el feed (issue del feed, del que depende porque edita los mismos archivos), ni el middleware de sesión.

## Contexto
Auditoría de rendimiento del 2026-12-06. Riesgo alto: saldo y posiciones son dinero; hay una migración.

## Qué está medido y qué es hipótesis
- **Medido:** nada en producción; no había sesión para pedir este endpoint.
- **Visto en el código:** todo lo que describe el problema (lecturas sin límite, queries por mercado, falta de índice por wallet, `authorizeMarket` recorriendo la tabla).
- **Hipótesis a confirmar:** cuánto tarda hoy y cuánto pesa cada parte. **El primer paso es medir el endpoint con el volumen de producción (~100 mercados) y dejar el desglose en la PR.**

Depende de: #129

