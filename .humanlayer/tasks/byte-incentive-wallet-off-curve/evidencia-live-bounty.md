# Live suite después de #146 (2026-12-07 02:2x UTC)

Con #146 desplegada (`4674cd0`), el mercado del live suite se crea y queda enlazado a Byte. El paso siguiente falla:

    viewer adds a USDC bounty to Sí
    Error: PLOT_LIVE_BYTE_BOUNTY 0.1 USDC is outside the bounty limits (Min 0.1 USDC · Max 0 USDC)

Hay dos causas:
1. El streamer (`9d23…`, Crossmint) está fuera de la curva, así que desde #146 su mercado se crea sin `incentiveWallet` y Byte no le toma bounties. Aun así, `/api/plot/v1/markets` devolvía `canAdd: true`, porque solo miraba si había opción respaldada.
2. Byte limita los bounties de un lado a volumen ÷ opciones. El suite agregaba el bounty antes de apostar, con el tope en 0.

Arreglo:
- `IncentiveCapability.accepts()`: Byte devuelve false para un mercado de operador o para una wallet fuera de la curva, con la misma regla que la creación. `read.ts` lo usa para `canAdd`.
- El live suite apuesta primero y después agrega el bounty. Si `canAdd` es false, saltea el bounty y lo anota.

Verificación: typecheck, lint, 637/637 tests unitarios y E2E `byte-incentives` + `byte-usdc-bet` (40/40).
