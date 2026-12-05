# Crear y liquidar todos los mercados con un adapter de Byte en USDC

Issue #110 (autor: ram4-dev, dueño del repo)

## Problema
Hoy todos los mercados (automáticos desde predicciones de Twitch y manuales del streamer/operador) se crean con el único proveedor registrado, `solana-devnet` (PLOT). `src/markets/factory.ts` rechaza cualquier otro valor de `PLOT_MARKET_PROVIDER`. Queremos que a partir de ahora todos los mercados se creen y liquiden a través de la API de partner de Byte, en USDC.

La API pública de Byte (`GET https://app.bytearena.fun/api/bets/open`, sección `sol`) ya publica USDC como moneda on-chain en devnet:

- `usdc.mint`: `4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU` (USDC de Circle en devnet), `decimals: 6`, `tokenProgram`: SPL Token clásico (`Tokenkeg…`). BYTE usa Token-2022.
- `usdcMaxBet: 25000000` (25 USDC) y `usdcMaxPool: 500000000` (500 USDC).
- Programa `24Vpfc8vEZtTnC9yLmbBHx13PyV8aEHVYBF5YE4BgRYK`, cluster devnet, `sponsor` compartido con BYTE.
- El frontend de Byte ya trata `"usdc"` como moneda on-chain igual que `sol`/`byte`.

Las rutas de partner (`/api/partner/markets…`) exigen `Authorization: Bearer byk_…`.

## Resultado esperado
Un adapter de Byte USDC, separado e independiente del de PLOT, que implementa `MarketProvider` (`src/markets/provider.ts`). Se registra en la fábrica y se selecciona por entorno. La lógica de dominio (Twitch, bot, reconciliación, UI) no cambia: solo cambia qué adapter se usa. Con el proveedor Byte activo:

- Los mercados automáticos (predicciones de Twitch) y los manuales se crean por la API de partner de Byte en USDC.
- Las apuestas, la resolución, la anulación, los pagos y las devoluciones se hacen en USDC sobre el programa de Byte.
- Los mercados PLOT ya existentes se siguen leyendo, resolviendo y cobrando con su proveedor persistido.
- Producción queda configurada para usar Byte USDC.

## Criterios de aceptación
- [ ] El adapter Byte USDC está registrado en `src/markets/factory.ts`. `PLOT_MARKET_PROVIDER` lo selecciona y el valor por defecto se puede cambiar sin tocar el código de dominio.
- [ ] Crear un mercado automático desde una predicción de Twitch y uno manual llama a la API de partner de Byte con moneda USDC. El ID externo (`pm_…`) queda guardado y asociado al mercado.
- [ ] La creación es idempotente: un reintento o un timeout no crea un segundo mercado en Byte. Si la respuesta es ambigua, se concilia antes de reenviar.
- [ ] Antes de firmar, la apuesta en USDC valida mint, token program, cuentas, importe y comisiones contra la intención persistida. Respeta `usdcMaxBet`/`usdcMaxPool` leídos de la config de Byte, no fijos en el código.
- [ ] Funciona con la wallet gestionada (Crossmint/Swig) y con Phantom por deep link en móvil. Si Byte no acepta alguna de las dos, el issue lo documenta.
- [ ] Resolución y anulación con evidencia. Se distingue el resultado registrado de la entrega de fondos, y se sigue el pago automático o el cobro manual según lo que haga Byte.
- [ ] La recarga con Crossmint (FIAT → USDC) cubre el faltante para la apuesta Byte, con el flujo por intención que ya existe.
- [ ] Escenario mixto: con una posición PLOT abierta, cambiar el proveedor por defecto a Byte. La posición PLOT se sigue resolviendo y cobrando.
- [ ] Hay tests con un transporte Byte de prueba que valida firma, programa, PDAs, mint y montos, y E2E del recorrido de apuesta a 360 y 320 px. Pasan `npm run check` y la suite Playwright.
- [ ] Hay evidencia en devnet (firmas, saldos antes y después, comisiones) de un recorrido completo FIAT → USDC → apuesta Byte → resolución → pago a la misma wallet, y de una anulación con devolución.
- [ ] La configuración de producción (variables y documentación en `BYTE_MARKETS.md` y `docs/deployment/`) deja Byte USDC como proveedor. El cambio efectivo en producción se hace con el OK explícito del usuario, después de revisar la evidencia.

## Módulos
Le pertenecen: `src/markets/` (fábrica, registro y adapter nuevo), un cliente nuevo de la API de partner de Byte, los ajustes necesarios en `src/cloud/plot/` para despachar por proveedor, `migrations/` si hace falta, `BYTE_MARKETS.md`, `docs/deployment/` y sus tests.
No debe tocar: `src/ui/components/optimistic-incentive.tsx` ni el cableado de incentivos (es de otro issue).

## Contexto
- La entrega 1 (registro de proveedor por mercado, despacho y recarga por intención) ya está en main desde la PR #78. Este issue es la entrega 2 de `.humanlayer/tasks/byte-usdc-devnet/04-plan-byte-usdc.md`. La spec pendiente está en `05-spec-pendiente-byte-usdc.md`.
- El cliente Byte histórico (commit 8e947a0, `src/byte.ts`, `src/byte-model.ts`) usaba `/api/partner/markets`, `/api/partner/markets/{id}`, resolución/anulación y `/api/predictions/{id}/chain-sync`. Solo permitía `currency: 'sol'`.
- La credencial de partner se inyecta por entorno desde vault (`BYTE_API_KEY` / `PLOT_BYTE_API_KEY`). Nunca va en el repo, el bundle ni los logs.
- Decisión del usuario: todos los mercados, automáticos y manuales, pasan por Byte. Moneda USDC. La lógica no cambia: se cambia el adapter.
- Todo merge a `main` puede llegar a producción, así que la migración tiene que funcionar con el código anterior.

Depende de: ninguno

