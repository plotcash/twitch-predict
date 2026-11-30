# Revisión de calidad · 29 de noviembre de 2026

Alcance: checkout basado en `32229c2`, documentación principal, acceso y compra Pollar/Phantom, lectura y gestión de mercados, controles de tipos y pruebas disponibles. Es una revisión focalizada; no es una auditoría completa del programa Solana ni una certificación de seguridad o de producción.

## Hallazgos

### Alta · Compra Phantom puede quedar bloqueada antes de firmar

`SolPurchaseClient.start()` persiste el estado `creating` antes de crear la orden y luego pasa a `pending` antes de cotizar. Si la petición falla o se interrumpe en una de esas etapas, `PhantomFunding` considera la compra activa, deshabilita los paquetes y muestra un texto de espera sin ofrecer `resume()` ni `abandon()`. El cliente ya tiene operaciones para recuperar o descartar un intento sin firmar, pero la interfaz no las expone. Una prueba E2E del camino exitoso con wallet simulada no cubre esta recuperación. Esto explica una clase posible de bloqueo; no demuestra que sea la causa del fallo reportado por el usuario en producción.

Referencias: `src/plot/sol-purchase.ts` (`start`, `resume`, `abandon`) y `src/ui/phantom-funding.tsx` (estado `active`).

### Alta · El cliente Android no pasa typecheck

`npm run check:mobile` falla: `mobile/src/components/plot-app-dom.tsx` no implementa `loginWithSession` en `PlotUiActions`, y `mobile/src/components/plot-real.tsx` no aporta `readOnly` ni `usdcEnabled` requeridos por `PlotUiState`. El comando se detiene antes de lint; no se debe presentar como una comprobación móvil aprobada. Se usaron dependencias de un checkout con el mismo hash de `mobile/package-lock.json`.

Actualización del 30 de noviembre: el cliente Android se retiró del repositorio, por lo que este hallazgo ya no aplica.

### Media · Los mercados públicos no se cargan antes de conectar la wallet

`PlotMarketExperience` no llama `loadPublic()` al montar. La actualización periódica comienza solo cuando el controlador tiene wallet; una sesión Phantom debe volver a conectar antes de poblar la lista. Aunque el endpoint público devuelva mercados, la pantalla puede mostrar una lista vacía. El filtro de búsqueda compara el ID de broadcaster y el título, no un nombre visible de Twitch.

Referencia: `src/ui/plot-market-panel.tsx`.

### Media · Cobertura E2E completa bloqueada por timeout

`npm run test:e2e -- --max-failures=1` inició 187 pruebas y la primera, `tests/auth.e2e.ts:8`, agotó los 60 segundos; las otras 186 no se ejecutaron. Playwright también informó un error fuera de los tests sin detalle adicional en la salida. No se ha establecido la causa del timeout. Las pruebas focalizadas que pasaron no sustituyen esta suite.

Actualización del 30 de noviembre: el timeout de `tests/auth.e2e.ts:8` venía de etiquetas desactualizadas (`Conectar Phantom`) y del saldo de puntos anterior. Se actualizó junto con los tests de Phantom móvil, la vista móvil y los paquetes de saldo. Después se retiraron los E2E de funciones eliminadas (puntos internos en la app, login con Twitch en la portada, panel de streamer anterior, página de mercados PLOT retirada) y se actualizaron los textos del resto: la suite completa terminó con 115 aprobados, 13 omitidos y ningún fallo.

### Media · Documentación histórica y configuración incompleta

La guía on-chain describía el proveedor de pagos solo como mock, aunque el repositorio también contiene verificadores SOL y USDC devnet. El plan de Pollar mezcla propuestas con funciones ya implementadas. Se agregaron avisos históricos y una guía de integración vigente. `.env.example` no enumera todos los parámetros necesarios del runtime on-chain; la guía on-chain es la referencia para ese despliegue, y la configuración debe validarse contra el código antes de operar.

### Baja · Dependencias de producción con avisos moderados

`npm audit --omit=dev` informó cuatro vulnerabilidades moderadas: `@solana/web3.js` directa y `jayson`, `stream-json`, `uuid` transitivas; ninguna alta ni crítica en esa consulta. Revisar el advisory y la compatibilidad antes de actualizar. Es un resultado puntual, no una auditoría de seguridad integral.

## Comprobaciones

- `npm run check`: typecheck, lint, tests y build finalizaron con 288 tests aprobados, 30 omitidos y ninguno fallido. El build advirtió que faltaba `expo/tsconfig.base` en la instalación raíz sin dependencias de `mobile/`.
- E2E focalizados: 6 aprobados, con servicios/wallet simulados, para compra Pollar, compra Phantom, restauración de sesión y tarjeta del streamer a 360/700 px. No se realizó un pago real.
- `npm run check:mobile`: falló en typecheck como se indica arriba; lint no se ejecutó.
- E2E completa: primer test agotó el timeout; 186 no ejecutados.
- No se desplegó ni modificó infraestructura durante esta revisión. No se realizó una auditoría exhaustiva del contrato, una compra real desde Phantom, una prueba en dispositivo físico ni una validación del flujo completo contra servicios externos.
