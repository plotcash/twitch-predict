# Evidencia en vivo: live suite de Byte sin pasos manuales (#145)

> plot.cash con Byte en devnet, 2026-12-08 (UTC). Cuentas de prueba, USDC devnet y la tarjeta de prueba de Crossmint staging. Acá no hay emails, códigos ni claves.

## Resultado

| Criterio | Resultado |
| --- | --- |
| Login automático de viewer y counter (CA-4) | **Pasa.** Con perfiles vacíos, los dos entraron solos: el suite tocó el login por email, esperó el código y lo escribió (`[live] viewer: signed in`, `[live] counter: signed in`). El código se leyó de Gmail desde el navegador (Aside) y se escribió en `PLOT_LIVE_OTP_FILE`, que es el modo sin inbox. |
| Streamer por CDP | **Pasa.** El suite usó la sesión de streamer (ramitapai, `isStreamer:true`, Twitch vinculado) de Aside a través de `PLOT_STREAMER_CDP=ws://…`, porque Aside no sirve `/json/version`. Creó dos mercados desde la consola. |
| Compra de USDC con tarjeta (CA-4) | **No verificada: Crossmint pide KYC.** En una cuenta nueva, el checkout de staging muestra "One quick check" (Persona, con consentimiento biométrico) antes de pedir la tarjeta. El suite no responde ese paso y la compra venció a los 600 s (`run-2.txt`, `run-2-checkout-viewer-persona.png`). docs/crossmint-integration.md ya registraba ese KYC. Las wallets se cargaron con el faucet de Circle (Solana Devnet). |
| Mercado de Byte de punta a punta (CA-1) | **Bloqueado por Byte.** Byte no vinculó ninguno de los dos mercados en 90 s. El suite reintentó una vez y anotó `byte-link-failure` en los dos casos (`run-4.txt`, `plot-live.json`). En ese momento `/api/health` marcaba `unlinkedMarkets: 45` (antes eran 25), que es la falla abierta en #164. |

## Corridas

1. **Run 1 (instabox, Chromium bajo xvfb).** Venció el `beforeAll` en el login del streamer. Para un @gmail.com sin "+", Crossmint solo ofrece "Continue with Google". De ahí sale el límite que documenta el README y que en esta corrida se resolvió con el streamer por CDP.
2. **Run 1b (MacBook).** Viewer y counter con perfiles vacíos: el viewer entró solo. Al counter no le llegó el código porque el lector de Gmail no recargaba la búsqueda (era un problema del lector, no del suite). La corrida se cortó a mano.
3. **Run 2 (MacBook).** El counter entró solo. La compra de USDC del viewer se trabó en el KYC de Persona.
4. **Run 3.** Se cortó a mano: el faucet le acreditó USDC solo al counter.
5. **Run 4 (MacBook).** Viewer = la cuenta con 20 USDC y sin counter, así que el test de resolución se salteó con su mensaje (`Byte resolution skipped: no counterparty…`). El test de void tenía saldo (`viewer has 2 USDC`), creó el mercado dos veces y Byte no vinculó ninguno.

## Archivos

- `run-2.txt`, `run-4.txt`: salida del suite, sin emails.
- `plot-live.json`: reporte JSON de la run 4, con los pasos, las duraciones y las anotaciones `byte-link-failure`.
- `run-2-checkout-viewer-persona.png`: el paso de KYC del checkout de Crossmint staging.
- `byte-market-*.png`: capturas de cada ventana al terminar cada test de la run 4. El streamer muestra los dos mercados en "Creating the market on Solana…".

## Pendiente

- Repetir byte-live cuando Byte vuelva a vincular mercados (#164). Las cuentas ya entran solas y tienen USDC devnet. El viewer necesita una carga más del faucet, que permite un pedido cada 2 h.
- Pasar el KYC de Persona una vez por cuenta, o seguir cargando las wallets con el faucet, si la compra con tarjeta tiene que correr sola.
