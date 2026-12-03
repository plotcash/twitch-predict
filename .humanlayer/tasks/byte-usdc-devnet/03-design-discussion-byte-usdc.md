# Discusión de diseño

El usuario eligió conservar el recorrido FIAT → USDC → PLOT y reutilizar la recarga en devnet para apostar directamente en USDC en Byte.

| Decisión propuesta para revisión | Motivo |
|---|---|
| Asignar proveedor al registrar el mercado y conservarlo hasta la liquidación. | Un cambio de configuración global debe permitir que sigan funcionando posiciones y operaciones anteriores. |
| Asociar la recarga a un paquete o a una intención de apuesta. | La wallet y el monto proceden de datos verificados por el servidor. La recarga puede completarse aunque el mercado cierre. |
| Confirmar la apuesta después de acreditar USDC y revalidar sus condiciones. | El usuario ve mercado, monto y comisiones vigentes al firmar. |
| Modelar por separado resolución, pago automático, cobro manual y devolución. | Byte histórico distribuía automáticamente. El adapter deberá anunciar el mecanismo que efectivamente implemente para USDC. |

Flujos previstos:

    PLOT → paquete → saldo insuficiente → checkout → USDC → compra del paquete
    Byte → apuesta → saldo insuficiente → checkout → USDC → revalidar → confirmar
    Byte → apuesta → saldo suficiente → revalidar → confirmar

Pregunta abierta para Byte: ¿qué versión del programa y contrato partner permiten crear un mercado USDC, apostar con una cuenta Swig y observar liquidación y devolución? Solicitar IDL o especificación, mint, programa SPL, pagador de comisiones y mercado de prueba.
