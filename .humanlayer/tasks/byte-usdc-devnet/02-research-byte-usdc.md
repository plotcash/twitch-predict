# Investigación · 3 de diciembre de 2026

| Área | Comportamiento observado | Evidencia |
|---|---|---|
| Checkout en main | El backend calcula el faltante para un paquete, con mínimo de un USDC. Envía a Crossmint una orden exact-out para la wallet de la sesión. La UI sigue el saldo y retoma la compra de PLOT. | main c2324d2, `src/cloud/plot/onramp.ts`, `docs/crossmint-integration.md` |
| Recuperación móvil | La recarga se conserva por wallet. La UI elige el panel de paquetes cuando la ejecución es Solana. | Rama del refactor, `src/ui/plot-funding-panel.tsx:208`. Pruebas en `tests/plot-onramp.test.ts` y `tests/plot-purchase-managed.e2e.ts`. |
| Mercados | La fábrica instancia un adapter. El listado lo usa para todas las filas. El worker pasa un solo lifecycle al reconciliador. La cuenta devuelve PlotAccount. | `src/markets/factory.ts`, `provider.ts` y `read.ts` del mismo directorio, `src/cloud/worker.ts:39`. |
| Byte histórico | El cliente partner creaba y resolvía mercados. El modelo de creación permitía SOL. Phantom firmaba la apuesta. La liquidación se observaba por separado del resultado y el pago era automático. | Commit 8e947a0, `src/byte-model.ts`, `src/byte.ts` y `BYTE_MARKETS.md`. |
| Byte USDC | El endpoint público consultado anuncia devnet y el mint de BYTE. Quedan sin verificar el mint de USDC, las instrucciones, las comisiones y el mecanismo de liquidación para esa moneda. | https://app.bytearena.fun/api/bets/open |

Las nueve pruebas locales de recarga y wallet ejecutadas durante la investigación usaron dobles. La compatibilidad Crossmint/Swig con Byte requiere evidencia adicional en devnet.
