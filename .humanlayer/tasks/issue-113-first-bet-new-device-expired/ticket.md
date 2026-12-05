# #113 First bet on a new device fails if the Crossmint code takes ~1 min: "A previous wallet operation expired"

## Problema
La primera apuesta desde un dispositivo nuevo falla si el usuario tarda en ingresar el código de Crossmint. Crossmint pide un código por mail ("Confirm it's you" → "Send code"). Reproducido en plot.cash el 2026-12-05 con la suite live (`tests/live/plot-live.live.ts`, run 2):

| t desde el clic | Request |
|---|---|
| 1.9 s | `POST /api/plot/v1/managed-intents` 200 (intent preparado) |
| 6.9 s | `POST …/signers/start-onboarding` 200 (Crossmint pide el código) |
| 66 s | `POST …/signers/complete-onboarding` 200 (el usuario ingresó el código) |

Después del código, la hoja de apuesta muestra **"A previous wallet operation expired. Nothing was sent: tap Retry payment."**: la apuesta no se hace y el balance queda igual. El usuario hizo todo bien y tiene que reintentar. En el run siguiente, con el dispositivo ya registrado, la misma apuesta se confirmó sin problemas en 57 s.

El mensaje sale de `src/plot/crossmint-wallet.ts:76`: cualquier error de `sendTransaction({prepareOnly:true})` que contenga "expired" se traduce como "una operación *anterior* venció". Acá no había ninguna operación anterior. Lo más probable es que haya vencido algo de **esta** operación mientras se esperaba el código: el blockhash, que se pide antes y se valida contra una ventana de 20 s en `blockhash()`, o el intent (`expiresAt`, `EXPIRY_MARGIN_MS` en `src/plot/managed-wallet.ts`). Hay que confirmarlo; es una hipótesis.

Además, la suite live no lo detecta en el paso de la apuesta. "viewer bets 50 PLOT on Sí" solo espera que desaparezcan el diálogo y el texto "Placing/Confirming your bet", así que da por buena una apuesta que no se hizo. Falla recién en el paso siguiente, "the bet appears in My bets", con un error que no explica la causa.

## Resultado esperado
- Si el usuario ingresa el código de Crossmint dentro del tiempo que Crossmint le da, la apuesta se completa sola, sin "Retry", y se cobra una sola vez.
- Si de verdad no se puede seguir, el mensaje dice qué pasó (por ejemplo, que el código tardó demasiado) y no habla de una "operación anterior".
- La suite live falla en el paso de la apuesta, con un mensaje claro, si la hoja termina en un error en lugar de una apuesta confirmada.

## Criterios de aceptación
- [ ] Identificado qué vence (blockhash, intent del server o la transacción de Crossmint), con evidencia en la PR.
- [ ] Una apuesta con onboarding de Crossmint que dura ≥ 60 s termina confirmada sin intervención del usuario (test unitario con un `CrossmintSolanaWallet` falso que demora el onboarding y/o devuelve el error de vencimiento la primera vez).
- [ ] Reintentar después de un vencimiento nunca puede producir dos apuestas: misma clave de idempotencia y ningún reintento automático después de que `onPrepared` haya corrido para una transacción que pudo ejecutarse.
- [ ] El texto "A previous wallet operation expired" solo aparece si de verdad hubo una operación previa; si no, el mensaje describe el caso real.
- [ ] `tests/live/plot-live.live.ts`: el paso "viewer bets 50 PLOT on Sí" falla si aparece un `alert` de error en la hoja o en My bets, en lugar de pasar.
- [ ] Siguen pasando los tests existentes de `tests/plot-managed-new-device.test.ts`, `tests/plot-managed-rollback.test.ts` y `tests/plot-crossmint-recovery.test.ts`.

## Módulos y estado
- Le pertenecen: `src/plot/crossmint-wallet.ts` (preparación y envío con Crossmint) y, si hace falta, `src/plot/managed-wallet.ts` (`ManagedIntentClient`: etapas del intent, clave de idempotencia y `takeFresh`/re-prepare). Es dueño de ese estado del lado cliente.
- `tests/live/plot-live.live.ts` (aserción del paso de la apuesta).
- No tocar: el server de intents (`src/cloud/plot/managed-intents.ts`) ni el contrato on-chain. Si el TTL del intent del server resulta ser la causa, el cliente lo resuelve re-preparando con la misma `Idempotency-Key`, como ya hace `signAndSubmit`; cambiar el TTL requiere hablarlo antes.

## Contexto
- PR #104 arregló que la hoja tapara el diálogo de Crossmint ("Send code" ya se puede tocar; verificado en vivo) y que la app quedara trabada al cerrar la pestaña durante el código.
- PR #112 agrega la suite live del mercado de un solo lado; ahí está el detalle de las tres corridas.
- La suite live se corre con `live-browsers run -- npm run test:live`. El código de Crossmint se ingresa con `PLOT_LIVE_OTP_FILE` o a mano en la ventana del viewer (ver `tests/live/README.md`). Para reproducir el caso hace falta un perfil de viewer sin dispositivo registrado en Crossmint.

Depende de: ninguno

