# Spec pendiente · Byte USDC en Solana devnet

## Estado y condiciones de arranque

- El último cambio sigue local en `feat/byte-usdc-devnet`. Verificado contra `origin/main` en `731e0a9`: el branch remoto todavía no incluye `014-market-provider.sql`, el registro de proveedores ni la recarga desde una intención. Integrar esa base antes de conectar el adapter real.
- Obtener de Byte acceso de partner a un mercado USDC de prueba y la especificación de devnet. Confirmar programa, mint, cuentas de token, firma, comisiones y cómo se acreditan premios y devoluciones.
- Verificar que la moneda de apuesta y liquidación sea el USDC de Circle en Solana devnet, mint `4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU`, con seis decimales. Confirmar que Crossmint staging entrega ese mismo mint a la wallet que Byte acepta como apostadora y receptora del pago.

## Trabajo pendiente

1. **Adapter Byte.** Registrar el adapter en la fábrica junto a PLOT. Implementar creación, lectura, resolución y anulación con los IDs de Byte y guardar el ID externo asociado al mercado. Mantener PLOT como predeterminado hasta la validación. El proveedor persistido de cada mercado se usa para leer posiciones, apostar, cobrar y conciliar, incluso después de cambiar el predeterminado.
2. **Apuesta y firma.** Preparar una intención con wallet, mercado, opción, mint, importe y comisiones. Verificar los datos y la vigencia antes de aprobar. Confirmar si Byte acepta firmas desde la smart wallet de Crossmint mediante Swig, quién paga las comisiones en SOL y cómo se verifica el envío. Tras una respuesta ambigua, consultar el resultado del intento original antes de reenviar.
3. **Recarga y móvil.** Con saldo suficiente, ofrecer confirmación directa. Con saldo insuficiente, usar la intención para calcular el faltante y abrir el checkout de Crossmint. Recuperar el mismo checkout al volver o recargar. Al llegar el saldo, volver a cotizar, revisar que el mercado siga abierto y pedir confirmación de la apuesta en USDC. Si cerró, mostrar el saldo USDC acreditado en la wallet. Conservar FIAT → USDC → PLOT para los paquetes PLOT.
4. **Liquidación y recuperación.** Modelar por separado el resultado y la entrega de fondos. Mostrar el cobro manual si Byte lo requiere, o seguir el pago automático hasta su confirmación. Verificar la devolución de un mercado anulado y mantener accesibles los cobros PLOT anteriores.

## Criterios de aceptación

- En una wallet de prueba de Crossmint, completar FIAT → USDC → apuesta Byte → resolución → pago USDC a esa misma wallet, con firmas, saldos y comisiones registrados. Repetir con un mercado anulado y comprobar la devolución.
- En el recorrido móvil a 320 y 360 px, cubrir saldo suficiente, checkout recuperado tras recargar, doble toque, cambio de wallet y cierre durante la recarga.
- Cambiar el proveedor predeterminado a Byte en una prueba y verificar que se pueda resolver y cobrar una posición PLOT anterior. Verificar también que la compra PLOT con Crossmint siga funcionando.
- Ejecutar `npm run check` con PostgreSQL local y la suite Playwright. Habilitar Byte en devnet después de revisar la evidencia del pago y la devolución.

Ver [plan técnico](04-plan-byte-usdc.md) para el contexto de las dos entregas.
