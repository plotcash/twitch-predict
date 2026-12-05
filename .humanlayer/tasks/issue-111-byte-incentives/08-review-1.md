# Review 1 · issue #111 (factory-reviewer, opus)

Tests unitarios del cambio: 66/66.

## Bloqueantes
1. `src/plot/client-controller.ts:333-338`, `src/markets/byte/incentives.ts:232`: con Phantom (y ante un fallo pasajero del submit gestionado) el cliente manda la firma antes de que la tx confirme; `managed.submit` falla, la intención queda `prepared` sin firma, el worker nunca la toma y la tarjeta queda en "Registering your bounty with Byte…". USDC en el escrow sin registrar ni alerta. Arreglo: guardar en el servidor la firma que conoce `incentive.broadcast` (y la del submit) para que el worker la verifique y registre; reconciliar el aporte pendiente en el cliente al iniciar sesión y periódicamente, actualizando el mensaje.

## Menores
2. `partner-client.ts:161`: 2xx sin JSON se toma como ambiguo → tras 10 intentos `rejected` aunque Byte registró. Arreglo: cualquier 2xx = éxito.
3. `partner-client.ts:159`: 408/429 quedan como rechazo definitivo. Arreglo: tratarlos como ambiguos.
4. `client-controller.ts:326-330`: todo 503 → T-unavailable (también `incentives_paused`, debería ser T-paused) y todo 409 → T-closed (también `idempotency_conflict`). Arreglo: distinguir por `code`.
5. `src/cloud/worker.ts:16`: proveedores sin `analytics` → sin `incentive_rejected` en reintentos. Arreglo: pasar analytics.
6. `src/plot/phantom-instruction-client.ts:11`: un rechazo del broadcast de aporte dice "Your last bet was not placed…". Arreglo: mensaje según la ruta.
7. `scripts/byte-devnet-evidence.ts`: registra solo el status de la ruta partner; 04 pide el cuerpo, 05 §6 prohíbe guardar cuerpos de Byte. Decisión del coordinador: manda 05 §6 (solo status); se corrige 04.

## Desvíos aceptados
- Wallet writable en el broadcast por ser fee payer (excepción solo para la wallet, `incentives.ts:145`).
- "Be the first" con mercado cerrado sin Add (CA-8).
- Texto propio para `registration:'failed'`.

## Sin hallazgos
Validación de la transferencia (mint, ATA del escrow fijo, importe, decimales, firmante, Swig, ventana 2 min); idempotencia; key nunca logueada ni cuerpos reenviados; streamers no aportan; apagado sin `PLOT_BYTE_INCENTIVES=1`; migraciones 021/022 compatibles; PLOT y apuestas Byte sin cambios de comportamiento. CA-12 no cumplido y CA-17 parcial por 1–3; resto cumplido.
