# Issue #111 — Conectar la UI de incentivos con los incentivos de Byte

## Problema
La UI de incentivos ya existe (`src/ui/components/optimistic-incentive.tsx`, con `IncentiveBar` e `IncentiveResult`, que reciben `plot-market-card.tsx` y `plot-resolution-card.tsx` y prueba `tests/optimistic-incentive.test.ts`). Pero ninguna pantalla le pasa datos reales: ningún componente le da `incentive` ni `onAddIncentive`. Tampoco hay backend que lea o agregue incentivos.

Byte ya tiene incentivos:

- Cada mercado de `GET /api/bets/open` trae `incentives` (lista) e `incentiveTotals` (un total por opción).
- La config on-chain trae `incentives: {cutoff: 0.5, ratio: 1}`. Su significado no está documentado.
- `POST /api/predictions/{id}/incentives` existe y sin sesión responde `login required`, o sea que pide sesión de usuario de Byte. Las rutas `/api/partner/markets/{id}/incentive(s)` piden key de partner antes de ver si existen, así que no se sabe si un partner puede agregar incentivos.

## Resultado esperado
En un mercado Byte USDC, quien mira el mercado ve el incentivo real de cada opción y puede sumar uno desde la UI. El aporte se registra en Byte. Al resolver, la tarjeta muestra el resultado del incentivo. El aporte se hace a través de la capa de proveedores: la UI no habla con Byte directamente.

## Criterios de aceptación
- [ ] Hay una capacidad de incentivos en la interfaz de proveedor (lectura por mercado y agregado de un aporte). El adapter de Byte la implementa y el de PLOT puede no tenerla. La UI muestra u oculta la acción según esa capacidad.
- [ ] La API de la app expone el incentivo por mercado (opción, monto en unidades USDC, backers, meta si existe) y una acción para agregar un aporte. La acción verifica sesión, wallet, mercado abierto y ventana (`cutoff`) y es idempotente ante doble toque o reintento.
- [ ] `plot-market-card` y `plot-resolution-card` reciben datos reales en la pantalla de mercado. `IncentiveBar` muestra el monto en USDC con unidades explícitas y la acción de agregar con área táctil de al menos 44 px. Sin depender de hover ni solo de color.
- [ ] Se documenta y resuelve cómo se autentica el aporte ante Byte: key de partner o sesión de usuario, quién firma y en qué moneda. Si hace falta una transacción on-chain, se valida igual que una apuesta (mint, cuentas, importe).
- [ ] Al resolver se muestra a quién fue el incentivo y cuánto, sin mezclarlo con el resultado personal de la apuesta. Si el mercado se anula, se muestra la devolución del aporte.
- [ ] Hay tests unitarios del mapeo Byte → `MarketIncentive` y de la acción, y E2E a 360 y 320 px con un transporte Byte de prueba que cubren ver el incentivo, agregarlo, doble toque, mercado cerrado y resultado. Pasan `npm run check` y Playwright.
- [ ] Hay evidencia en devnet de un aporte real registrado en Byte y visible en `incentiveTotals`.

## Módulos
Le pertenecen: `src/ui/components/optimistic-incentive.tsx`, `plot-market-card.tsx`, `plot-resolution-card.tsx`, la pantalla de mercado que los usa, la extensión de `src/markets/provider.ts` para la capacidad de incentivos, el método de incentivos del adapter Byte, las rutas de API de incentivos y sus tests.
No debe tocar: la creación, apuesta y liquidación del adapter Byte, salvo para agregarle la capacidad de incentivos (es de #110).

## Contexto
- Investigación del 5/12/2026 sobre la API pública de Byte (datos de arriba). Siguen abiertas tres preguntas: si un incentivo puede ser en USDC, qué significan `cutoff` y `ratio`, y quién lo recibe (los ganadores de la opción o todo el pozo).
- Decisión del usuario: tiene que funcionar el front de incentivos y su conexión con los incentivos de Byte.
- Reglas de UI móvil en `AGENTS.md`.

Depende de: #110

