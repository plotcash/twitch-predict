# Progreso issue #124

Camino: completo (complexity:high).

| Etapa | Estado |
|---|---|
| 0. Preparar | hecho: ticket.md, `npm ci` |
| 1. Research | hecho: 02-research-byte-live-e2e.md |
| 2. Diseño y specs | hecho: Q1=A (keypair de contraparte), Q2=A (1 USDC); 04-06 |
| 3. Implementación | hecho: T1-T7 (+ nowrap del monto a 320 px) |
| 4. Review | hecho: review 1 sin bloqueantes; 4 menores arreglados (solo tests/live) |
| 5. Tests | hecho: typecheck/lint/build OK · unit 505/507 (2 skips previos) · E2E 147 (1 skip previo) · live `--list` OK |
| 7. PR | abierta, **no encolada**: pasos manuales de ram4-dev (04 § Pasos manuales) |

## 2026-12-06: contraparte con cuenta de Plot

`ram4-dev` pidió que la contraparte use una wallet de Plot y no una wallet externa fondeada a mano. Q1 pasa a B (03, nota en Q1): segunda cuenta de viewer (`PLOT_COUNTER_CDP` o perfil `counter`), apuesta No desde `/app`, recarga por tarjeta si falta USDC, y ve su pérdida en My bets. Se borró `counter-bet.ts`. La evidencia Swig sale del live suite; el script queda para reintento de creación, topes y Phantom (`docs/deployment/byte-usdc.md`). typecheck, lint, unit de `plot-live-*` (22) y `--list` OK.

Próximo paso: pasos de producción autorizados por `ram4-dev` (habilitar `PLOT_MARKET_PROVIDER=byte-usdc-devnet` y después `PLOT_BYTE_INCENTIVES=1` en API y worker, correr `npm run test:live -- byte-live` con tres cuentas, encolar #125). Necesitan la Mac (producción y navegadores logueados).
