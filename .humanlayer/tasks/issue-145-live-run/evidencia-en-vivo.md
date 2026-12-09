# Evidencia en vivo: live suite de Byte sin pasos manuales (#145)

> plot.cash con Byte en devnet, 2026-12-08 y 2026-12-09 (UTC). Cuentas de prueba, USDC devnet y la tarjeta de prueba de Crossmint staging. Acá no hay emails, códigos ni claves.

## Resultado

| Criterio | Resultado |
| --- | --- |
| Login automático de viewer y counter (CA-4) | **Pasa.** Con perfiles vacíos, los dos entraron solos: el suite tocó el login por email, esperó el código y lo escribió (`[live] viewer: signed in`, `[live] counter: signed in`). El código se leyó de Gmail desde el navegador (Aside) y se escribió en `PLOT_LIVE_OTP_FILE`, que es el modo sin inbox. |
| Streamer por CDP | **Pasa.** El suite usó la sesión de streamer (ramitapai, `isStreamer:true`, Twitch vinculado) de Aside a través de `PLOT_STREAMER_CDP=ws://…`, porque Aside no sirve `/json/version`. Creó dos mercados desde la consola. |
| Compra de USDC con tarjeta (CA-4) | **No verificada: Crossmint pide KYC.** En una cuenta nueva, el checkout de staging muestra "One quick check" (Persona, con consentimiento biométrico) antes de pedir la tarjeta. El suite no responde ese paso y la compra venció a los 600 s (`run-2.txt`, `run-2-checkout-viewer-persona.png`). docs/crossmint-integration.md ya registraba ese KYC. Las wallets se cargaron con el faucet de Circle (Solana Devnet). |
| Mercado de Byte de punta a punta (CA-1) | **No pasa, por Byte.** En la run 4 (08/12), Byte no vinculó ningún mercado (`byte-link-failure` dos veces, cupo de 50 por día lleno, #164). En las runs 5 y 6 (09/12, 00:58 y 01:02 UTC), Byte vinculó cada mercado en 16 s y el viewer apostó 1 USDC a Sí: `PlaceBetToken` desde la wallet gestionada (Swig) quedó confirmado on-chain y el USDC del viewer bajó de 20 a 18. Pero el pool de Byte se quedó en 0 en las dos opciones (la consola del streamer muestra "Sí 0 USDC · No 0 USDC"), así que el quote de bounty dio "Min 0.1 · Max 0" y después "Bounties are closed for this market". Los dos mercados se cancelaron al cierre como si no tuvieran apuestas. A las 01:12 UTC el USDC del viewer seguía en 18 (devolución pendiente). |

## Corridas

1. **Run 1 (instabox, Chromium bajo xvfb).** Venció el `beforeAll` en el login del streamer. Para un @gmail.com sin "+", Crossmint solo ofrece "Continue with Google". De ahí sale el límite que documenta el README y que en esta corrida se resolvió con el streamer por CDP.
2. **Run 1b (MacBook).** Viewer y counter con perfiles vacíos: el viewer entró solo. Al counter no le llegó el código porque el lector de Gmail no recargaba la búsqueda (era un problema del lector, no del suite). La corrida se cortó a mano.
3. **Run 2 (MacBook).** El counter entró solo. La compra de USDC del viewer se trabó en el KYC de Persona.
4. **Run 3.** Se cortó a mano: el faucet le acreditó USDC solo al counter.
5. **Run 4 (MacBook).** Viewer = la cuenta con 20 USDC y sin counter, así que el test de resolución se salteó con su mensaje (`Byte resolution skipped: no counterparty…`). El test de void tenía saldo (`viewer has 2 USDC`), creó el mercado dos veces y Byte no vinculó ninguno.

6. **Run 5 (MacBook, 09/12 00:58 UTC).** Viewer y counter con 20 USDC cada uno (faucet de Circle; el viewer necesitó antes 0.5 SOL de faucet.solana.com, porque sin cuenta on-chain el faucet de Circle decía "Tokens sent" pero no acreditaba). Byte vinculó el mercado. El bounty dio "Max 0": el suite abría el sheet una sola vez.
7. **Run 6 (MacBook, 01:02 UTC, con 58bb534).** El suite vuelve a pedir el quote durante 120 s. Byte vinculó el mercado, la apuesta del viewer quedó confirmada on-chain y el pool de Byte siguió en 0. Falló en el bounty. Además, la ventana del counter mostraba "Your wallet session ended. Sign in again to bet." (`run-6-resolve-failed-counterparty.png`).

## Archivos

- `run-2.txt`, `run-4.txt`, `run-5.txt`, `run-6.txt`: salida del suite, sin emails.
- `plot-live.json` (run 4), `plot-live-5.json`, `plot-live-6.json`: reportes JSON con los pasos, las duraciones y las anotaciones (`byte-link-failure`, `byte-market`).
- `run-6-resolve-failed-*.png`: el sheet de bounty con "Max 0 USDC · Bounties are closed", la consola con los pools en 0 y la ventana del counter.
- `run-2-checkout-viewer-persona.png`: el paso de KYC del checkout de Crossmint staging.
- `byte-market-*.png`: capturas de cada ventana al terminar cada test de la run 4. El streamer muestra los dos mercados en "Creating the market on Solana…".

## Mercados que quedaron

- Trabados en "Creating the market on Solana…" (run 4): `238990532:plot-0ccff8508211176d73901b8c414f7af6ed494c6c1bb758305152f3554c8dc3a7` ("Live byte 2026-12-08T20:37:31 void") y `238990532:plot-0dd82b271874ac8af567f58bd6a134831773eb74a0a5db327cc405110416ac15` ("…20:39:07 void"): `chainStatus` null, `venue` null y `status` null, con `closesAt` vencido. No se tocaron.
- Cancelados por Byte (runs 5 y 6): `238990532:plot-96aa40ec23f31ddeaf94833251d0d167603f7707dbe6f3878d7e25d70129283d` ("Live byte 2026-12-09T00:58:45 resolve") y `238990532:plot-a03d736ee2816f302e425736b5486611f522025e5b624bfa18df1b8ed84d056d` ("…01:02:04 resolve"), con pools en 0.

## Pendiente

- Averiguar por qué Byte no suma al pool las apuestas `PlaceBetToken` de la wallet gestionada (Swig) que ya están confirmadas on-chain. Esto ya excede al suite. Cuando Byte cuente las apuestas, el mismo comando debería llegar a resolve-and-pay y void-and-refund.
- La devolución de los 2 USDC devnet del viewer en los dos mercados cancelados.
- Pasar el KYC de Persona una vez por cuenta, o seguir cargando las wallets con el faucet, si la compra con tarjeta tiene que correr sola. Desde 75fd423, el suite detecta el KYC y falla en el acto.
