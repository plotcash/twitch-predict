---
task: issue-113-first-bet-new-device-expired
type: spec-tecnica
sources: 04-spec-funcional.md, 03-design-discussion-crossmint-new-device.md, 02-research-crossmint-new-device.md
---

# Spec técnica: reintento único de la preparación de Crossmint y aserción de la suite live

## 1. Archivos
| Archivo | Cambio |
|---|---|
| `src/plot/crossmint-wallet.ts` | Reintento único de `sendTransaction(prepareOnly)` ante vencimiento; copy nuevo; se borra el texto "A previous wallet operation expired…". |
| `tests/plot-crossmint-wallet.test.ts` | Tests unitarios del adaptador (CA-1, CA-4…CA-8). |
| `tests/plot-managed-new-device.test.ts` | Tests de integración `ManagedIntentClient` real + `crossmintWallet` real + wallet falsa (CA-2, CA-3, CA-5). Los tests existentes no se tocan. |
| `tests/live/bet-step.ts` (nuevo) | Helpers puros de la suite live: selector de fallo, estado de la apuesta, mensaje final y fila de error de Crossmint. Sin import de runtime de `@playwright/test`. |
| `tests/plot-live-bet-step.test.ts` (nuevo) | Tests unitarios de esos helpers con locators falsos (CA-9…CA-11). |
| `tests/live/plot-live.live.ts` | Paso "viewer bets…" usa los helpers; `timeline` guarda errores de Crossmint. |

No se tocan: `src/plot/managed-wallet.ts`, `src/cloud/plot/managed-intents.ts`, el contrato, `.github/workflows/`, la UI.

## 2. Interfaces
Sin cambios en tipos exportados. `crossmintWallet(wallet, {blockhash})`, `CrossmintSolanaWallet`, `ManagedWalletClient.executeInstructions/pay` y `NotSubmittedError` quedan iguales.

### 2.1 `src/plot/crossmint-wallet.ts` (internos del módulo)
```ts
const EXPIRED_BEFORE_SEND='The transaction expired before it could be sent. Nothing was charged; you can try again.';
/** Crossmint rejects a transaction whose blockhash expired, e.g. while the user typed the device code.
 *  Signer-session and JWT expiries mention "session" and are not fixed by a new blockhash. */
const expiredBlockhash=(error:unknown)=>error instanceof Error&&/expired/i.test(error.message)&&!/session/i.test(error.message);
const notPrepared=(error:unknown)=>new NotSubmittedError(expiredBlockhash(error)?EXPIRED_BEFORE_SEND
  :error instanceof Error&&error.message?`Could not prepare the operation: ${error.message}`:'Could not prepare the operation.');
```
Dentro de `crossmintWallet`, `send()` pasa a:
```ts
const send=async(instructions:TransactionInstruction[],onPrepared?:PreparedHook)=>{
  // Preparing never executes anything: any failure here is safely "not submitted".
  const prepare=async(hash:()=>Promise<string>)=>{
    const recentBlockhash=await hash().catch((error:unknown)=>{throw new NotSubmittedError(error instanceof Error&&error.message?error.message:'Could not prepare the operation.');});
    const message=new TransactionMessage({payerKey:owner,recentBlockhash,instructions}).compileToV0Message();
    return wallet.sendTransaction({serializedTransaction:bs58.encode(new VersionedTransaction(message).serialize()),options:{prepareOnly:true}});
  };
  const prepared=await prepare(blockhash).catch((error:unknown)=>{
    if(error instanceof NotSubmittedError)throw error;
    if(!expiredBlockhash(error))throw notPrepared(error);
    // A new device asks for a code before Crossmint creates the transaction, and the blockhash can expire
    // meanwhile. Nothing exists yet and the signer is ready now: one more try with a newly fetched blockhash.
    return prepare(options.blockhash).catch((retry:unknown)=>{throw retry instanceof NotSubmittedError?retry:notPrepared(retry);});
  });
  await onPrepared?.(prepared.transactionId);
  // …approve y fallbacks sin cambios…
};
```
Reglas (obligatorias):
- Un solo reintento por `send()`, y solo si el **primer** `sendTransaction` rechazó con `expiredBlockhash(error)`.
- El reintento usa `options.blockhash()` directamente (pedido nuevo), nunca `blockhash()` (que podría devolver el prefetch).
- Fallos al obtener el blockhash (primer intento o reintento) siguen siendo `NotSubmittedError` con el mensaje del fallo y nunca disparan otro intento.
- `onPrepared` y `approve` corren una sola vez, después de que exista una transacción. Nada después de `onPrepared` se reintenta (bloque `try/catch` de `approve` intacto).
- Seguir el estilo denso del archivo; sin dependencias nuevas.

Efecto en `ManagedIntentClient` (sin tocarlo): el reintento ocurre dentro de una sola llamada a `executeInstructions`, con el mismo intent, la misma `Idempotency-Key` y el mismo `idempotencyKey` `plot-intent-<id>`. `onPrepared` sigue aplicando `assertCurrent` y `assertInTime` (intent de 5 min; con 60 s de código queda margen de ~230 s). Un `NotSubmittedError` final deja el intent en `prepared` como hoy. `failureCode` (`src/ui/lib/analytics.ts`) sigue devolviendo `expired` para el copy nuevo.

### 2.2 `tests/live/bet-step.ts` (nuevo)
```ts
/** Structural subset of a Playwright Locator, so the unit tests can pass fakes. */
export type Probe={count():Promise<number>;first():{innerText():Promise<string>}};
export type BetOutcome='placed'|'waiting'|`failed: ${string}`;
/** An error in the bet sheet, or the panel error shown above the feed (Active and My bets). */
export const BET_FAILURE='dialog[open] [role="alert"], .phone-error[role="alert"]';
/** The stake label the card shows once the bet is confirmed, e.g. "you bet 1,000 PLOT". */
export const stakeLabel=(amount:string)=>`you bet ${Number(amount).toLocaleString('en-US')} PLOT`;
/** An error always wins: a visible alert means the bet failed even if the card also shows a stake. */
export async function betOutcome(failure:Probe,placed:Pick<Probe,'count'>):Promise<BetOutcome>;
/** Throws `bet failed: <alert>` or `bet not confirmed after <s> s: the card never showed "<label>" and no error appeared`. */
export function assertPlaced(outcome:BetOutcome,label:string,timeoutSeconds:number):void;
const CROSSMINT_TRANSACTIONS=/crossmint.*\/transactions(\/|$|\?)/;
/** For a Crossmint …/transactions response with status ≥ 400: `crossmint <status> <body>` on one line, body cut to 500 chars. Otherwise null; the body is read only then. */
export async function crossmintFailure(url:string,status:number,body:()=>Promise<string>):Promise<string|null>;
```
- `betOutcome`: si `failure.count()>0` → `failed: ${(await failure.first().innerText()).trim()}`; si no, `placed.count()>0` → `'placed'`; si no → `'waiting'`.
- `crossmintFailure`: colapsar espacios/saltos (`/\s+/g` → `' '`), `slice(0,500)`; si `body()` rechaza, usar `''`.

### 2.3 `tests/live/plot-live.live.ts`
Paso `viewer bets ${amount} PLOT on Sí`, después de "Confirm bet":
```ts
const failure=viewer.locator(BET_FAILURE),label=stakeLabel(amount);
const placed=card.getByRole('button',{name:/Sí/}).locator('.phone-outcome-stake',{hasText:label});
const deadline=Date.now()+180_000;let outcome=await betOutcome(failure,placed);
while(outcome==='waiting'&&Date.now()<deadline){await viewer.waitForTimeout(1000);outcome=await betOutcome(failure,placed);}
assertPlaced(outcome,label,180);
bet.marks.confirmed=Date.now()-bet.started;
```
Se elimina el `expect(...).toPass({timeout:120_000})` actual del paso. En `timeline().track`, después de armar la fila: `const failed=res?await crossmintFailure(url,res.status(),()=>res.text()):null;if(failed)rows.push(\`        ${failed}\`);`. El resto del archivo no cambia. El timeout global del test (10 min, `playwright.live.config.ts`) alcanza.

## 3. Datos y migraciones
Ninguno. Sin cambios de esquema, storage local (`plot.managed.intent.v1.*`) ni API. Rollback = revertir el commit; no hay estado nuevo que limpiar.

## 4. Seguridad y dinero
- Doble cobro: imposible por construcción. Antes de `onPrepared` no existe transacción en Crossmint (el código se pide antes del POST create-transaction, research §1), y el reintento solo ocurre ahí. Después de `onPrepared` no hay reintento (CA-4).
- Un solo reintento: no oculta fallos repetidos ni genera bucles contra Crossmint.
- El intent del server y su ventana on-chain no cambian; `assertInTime` sigue impidiendo aprobar fuera de la ventana.
- `bet-requests.txt` es un adjunto local de la suite live (no corre en CI). Solo se guarda el cuerpo de respuestas de error de Crossmint, nunca headers (JWT) ni cuerpos de requests.

## 5. Tests: patrón
- Adaptador: wallet falsa como `fake()` de `tests/plot-crossmint-wallet.test.ts`; contar llamadas a `sendTransaction`, `approve`, `onPrepared` y lecturas de `options.blockhash`; decodificar `recentBlockhash` con `VersionedTransaction.deserialize(bs58.decode(...))`. Error de vencimiento: `new Error('The transaction expired before it could be submitted. Create a new transaction.')` (texto del SDK).
- Integración: `ManagedIntentClient` real como en `tests/plot-managed-new-device.test.ts`, pero con un `api` propio que registra `(path, init.headers)` y devuelve `expiresAt: new Date(Date.now()+300_000)` (TTL real) y `{status:'confirmed'}` en `/submit`. Reloj falso: `const real=Date.now;let offset=0;Date.now=()=>real()+offset;` con `try/finally` que restaura `Date.now`; el primer `sendTransaction` hace `offset+=60_000` y rechaza con el error de vencimiento, así `onPrepared`/`assertInTime` corren con el reloj adelantado. `validate` = `()=>{}`. Llamar `client.start(...)` (dispara `prefetch`) y luego `signAndSubmit()`.
- Suite live: tests unitarios de `tests/live/bet-step.ts` con `Probe` falsos (`{count:async()=>n,first:()=>({innerText:async()=>'...'})}`). La espera real contra el navegador no se ejecuta en esta máquina: `npm run test:live` queda fuera; su cableado se verifica con `npm run typecheck` y `npm run lint`.

## 6. Tabla CA → test → tarea
| CA | Test (archivo › nombre) | Tarea |
|---|---|---|
| CA-1 | `tests/plot-crossmint-wallet.test.ts` › `an expired prepare is retried once with a newly fetched blockhash` + evidencia en la PR (§8) | T1, T5 |
| CA-2 | `tests/plot-managed-new-device.test.ts` › `a first bet whose device code takes 60 s is confirmed without a retry from the user` | T2 |
| CA-3 | `tests/plot-managed-new-device.test.ts` › `the automatic retry keeps the same intent and Idempotency-Key` | T2 |
| CA-4 | `tests/plot-crossmint-wallet.test.ts` › `nothing is prepared again once onPrepared has run` | T1 |
| CA-5 | `tests/plot-crossmint-wallet.test.ts` › `a second expiry is not retried and says the transaction expired before it was sent`; `tests/plot-managed-new-device.test.ts` › `two expiries in a row leave the bet prepared and the next try confirms it` | T1, T2 |
| CA-6 | `tests/plot-crossmint-wallet.test.ts` › `a second expiry is not retried and says the transaction expired before it was sent` (copy exacto, sin "previous"/"Retry payment") + `grep -rn "previous wallet operation" src` vacío | T1 |
| CA-7 | `tests/plot-crossmint-wallet.test.ts` › `errors that are not a blockhash expiry are not retried` | T1 |
| CA-8 | `tests/plot-crossmint-wallet.test.ts` › `a purchase payment whose prepare expires is retried the same way` | T1 |
| CA-9 | `tests/plot-live-bet-step.test.ts` › `an error alert means the bet failed, even next to a stake` y `assertPlaced reports the alert text`; cableado: typecheck + lint de `tests/live/plot-live.live.ts` | T3, T4 |
| CA-10 | `tests/plot-live-bet-step.test.ts` › `the bet is placed only when the stake label is shown` y `a bet still waiting at the deadline fails with a clear message`; cableado: typecheck + lint | T3, T4 |
| CA-11 | `tests/plot-live-bet-step.test.ts` › `a Crossmint transaction error keeps its status and body on one line` y `other responses are ignored without reading the body`; cableado: typecheck + lint | T3, T4 |
| CA-12 | `tests/plot-managed-new-device.test.ts`, `tests/plot-managed-rollback.test.ts`, `tests/plot-crossmint-recovery.test.ts` (existentes) + `npm test`, `npm run typecheck`, `npm run lint` | T5 |

Nota CA-9/10/11: el paso live en sí no se ejecuta acá (no corremos `test:live`). Lo que se prueba es la lógica de la aserción (helpers puros); que el paso los use se verifica por tipos y lint, y en el primer run live después del merge.

## 7. Verificación
- `npx tsx --test tests/plot-crossmint-wallet.test.ts tests/plot-managed-new-device.test.ts tests/plot-managed-rollback.test.ts tests/plot-live-bet-step.test.ts`
- `bash scripts/with-postgres.sh npm test` (incluye `tests/plot-crossmint-recovery.test.ts`, que es server-side)
- `npm run typecheck && npm run lint`

## 8. Evidencia para la PR (CA-1)
Copiar a la descripción de la PR:

| Hecho | Fuente | Tipo |
|---|---|---|
| El código se pide dentro de `sendTransaction(prepareOnly)` (`preAuthIfNeeded`), antes del POST create-transaction | `@crossmint/wallets-sdk` 1.25.1, `chunk-QEMWUDJ5.js` / `chunk-VSYFJ5SB.js` | Código del SDK |
| La app serializa la transacción con su `recentBlockhash` antes de llamar al SDK; el SDK no la modifica | `src/plot/crossmint-wallet.ts` `send()`; SDK sin referencias a "blockhash" | Código |
| Timeline run 2: intent 1.9 s → start-onboarding 6.9 s → complete-onboarding 66 s → create-transaction después | ticket #113 | Observado |
| Blockhash `confirmed` en devnet: válido a 20 s, vencido a 40 s (`lastValidBlockHeight` superado a ~37 s) | `.humanlayer/tasks/issue-113-first-bet-new-device-expired/devnet-blockhash-probe.log` | Medido |
| El SDK mapea `TRANSACTION_EXPIRED` de create-transaction a un error con "expired", que la app traducía como "A previous wallet operation expired…" | SDK `chunk-7LUOCEUJ.js`; `crossmint-wallet.ts:76` (antes) | Código |
| No es el intent: TTL 5 min; `takeFresh`/`assertInTime`/`expired_absent` no se disparan con 60 s y sus textos son otros | `src/plot/managed-wallet.ts`, `src/cloud/plot/managed-intents.ts` | Código |
| El reintento usa un blockhash distinto y pedido de nuevo | test `an expired prepare is retried once with a newly fetched blockhash` | Test |
| Respuesta cruda de Crossmint del run fallido | no capturada; la suite live ahora la adjunta en `bet-requests.txt`; se confirma en el primer run con dispositivo nuevo después del merge | Pendiente (decisión Q2 = A) |

Conclusión para la PR: vence el blockhash de la transacción que arma la app, mientras Crossmint espera el código; no el intent del server ni una transacción de Crossmint (que todavía no existía).

## Nota posterior al merge de `origin/main` (2026-12-05)
PR #112 entró a `main` con su propio manejo del código de Crossmint en el paso de la apuesta (toca "Send code", escribe el código desde `PLOT_LIVE_OTP_FILE` y espera hasta 5 min). Al mergear se conservó ese manejo dentro del bucle de §2.3: el plazo pasó de 180 s a **300 s** (`assertPlaced(outcome,label,300)`), y en cada vuelta en espera, si aparece "Confirm it's you", se llama a `answerCodePrompt`. El resto (error primero, éxito solo con "you bet N PLOT") no cambia.
