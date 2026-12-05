---
task: issue-113-first-bet-new-device-expired
type: spec-funcional
sources: ticket.md, 02-research-crossmint-new-device.md, 03-design-discussion-crossmint-new-device.md (Q1 = A, Q2 = A)
---

# Spec funcional: primera apuesta en un dispositivo nuevo con código de Crossmint lento

## Contexto
En un dispositivo sin signer registrado, Crossmint pide un código por mail **dentro** de `sendTransaction(prepareOnly)`, después de recibir la transacción ya armada con su `recentBlockhash`. Si el usuario tarda ~60 s, el blockhash vence (en devnet vence a los ~37 s) y Crossmint rechaza la creación con un error que contiene "expired". Hoy la app lo muestra como "A previous wallet operation expired. Nothing was sent: tap Retry payment." y la apuesta no se hace.

Decisiones que esta spec aplica (resueltas en 03):
- Q1 = A: si la preparación vence, el adaptador de Crossmint rearma la transacción con un blockhash pedido en ese momento y la prepara **una sola vez más**, antes de que exista ninguna transacción en Crossmint.
- Q2 = A: la evidencia de qué vence es inferida (código del SDK, medición en devnet, timeline del ticket, tests); la suite live pasa a guardar la respuesta cruda de Crossmint para confirmarlo en el primer run con dispositivo nuevo después del merge.

## Glosario
- **Preparar**: `sendTransaction(prepareOnly)`. Crea la transacción en Crossmint sin ejecutarla. En un dispositivo nuevo incluye el código por mail.
- **Error de vencimiento**: error de preparar cuyo mensaje contiene "expired" y no contiene "session" (p. ej. el texto del SDK "The transaction expired before it could be submitted. Create a new transaction.").
- **`onPrepared`**: el hook que corre cuando Crossmint ya creó la transacción; desde ahí la operación puede ejecutarse y nunca se reintenta sola.

## Comportamiento observable
1. Apuesta en dispositivo nuevo con código lento (≥ 60 s): la tarjeta pasa de "Placing your bet: N PLOT on X…" a "Confirming your bet…" y luego muestra "you bet N PLOT" en la opción elegida. El usuario no toca nada más. Una sola apuesta, un solo cobro.
2. Si la segunda preparación también vence: el error del panel dice **"The transaction expired before it could be sent. Nothing was charged; you can try again."** La apuesta no se hizo y el usuario puede volver a apostar.
3. Cualquier otro error de preparar se muestra como hoy ("Could not prepare the operation: …") y no se reintenta.
4. La compra de PLOT con Crossmint (pantalla de fondos) se comporta igual en los puntos 1–3.
5. La suite live falla en el paso "viewer bets N PLOT on Sí" con el texto del error si la hoja o el panel muestran un `alert` de error, y solo pasa cuando la tarjeta muestra "you bet N PLOT".

## Criterios de aceptación

### Qué vence (ticket CA "Identificado qué vence…")
**CA-1** Evidencia y blockhash nuevo en el reintento.
- Dado que la PR del fix está abierta, Entonces su descripción incluye la tabla "Evidencia para la PR" de `05-spec-tecnica.md` §8 (camino de código del SDK, medición `devnet-blockhash-probe.log`, timeline del ticket, por qué no es el intent) y declara que la respuesta cruda de Crossmint se confirmará en el primer run live con dispositivo nuevo.
- Dado un adaptador de Crossmint con un blockhash precargado (prefetch), Cuando la primera preparación rechaza con un error de vencimiento, Entonces la segunda preparación usa un `recentBlockhash` distinto del primero, obtenido con un pedido nuevo de blockhash (no el precargado).

### Apuesta completa sin intervención (ticket CA "≥ 60 s termina confirmada")
**CA-2** Dado un viewer con una apuesta preparada (intent con 5 min de vida) en un dispositivo nuevo, Cuando el código de Crossmint tarda 60 s y la primera preparación rechaza por vencimiento, Entonces la apuesta termina `confirmed` sin otra acción del usuario: dos preparaciones, un `onPrepared`, un `approve` y un envío a `/submit`.

### Nunca dos apuestas (ticket CA "Reintentar… nunca puede producir dos apuestas")
**CA-3** Mismo intent y misma clave. Dado el caso de CA-2, Entonces se hizo un solo `POST /api/plot/v1/managed-intents`, con la `Idempotency-Key` original; el reintento ocurre dentro de la misma llamada a `executeInstructions` con `idempotencyKey` `plot-intent-<id>`, y el intent guardado tiene el `providerRef` de la única transacción creada.

**CA-4** Sin reintento después de `onPrepared`.
- Dado que la preparación tuvo éxito y `onPrepared` corrió, Cuando `approve` rechaza con un mensaje que contiene "expired", Entonces no hay una segunda preparación (una sola llamada a preparar) y el error sigue el camino actual (consulta de estado en Crossmint).
- Dado que la preparación tuvo éxito, Cuando `onPrepared` rechaza (p. ej. "The confirmation took too long…"), Entonces no hay segunda preparación ni `approve`.

**CA-5** Como máximo un reintento. Dado que las dos preparaciones rechazan por vencimiento, Entonces hay exactamente dos preparaciones, cero `onPrepared` y cero `approve`; el error es "no enviado" (`NotSubmittedError`); la apuesta queda `prepared`, sin `providerRef`, y una apuesta posterior del usuario puede confirmarse.

### Mensaje (ticket CA "A previous wallet operation expired…")
**CA-6** Dado el caso de CA-5, Entonces el mensaje es exactamente "The transaction expired before it could be sent. Nothing was charged; you can try again." y no contiene "previous" ni "Retry payment". El texto "A previous wallet operation expired" no aparece en ningún camino del código (la app no puede saber si hubo una operación previa, así que no lo usa).

**CA-7** Errores que no son de vencimiento de blockhash.
- Dado que la preparación rechaza con un error sin "expired" (p. ej. "rate limited"), Entonces no se reintenta (una preparación) y el mensaje es "Could not prepare the operation: rate limited".
- Dado que la preparación rechaza con "The signer session expired before the code could be verified. A new code has been sent.", Entonces no se reintenta y el mensaje es "Could not prepare the operation: The signer session expired…".
- Dado que el blockhash del reintento no se puede obtener, Entonces el error es "no enviado" con el mensaje del fallo y no hay una tercera llamada.

**CA-8** Compras. Dado un pago de compra (`pay`) con Crossmint, Cuando la primera preparación vence y la segunda tiene éxito, Entonces el pago se completa con una sola llamada a `onPrepared` y un `approve`, igual que la apuesta.

### Suite live (ticket CA "`tests/live/plot-live.live.ts`…")
**CA-9** Dado el paso "viewer bets N PLOT on Sí", Cuando aparece `dialog[open] [role="alert"]` o `.phone-error[role="alert"]` (el error del panel, visible en Active y en My bets), Entonces el paso falla en ese momento (sin esperar al timeout) con `bet failed: <texto del alert>`, aunque la tarjeta también muestre la apuesta.

**CA-10** Dado el mismo paso, Entonces solo pasa cuando la opción "Sí" de la tarjeta del mercado muestra "you bet N PLOT"; una hoja cerrada con "Placing your bet…" no alcanza. Si en 180 s no hay ni apuesta ni error, falla con un mensaje que dice que la apuesta no se confirmó y no apareció ningún error.

**CA-11** Dado el paso de la apuesta, Cuando una respuesta de Crossmint a `…/transactions` (o sus sub-rutas) tiene status ≥ 400, Entonces el adjunto `bet-requests.txt` incluye una línea con el status y el cuerpo de la respuesta (una sola línea, hasta 500 caracteres).

### No regresión (ticket CA "Siguen pasando los tests existentes…")
**CA-12** Siguen pasando sin cambios en sus aserciones `tests/plot-managed-new-device.test.ts`, `tests/plot-managed-rollback.test.ts` y `tests/plot-crossmint-recovery.test.ts`, y el resto de `npm test`, `npm run typecheck` y `npm run lint`.

## Estados de error y vacíos
| Situación | Lo que ve el usuario |
|---|---|
| Código lento, reintento OK | Nada distinto a una apuesta normal (más lenta). |
| Dos vencimientos seguidos | Error del panel con el copy de CA-6 y su botón "Retry" existente (refresca). Balance sin cambios. |
| Código cancelado / error de sesión / otro error al preparar | Mensajes actuales (`Could not prepare the operation: …`, "You canceled…"). |
| Falla después de `onPrepared` | Camino actual de reconcile; sin cambios. |

Sin estados vacíos nuevos.

## UI y 360 px
No hay cambios de layout ni componentes nuevos: solo cambia un texto que ya se muestra en `ErrorState` (`div.phone-error[role=alert]`), que envuelve líneas. El copy nuevo (88 caracteres) tiene largo similar al anterior (74). No se agrega verificación a 360 px por eso; el estado de error no comunica nada solo con color (es texto).

## Fuera de alcance
- `src/cloud/plot/managed-intents.ts`, el TTL del intent (5 min), el contrato on-chain y `.github/workflows/`.
- `src/plot/managed-wallet.ts` (`ManagedIntentClient`/`ManagedPurchaseClient`): sin cambios; no se re-prepara el intent.
- Autenticar el signer antes de pedir el blockhash (APIs `protected` del SDK).
- Reintentos después de `onPrepared` y el manejo de `TRANSACTION_EXPIRED` en `approve`.
- Eventos de analytics nuevos (`failureCode` ya clasifica el caso final como `expired`).
- Rediseño del error del feed o de su botón "Retry".
- Correr la suite live en esta máquina: se valida con typecheck, lint y tests unitarios de su lógica; la confirmación en vivo queda para el primer run con dispositivo nuevo después del merge.
