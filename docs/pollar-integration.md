# Integración de Pollar en Plot

Pollar está integrado en el cliente web para acceso, wallet gestionada y financiación de prueba en Solana devnet. Esta guía describe el código del repositorio; la disponibilidad de un despliegue depende de su configuración y debe verificarse por separado.

## Recorrido implementado

1. El usuario elige Google o email en la pantalla de acceso. `PollarProvider` abre el login de Pollar y, después de la verificación, obtiene o crea una wallet Solana. El usuario inicia explícitamente el proceso.
2. Plot solicita un desafío al servidor. El cliente firma un memo mediante Pollar y el servidor verifica la transacción y el nonce antes de emitir la sesión de Plot.
3. En saldo, el cliente solicita una ruta y una cotización de la rampa de Pollar para USDC de devnet y abre su modal. En test, la rampa usa un proveedor sandbox: no es una transferencia bancaria real.
4. Una orden de Plot conserva el paquete y el cliente usa la wallet gestionada para enviar USDC. El servidor verifica el pago antes de conciliar el crédito. Los paquetes actuales son 1.000, 3.000 y 5.000 PLOT, con precios de 1, 3 y 5 USDC de devnet respectivamente.
5. Para predicción y cobro, Plot prepara una intención, Pollar firma la instrucción y el servidor verifica la transacción contra la intención guardada.

La app ofrece Phantom por separado. Su checkout usa SOL de devnet; no depende de que el usuario entre con Pollar. Se reportó que la compra con Phantom falla en el despliegue, y no hay todavía diagnóstico ni corrección confirmados. No se debe interpretar una prueba con una wallet simulada como confirmación de una compra real.

## Dónde está el código

- `src/ui/pollar-login-button.tsx` y `src/plot/pollar-login.ts`: login, desafío y memo.
- `src/pollar-memo.ts` y `src/auth.ts`: verificación y sesión.
- `src/ui/plot-funding-panel.tsx` y `src/plot/pollar-actions.ts`: rampa, compra y acciones de la wallet gestionada.
- `src/cloud/plot/usdc-payment.ts` y `src/cloud/plot/managed-intents.ts`: verificación de pagos e intenciones.
- `src/cloud/app.ts`: configuración pública y rutas de autenticación e intenciones.
- `tests/auth-pollar.test.ts`, `tests/plot-pollar-actions.test.ts` y `tests/plot-purchase-pollar.e2e.ts`: pruebas relevantes. Los tests con dobles no prueban la disponibilidad de Pollar ni un pago real.

## Configuración y límites

`POLLAR_PUBLISHABLE_KEY` habilita la configuración pública del cliente; los dominios y redirecciones deben estar autorizados en Pollar. El verificador usa `SOLANA_RPC_URL` o el RPC de prueba configurado. El runtime on-chain también necesita PostgreSQL, RPC y programa verificados, claves y límites de sponsor, y `PLOT_USDC_RECIPIENT` para aceptar USDC. Consultá los requisitos completos en [PLOT on-chain](plot-onchain-integration.md). Los secretos y keypairs se inyectan mediante el gestor de secretos del entorno y nunca se versionan.

El SDK de Pollar usado aquí es una versión prerelease. La política y confirmación de firma de Pollar pueden requerir una aprobación explícita para cada acción. El código fija la integración a devnet; no constituye una integración mainnet ni un mecanismo terminado de retiro fiat para streamers. La guía de Android describe un cliente separado: no se debe asumir que el flujo web de Pollar está disponible de la misma forma en React Native.

El [plan histórico](pollar-fiat-ramps-plan.md) registra experimentos y transacciones de prueba. Para reproducir el stack completo, usar la guía on-chain y registrar por separado qué servicios son simulados, qué pasó en un validador local y qué se verificó en devnet.
