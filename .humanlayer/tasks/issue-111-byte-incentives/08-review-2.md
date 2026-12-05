# Review 2 · issue #111 (factory-reviewer, opus)

Sin bloqueantes. Hallazgos 1–7 de la ronda 1 resueltos (el 1 salvo el menor 1 de abajo). Tests afectados 107/107.

## Menores (se arreglan: tocan dinero)
1. `src/plot/client-controller.ts:342` (+ `managed-wallet.ts:163`, `plot-market-panel.tsx:210`): broadcast de Phantom con respuesta ambigua (5xx/409/corte) → la tarjeta muestra `PLOT request pending or rejected (409).` y no sigue el aporte. Arreglo: en el catch aceptar `after.signature ?? after.providerRef` y pasar a pending/seguimiento.
2. `src/markets/byte/incentives.ts:125,166`: `remember` pisa `candidate_signature`; S1 aterrizada + S2 que no aterriza → `failed` con USDC en el escrow. Arreglo: `remember … AND (candidate_signature IS NULL OR candidate_signature=$2)` y `broadcast` responde 409 si ya hay otra candidata.
3. `src/markets/byte/incentives.ts:225-232,287`: candidata vista en la red pero no verificable (aterrizó con error fuera de la ventana) queda `prepared` para siempre, ocupa el lote de 20 del worker y el cliente sondea sin fin. Arreglo: estado final con alerta al operador.

## Verificado
Nunca se acepta una firma que no coincide; sin doble registro en Byte; intención vencida con tx aterrizada no se marca failed (salvo caso 2); 023 compatible; polling se detiene y es independiente del de apuestas.

## Ronda 3 (factory-reviewer, opus)
Menores 1–3 resueltos; `finish` no afecta apuestas. Un menor nuevo: `unverifiable` rechazaba un aporte sin error on-chain si el RPC aún no devolvía la tx. Arreglado (solo se rechaza si `seen.err` no es nulo) con test. Sin bloqueantes.
