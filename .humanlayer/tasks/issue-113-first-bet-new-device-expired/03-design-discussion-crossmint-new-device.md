---
task: issue-113-first-bet-new-device-expired
type: design-discussion
repo: plotcash/twitch-predict
branch: agent/issue-113-first-bet-on-a-new-device-fails-if-the-c-1r0d
sha: d79c0b0
---

# Design discussion: primera apuesta en un dispositivo nuevo con código de Crossmint lento

## Summary of change request
En un dispositivo sin signer registrado, Crossmint pide un código por mail antes de crear la transacción. Si el usuario tarda unos 60 s, la apuesta falla con "A previous wallet operation expired… tap Retry payment", aunque no hubo ninguna operación previa y la apuesta del bet sheet no tiene botón "Retry payment". Queremos que la apuesta se complete sola si el código llega a tiempo, sin riesgo de cobrar dos veces, que el mensaje describa el caso real cuando no se pueda seguir, y que la suite live falle en el paso de la apuesta (no en el siguiente) cuando la hoja termina en error.

## Current State (UX)
1. El viewer toca "Sí", ingresa 50 PLOT y toca "Confirm bet". La hoja se cierra y la tarjeta muestra "Placing your bet: 50 PLOT on Sí…".
2. En ese momento la app ya armó la transacción, con un blockhash pedido junto con el intent.
3. Crossmint abre "Confirm it's you" → "Send code". El usuario lee el mail y escribe el código (~60 s).
4. Recién entonces Crossmint intenta crear la transacción. El blockhash tiene ~64 s y Crossmint responde con un error de vencimiento.
5. La app muestra arriba del feed un error ("A previous wallet operation expired. Nothing was sent: tap Retry payment.") con un botón "Retry" que solo refresca. El balance no cambia. El usuario tiene que volver a abrir la hoja y apostar de nuevo; esa vez no se pide código y anda.
6. La suite live da por buena la apuesta apenas se cierra la hoja: espera que no haya texto "Confirming your…", pero durante el código la tarjeta dice "Placing your bet…". Falla recién en "the bet appears in My bets" sin explicar por qué.

## Desired End State
- Con el código ingresado mientras Crossmint lo acepta, la apuesta se confirma sin intervención: la tarjeta pasa de "Placing…" a "Confirming…" y a "you bet 50 PLOT". Una sola apuesta, un solo cobro.
- Si aun así vence, el error dice que la transacción venció antes de enviarse y que no se cobró nada. Nunca habla de una "operación anterior" ni de "Retry payment".
- Lo mismo vale para la compra de PLOT con Crossmint, que usa el mismo camino de envío.
- La suite live falla en "viewer bets 50 PLOT on Sí" con el texto del error si aparece un `alert` en la hoja o el error de la pantalla (visible en Active y en My bets), y solo pasa cuando ve la apuesta confirmada.

## What we're not doing
- No tocamos `src/cloud/plot/managed-intents.ts`, el TTL del intent (5 min) ni el contrato.
- No reintentamos nada después de que `onPrepared` corrió: si Crossmint ya creó la transacción, el camino de reconcile sigue como está.
- No cambiamos el manejo de `approve` (un `TRANSACTION_EXPIRED` en la ejecución cae en el mensaje "could not be placed on-chain" ya existente). Fuera de alcance.
- No agregamos eventos de analytics nuevos. `failureCode` ya clasifica el caso final como `expired`.
- No rediseñamos el estado de error del feed ni su botón "Retry".
- No dependemos de APIs protegidas o no documentadas del SDK de Crossmint.

## Evidencia del vencimiento (para la PR)
| Hecho | Fuente | Tipo |
|---|---|---|
| El código se pide dentro de `sendTransaction(prepareOnly)`, antes del POST create-transaction | SDK 1.25.1, `preAuthIfNeeded` (research §1) | Documentado (código del SDK) |
| La transacción se serializa con su `recentBlockhash` antes de llamar al SDK, y el SDK no lo cambia | `crossmint-wallet.ts` `send()`; SDK sin referencias a "blockhash" (research §1, §3) | Documentado |
| Timeline del run 2: intent 1.9 s → start-onboarding 6.9 s → complete-onboarding 66 s → create-transaction después | ticket | Observado |
| Un blockhash de Solana vale 150 bloques (~60–90 s, "as quickly as one minute") | solana.com confirmation docs | Documentado |
| Ventana real de un blockhash `confirmed` en devnet (2026-12-05): válido a los 20 s (quedaban 69 bloques), **vencido a los 40 s** (`lastValidBlockHeight` superado en ~37 s, ~4 bloques/s). A los 64 s ya llevaba ~115 bloques vencido | `devnet-blockhash-probe.log` (`getLatestBlockhash`/`isBlockhashValid`, api.devnet.solana.com) | Medido |
| El SDK mapea `TRANSACTION_EXPIRED` de create-transaction a un error que contiene "expired" | SDK `chunk-7LUOCEUJ.js` (research §2) | Documentado |
| El intent no vence: TTL 5 min; `takeFresh`/`assertInTime`/`expired_absent` no se disparan con 60 s y sus textos son otros | research §4 | Documentado |
| Respuesta cruda de Crossmint del run que falló | no capturada | **Falta** (ver Q2) |

Conclusión: vence el blockhash de la transacción que arma la app, no el intent ni una transacción de Crossmint (que todavía no existía). Es inferido por camino de código, no por una respuesta registrada.

## Proposed End State Architecture

### Adaptador de Crossmint (`src/plot/crossmint-wallet.ts`): un reintento antes de `onPrepared`
```mermaid
sequenceDiagram
 participant Ad as crossmintWallet.send
 participant SDK as Crossmint SDK
 Ad->>Ad: blockhash() (prefetch < 20 s o fetch)
 Ad->>SDK: sendTransaction(tx1, prepareOnly)
 SDK->>SDK: OTP (~60 s), signer queda ready
 SDK-->>Ad: error "...expired..."
 Note over Ad: no existe transacción en Crossmint,<br/>onPrepared no corrió
 Ad->>Ad: options.blockhash() (siempre fetch nuevo)
 Ad->>SDK: sendTransaction(tx2, prepareOnly)  (sin OTP)
 SDK-->>Ad: transactionId
 Ad->>Ad: onPrepared(transactionId)  (assertCurrent + assertInTime)
 Ad->>SDK: approve
```

```diff
 const send=async(instructions,onPrepared)=>{
-  const recentBlockhash=await blockhash()...
-  const message=...compileToV0Message();
-  const prepared=await wallet.sendTransaction(...).catch(error=>{ if(/expired/i) throw 'A previous wallet operation expired…'; ... });
+  // Preparing never executes anything, so one retry with a fresh blockhash is safe here.
+  const prepare=(hash:()=>Promise<string>)=>hash().catch(notSubmitted).then(recentBlockhash=>wallet.sendTransaction({serializedTransaction:compile(instructions,recentBlockhash),options:{prepareOnly:true}}));
+  const prepared=await prepare(blockhash)
+    .catch(error=>{ if(!blockhashExpired(error)) throw translate(error); return prepare(options.blockhash).catch(e=>{throw translate(e);}); });
   await onPrepared?.(prepared.transactionId);
   ...approve sin cambios
 };
```

Reglas (decididas, ver abajo):
- Como máximo un reintento por `send()`, solo si la primera llamada a `sendTransaction` rechazó con un error de vencimiento (`/expired/i` y no `/session/i`).
- El reintento siempre pide un blockhash nuevo (`options.blockhash()`), nunca el prefetch.
- Todo ocurre dentro de una sola llamada a `executeInstructions`/`pay`: mismo intent, misma `Idempotency-Key`, mismo `idempotencyKey` `plot-intent-<id>`. `onPrepared` corre una sola vez, después de que exista una transacción, y sigue aplicando `assertCurrent` y `assertInTime`.
- Errores finales siguen siendo `NotSubmittedError` (el intent vuelve a `prepared`, como hoy).

### `ManagedIntentClient` / `ManagedPurchaseClient`
Sin cambios. El intent dura 5 min y `assertInTime` en `onPrepared` ya impide aprobar fuera de la ventana. No hace falta re-preparar.

### Copy
| Caso | Antes | Después |
|---|---|---|
| `sendTransaction` vence dos veces | "A previous wallet operation expired. Nothing was sent: tap Retry payment." | "The transaction expired before it could be sent. Nothing was charged; you can try again." |
| Otros errores de preparación | "Could not prepare the operation: …" | sin cambios |

### Suite live (`tests/live/plot-live.live.ts`)
- Éxito positivo: el botón "Sí" de la tarjeta muestra `you bet 50 PLOT` (texto de `.phone-outcome-stake`).
- Falla: en cada iteración, antes de mirar el éxito, si existe `dialog[open] [role="alert"]` o `.phone-error[role="alert"]` (el error del panel, visible tanto en Active como en My bets) → `throw new Error('bet failed: <texto>')`. Ese error no se reintenta: se corta el `toPass` (usar un flag/`expect.poll` que devuelva el estado y fallar fuera, para que `toPass` no lo trague hasta el timeout).
- Timeout del paso: 180 s (código manual ~60 s + confirmación).
- `timeline` también guarda status y cuerpo de las respuestas 4xx/5xx de Crossmint `…/transactions` para que un run con dispositivo nuevo deje la respuesta cruda como adjunto.

## Decisiones tomadas
| Decisión | Motivo |
|---|---|
| El reintento vive en el adaptador, no en `ManagedIntentClient` | Solo el adaptador sabe que `sendTransaction(prepareOnly)` falló antes de crear nada; el ticket le asigna ese módulo y la máquina de estados del intent no cambia. |
| Disparador `/expired/i` excepto `/session/i` | Coincide con la constante del SDK y con el texto observado. Excluye "signer session expired" y "session … has expired" (JWT), donde otro intento no ayuda o vuelve a pedir el código. |
| Un solo reintento | Tras el OTP el signer queda `ready`; el segundo intento tarda segundos. Si vuelve a vencer, la causa es otra y no conviene ocultarla con más intentos. |
| No medir la edad del blockhash como condición | La app no sabe antes de llamar si habrá OTP, y después del fallo la edad no agrega nada al error explícito de vencimiento. Queda como dato de evidencia. |
| Se aplica también a `pay()` (compras) | Comparten `send()`; la seguridad es la misma (nada existe antes de `onPrepared`) y `assertInTime` sigue protegiendo el vencimiento de la cotización. |
| Copy neutro sin "previous" ni "Retry payment" | El SDK no tiene ningún texto de operación previa, y el bet sheet no tiene ese botón. "Nothing was charged; you can try again" sigue el patrón de `unsentMessage`. |
| Sin eventos de analytics nuevos | `failureCode` ya devuelve `expired` para el caso final; el reintento exitoso no es una falla. |
| Positivo de la suite = "you bet N PLOT" en la tarjeta | Es lo que ve el usuario tras confirmar y existe en el feed sin cambiar de tab; el paso siguiente sigue validando My bets. |
| Tests: unitario en `tests/plot-crossmint-wallet.test.ts` (fake que tarda ≥ 60 s con `later` y rechaza "expired" la primera vez) e integración en `tests/plot-managed-new-device.test.ts` (intent real + `crossmintWallet` + fake, intent con `expiresAt` +300 s) | Reutiliza los fakes y `later()` existentes; cubre una sola llamada a `onPrepared`/`approve` y blockhash distinto en el segundo intento. |

## Design Questions

### Q1 · Cómo evitar que el blockhash venza durante el código
Contexto: el SDK pide el código dentro de `sendTransaction`, después de recibir la transacción ya armada.

- **A. Reintentar una vez con blockhash nuevo si `sendTransaction(prepareOnly)` vence** (diagrama de arriba). Usa solo el contrato público que ya usamos. Costo: una llamada a create-transaction que falla en cada primera apuesta lenta en un dispositivo nuevo.
- **B. Autenticar el signer antes de pedir el blockhash.** No hay método público: `preAuthIfNeeded` es `protected`, y `needsRecovery()/recover()` no está documentado que cubra el OTP de un signer email. Habría que llamar a internals (`wallet.signer.ensureAuthenticated`) que pueden cambiar en cualquier versión del SDK; si cambian, se rompe el login de dispositivos nuevos.
- **C. A + B**: B como camino rápido y A como red de seguridad. Más código y la misma dependencia de internals.

**Recommendation: A.** Es la solución más chica, no depende de APIs privadas y es segura porque antes de `onPrepared` no existe ninguna transacción. Trade-off: un fallo silencioso extra en create-transaction (sin efecto para el usuario).

### Q2 · Evidencia del vencimiento antes de mergear
Contexto: el CA pide identificar qué vence "con evidencia en la PR". No tenemos la respuesta cruda de Crossmint del run que falló, y reproducirlo requiere un perfil de viewer sin dispositivo y una persona que tarde ≥ 60 s en ingresar el código (el live corre contra plot.cash, así que el fix solo se valida en vivo después del merge).

- **A. Mergear con evidencia inferida**: camino de código del SDK + ventana medida en devnet + timeline del ticket + tests unitarios; la suite live pasa a guardar la respuesta cruda de Crossmint, y el primer run con dispositivo nuevo después del merge la confirma. Si muestra otro código, se reabre.
- **B. Reproducir antes de mergear**: correr la suite live contra producción con un perfil nuevo y esperar ≥ 60 s en el código, capturando la respuesta de create-transaction (solo con el cambio de `timeline`), y adjuntarla a la PR.
- **C. A, y además B en paralelo** si hay un perfil nuevo disponible, sin bloquear el merge.

**Recommendation: C (A como requisito, B si se puede sin bloquear).** El fix es inocuo si la causa fuera otra (un reintento antes de que exista nada), así que no hace falta frenar el merge. Trade-off: podríamos mergear sin haber visto `TRANSACTION_EXPIRED` en la respuesta real; el riesgo es que el bug siga, no que se cobre dos veces.

## Resolved Design Questions

### Q1 · Cómo evitar que el blockhash venza durante el código → **A. Reintento único**
Decidido por el dueño (2026-12-05). Si `sendTransaction(prepareOnly)` rechaza con un error de vencimiento, el adaptador rearma la transacción con un blockhash nuevo (`options.blockhash()`, nunca el prefetch) y llama una sola vez más, antes de `onPrepared`. Solo API pública; seguro porque antes de `onPrepared` no existe transacción. Descartadas: B (autenticar antes, depende de internals `protected` del SDK) y C (A+B, misma dependencia).

### Q2 · Evidencia del vencimiento antes de mergear → **A. Inferida + live luego**
Decidido por el dueño (2026-12-05). La PR lleva la evidencia de código del SDK, la medición en devnet (`devnet-blockhash-probe.log`: vencido a los ~37 s), el timeline del ticket y los tests unitarios. La suite live adjunta el status y cuerpo de las respuestas de error de Crossmint `…/transactions`, y el primer run con dispositivo nuevo después del merge lo confirma. Descartada: B (reproducir antes en plot.cash; requiere un perfil sin dispositivo y bloquea el merge).

## Patterns to follow

Clasificar fallos de preparación como "no enviado" (actual, `crossmint-wallet.ts`):
```ts
// Preparing never executes anything: any failure here is safely "not submitted".
const recentBlockhash=await blockhash().catch((error:unknown)=>{throw new NotSubmittedError(...);});
```
Propuesto: mismo principio, extendido al reintento.
```ts
const expiredBlockhash=(error:unknown)=>error instanceof Error&&/expired/i.test(error.message)&&!/session/i.test(error.message);
const notPrepared=(error:unknown)=>new NotSubmittedError(expiredBlockhash(error)
  ?'The transaction expired before it could be sent. Nothing was charged; you can try again.'
  :error instanceof Error&&error.message?`Could not prepare the operation: ${error.message}`:'Could not prepare the operation.');
const prepared=await prepare(blockhash).catch(error=>{
  if(!expiredBlockhash(error))throw notPrepared(error);
  // Nothing exists in Crossmint yet and the signer is ready now: one more try with a fresh blockhash.
  return prepare(options.blockhash).catch(retry=>{throw notPrepared(retry);});
});
```

Test con demora (actual, `tests/plot-managed-new-device.test.ts`):
```ts
async function later<T>(ms:number,work:()=>Promise<T>){const real=Date.now;Date.now=()=>real()+ms;try{return await work();}finally{Date.now=real;}}
```
Propuesto: fake `CrossmintSolanaWallet` cuyo primer `sendTransaction` corre dentro de `later(60_000, …)` y rechaza `new Error('The transaction expired before it could be submitted. Create a new transaction.')`; el segundo devuelve `{transactionId:'tx'}`. Afirmar: dos `sendTransaction` con blockhash distinto, un `onPrepared`, un `approve`, intent `confirmed`.

Suite live (actual):
```ts
await expect(async()=>{
 if(await failure.count())throw new Error(`bet failed: ${await failure.first().innerText()}`);
 await expect(viewer.locator('dialog[open]')).toHaveCount(0);
 await expect(viewer.getByText(/^Confirming your (last transaction|bet)/)).toHaveCount(0);
}).toPass({timeout:120_000});
```
Propuesto:
```ts
const failure=viewer.locator('dialog[open] [role="alert"], .phone-error[role="alert"]');
const placed=card.getByText(`you bet ${amount} PLOT`);
const outcome=async()=>await failure.count()?`failed: ${await failure.first().innerText()}`:await placed.count()?'placed':'waiting';
await expect.poll(outcome,{timeout:180_000,intervals:[1000]}).not.toBe('waiting');
const result=await outcome();
if(result!=='placed')throw new Error(`bet ${result}`);
```
