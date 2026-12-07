# Integración de Crossmint en Plot

Crossmint reemplaza a Pollar para el acceso con Google o email, la wallet gestionada y la carga con tarjeta en Solana devnet. Usamos la smart wallet de Crossmint (programa Swig) y su entorno **staging**. Esta guía describe el código del repositorio; la disponibilidad de un despliegue depende de su configuración y debe verificarse por separado.

## Recorrido implementado

1. **Acceso.** El usuario toca "Continue with Google or email". `CrossmintAuthProvider` abre el modal de Crossmint (bottom sheet en móvil) y `CrossmintWalletProvider` obtiene o crea la smart wallet Solana (`createOnLogin`, recuperación por email).
2. **Sesión de Plot.** El cliente envía sólo el JWT de Crossmint a `POST /api/auth/crossmint/session`. El servidor valida el JWT (firma JWKS, vencimiento y audiencia = proyecto) y le pide a Crossmint la wallet `me:solana:smart` **con ese mismo JWT**, de modo que Crossmint resuelve la wallet de quien tiene el token. El cliente nunca nombra su wallet. No usamos `userId:<sub>`: las wallets creadas en el login pertenecen a la identidad de acceso (`email:…`), que el JWT no trae.
3. **Predicción y cobro.** Plot prepara una intención (`/api/plot/v1/managed-intents`), el cliente arma una transacción v0 con la smart wallet como pagadora y dueña, y Crossmint la envuelve en una ejecución Swig, paga la comisión y la difunde. El servidor verifica la transacción finalizada: exige exactamente una invocación Swig en el nivel superior (más ComputeBudget y precompilados de firma) y compara la instrucción interna (CPI, `stackHeight` 2) con la intención guardada.
4. **Compra de PLOT con USDC.** La orden de Plot fija el paquete. La wallet envía un `transferChecked` de USDC devnet con el memo `plot-order:<id>`, y el servidor verifica el pago, también dentro de la ejecución Swig, antes de acreditar.
5. **Si falta USDC, se paga con tarjeta dentro de la misma compra.** No hay botón aparte para cargar.
   - Al tocar "Buy", la app lee el saldo on-chain (`GET /api/managed-wallet/usdc-balance`).
   - Si alcanza, paga. Si no, `POST /api/onramp/orders` crea una orden de Crossmint por **lo que falta**, con el mínimo de Crossmint de 1 USD. El servidor vuelve a leer el saldo, así que el cliente no fija el monto.
   - La orden usa `exact-out`: llega ese USDC exacto y la comisión de la tarjeta va aparte (1 USDC → 1,15 USD en staging). Crossmint exige un email de recibo; se usa el de la sesión.
   - La hoja "Pay … USD by card" muestra `CrossmintEmbeddedCheckout`. Mientras tanto, la app consulta el saldo cada 4 s y, cuando alcanza, sigue sola con la misma compra.
   - Si el usuario cierra la hoja, la espera continúa: puede reabrirla ("Continue card payment") o dejar de esperar ("Stop waiting").
   - La carga en curso se guarda por wallet en el navegador (`plot.usdc.topup.v1`). Si el usuario recarga o vuelve más tarde (hasta 30 minutos), la espera sigue y la compra del paquete elegido se completa sola.
   - Si la continuación automática falla sin haber enviado nada (`NotSubmittedError`: código vencido o una operación anterior vencida), se descarta esa orden y se reintenta una vez con una nueva.
   - El USDC no puede ir directo a la tesorería: Crossmint sólo entrega a wallets de sus usuarios ("The external wallet provided is not linked to a Crossmint user"). Por eso el pago final lo hace la wallet del usuario.
   - En staging, el checkout pide verificación de identidad (KYC de Persona).
6. **Confirmación en el dispositivo.** La primera transacción desde un dispositivo nuevo pide un código por email ("Confirm it's you").
   - Crossmint muestra su propio diálogo, y el código recién se manda cuando el usuario toca "Send code". Por eso la hoja de apuesta se cierra al tocar "Confirm bet": es un `<dialog>` modal y, si quedara abierta, dejaría inerte el diálogo de Crossmint. Mientras tanto, la tarjeta del mercado muestra "Placing your bet: … PLOT on …".
   - El envío va en dos pasos: `sendTransaction({prepareOnly:true})` crea la transacción, que no se ejecuta sin aprobación, y `approve` la firma. La app guarda el id de la transacción antes de aprobar.
   - La operación queda pendiente (`submitting` en una apuesta, `submitted` en una compra) recién cuando existe esa transacción. Si el usuario cierra la pestaña mientras Crossmint pide el código, no se creó nada y la operación sigue preparada, sin bloquear la siguiente.
   - Antes de aprobar, la app verifica dos cosas. Si la ventana de la operación vence en menos de 10 s (por ejemplo, porque el código tardó), no aprueba. Si otra pestaña reemplazó la operación, tampoco. En los dos casos tira `NotSubmittedError`.
   - Una apuesta que quedó trabada con una versión anterior (`submitting` sin id de Crossmint) la libera el servidor: después de la ventana más 10 minutos, si el historial completo de la wallet no tiene ninguna transacción viva creada en ese lapso, la marca `failed`.
   - Si la aprobación falla (código vencido o cancelado, error del firmante), se consulta `transaction(id)`. Si está en `awaiting-approval`, `cancelled` o `failed`, no se envió: `NotSubmittedError`, y la compra vuelve a "Retry payment" o "Cancel unsigned purchase". Cualquier otro estado queda pendiente de conciliación, para no pagar dos veces.
   - Al recargar la pantalla, una compra ambigua se consulta sola en Crossmint. Si sigue sin confirmarse, el botón "Check purchase" vuelve a preguntar.

7. **Fin de la sesión de Plot.** Cuando la sesión de Plot termina (vencida o cerrada desde otro dispositivo), la web también cierra la sesión de Crossmint del navegador (`managed.logout()`, best-effort y una sola vez).

La pantalla de puntos tiene una sola caja: se elige el paquete y después el medio de pago ("USDC · Google or email" o "SOL · Phantom"). Hay una sola acción principal.

## Dónde está el código

- `src/ui/managed-wallet-provider.tsx` y `src/ui/managed-wallet-context.ts`: el estado neutral `useManagedWallet` y la carga diferida del SDK.
- `src/ui/crossmint-runtime.tsx`: el único módulo de UI que importa el SDK de Crossmint. Se separa en un chunk aparte y sólo se descarga si el servidor habilita Crossmint.
- `src/ui/managed-login-button.tsx`: botón de acceso e intercambio de sesión.
- `src/plot/crossmint-wallet.ts` y `src/plot/managed-wallet.ts`: el adaptador de wallet y los clientes de intención y compra.
- `src/crossmint-session.ts` y `src/auth.ts`: validación del JWT, consulta de la wallet y sesión.
- `src/cloud/plot/swig-execution.ts`, `managed-intents.ts`, `sol-payment.ts` y `usdc-payment.ts`: verificación on-chain.
- `src/cloud/plot/onramp.ts`: órdenes de carga con tarjeta.
- Pruebas: `tests/auth-crossmint.test.ts`, `tests/plot-swig-execution.test.ts`, `tests/plot-crossmint-wallet.test.ts`, `tests/plot-onramp.test.ts`, `tests/plot-managed-actions.test.ts`, `tests/plot-managed-new-device.test.ts`, `tests/plot-crossmint-recovery.test.ts`, `tests/plot-purchase-managed.e2e.ts`, `tests/managed-app.e2e.ts`. Los tests con dobles no prueban la disponibilidad de Crossmint ni un pago real.

## Configuración

- `CROSSMINT_CLIENT_API_KEY` (`ck_staging_…`) y `CROSSMINT_SERVER_API_KEY` (`sk_staging_…`) del mismo proyecto. Sin ambas, el acceso gestionado queda deshabilitado (`/api/managed-wallet/config` responde 503) y la app lo informa. Sólo se acepta staging.
- Los orígenes de la app deben estar autorizados en la key cliente de Crossmint.
- `SOLANA_RPC_URL` para los blockhashes (`/api/managed-wallet/blockhash`) y la verificación. El runtime on-chain necesita además lo descrito en [PLOT on-chain](plot-onchain-integration.md), incluido `PLOT_USDC_RECIPIENT`.
- CSP (`src/content-security-policy.ts` y `vercel.json`): hosts `*.crossmint.com`, `staging.devicekey.store` y `devicekey.store` (iframe del firmante del dispositivo), `accounts.google.com`, y el hash del `<style>` vacío que monta Emotion. Emotion agrega las reglas por CSSOM, que la CSP no restringe.
- Build: el SDK importa `crypto` de Node en rutas exclusivas de Node. En el navegador se usa el shim `src/ui/shims/node-crypto.ts` (WebCrypto).

## Probar en local contra devnet

`npm run build && node scripts/dev-cloud-devnet.mjs` levanta el stack cloud en `http://localhost:3972/app`:
- PostgreSQL local en `.plot-dev-pg/`, ignorado por git.
- Las autoridades de devnet se leen desde `PLOT_DEVNET_KEY_DIR` (por defecto `~/.config/solana/plot-devnet`) sólo en memoria.
- Las keys de Crossmint vienen de `.env`.
- El servidor carga `app.html` al arrancar: después de cada build hay que reiniciarlo.

Para ver pozos y estado de red en el feed corré también `npx tsx src/cloud/worker.ts`: el API ya no lee la red.

El servidor offchain (`npm run dev`) no tiene PLOT on-chain, así que ahí no se puede comprar.

## Verificado y pendiente

- **En devnet**, sobre transacciones reales de una smart wallet Crossmint, pasaron por nuestros verificadores un memo, un pago SOL y `place_prediction` (con la PDA como dueña y pagadora de renta).
- **En el navegador**, con las keys staging: login real con Google, creación de la wallet e intercambio de sesión (`plotLoginMethod=crossmint`). El modal se verificó a 360 y 320 px.
- **Pendiente:**
  - Una compra USDC y una apuesta de punta a punta contra el stack cloud desplegado.
  - Completar el checkout con tarjeta en staging: la orden se crea y el checkout carga, pero falta pasar el KYC y el pago de prueba.
  - La forma de las transacciones con firmante de dispositivo (precompilado Secp256r1 permitido, sin probar on-chain).
- No hay integración mainnet ni retiro fiat para streamers.

El [plan histórico de Pollar](pollar-fiat-ramps-plan.md) se conserva sólo como registro.
