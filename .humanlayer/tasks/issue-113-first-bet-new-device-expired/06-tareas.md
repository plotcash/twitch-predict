---
task: issue-113-first-bet-new-device-expired
type: tareas
sources: 04-spec-funcional.md, 05-spec-tecnica.md
---

# Tareas #113

Orden y paralelismo: **T1 ∥ T3** (archivos disjuntos) → **T2** (después de T1) ∥ **T4** (después de T3) → **T5**.

Prohibido en todas: tocar `src/plot/managed-wallet.ts`, `src/cloud/plot/managed-intents.ts`, el contrato on-chain, `.github/workflows/` y la UI. No correr `npm run test:live`.

| Tarea | Archivos | CA | Depende de |
|---|---|---|---|
| T1 | `src/plot/crossmint-wallet.ts`, `tests/plot-crossmint-wallet.test.ts` | CA-1 (test), CA-4, CA-5, CA-6, CA-7, CA-8 | — |
| T2 | `tests/plot-managed-new-device.test.ts` | CA-2, CA-3, CA-5 | T1 |
| T3 | `tests/live/bet-step.ts` (nuevo), `tests/plot-live-bet-step.test.ts` (nuevo) | CA-9, CA-10, CA-11 (lógica) | — |
| T4 | `tests/live/plot-live.live.ts` | CA-9, CA-10, CA-11 (cableado) | T3 |
| T5 | ninguno de código; descripción de la PR | CA-1 (evidencia), CA-12 | T1–T4 |

---

## T1 · Reintento único de la preparación en el adaptador de Crossmint
**Leer:** `04-spec-funcional.md` CA-1, CA-4…CA-8; `05-spec-tecnica.md` §2.1, §4, §5 (adaptador), §6.

**Archivos:** `src/plot/crossmint-wallet.ts`, `tests/plot-crossmint-wallet.test.ts`.

**Hacer:**
1. En `src/plot/crossmint-wallet.ts` agregar `EXPIRED_BEFORE_SEND`, `expiredBlockhash` y `notPrepared` a nivel de módulo y reescribir el comienzo de `send()` como en §2.1: `prepare(hash)` interno, primer intento con `blockhash`, un solo reintento con `options.blockhash` si `expiredBlockhash(error)`. Borrar el texto "A previous wallet operation expired…" y su comentario. No tocar el bloque de `approve`.
2. En `tests/plot-crossmint-wallet.test.ts` agregar estos tests (error de vencimiento = `new Error('The transaction expired before it could be submitted. Create a new transaction.')`):
   - `an expired prepare is retried once with a newly fetched blockhash`: `options.blockhash` devuelve hashes distintos y cuenta lecturas; `prefetch!()`, luego `executeInstructions`. El primer `sendTransaction` rechaza con vencimiento, el segundo devuelve `{transactionId:'tx-2'}`. Afirmar: 2 preparaciones, `recentBlockhash` distintos, el segundo igual al de la 2.ª lectura de `options.blockhash`, 2 lecturas en total, `onPrepared` llamado una vez con `'tx-2'`, 1 `approve`, resultado con el hash.
   - `nothing is prepared again once onPrepared has run`: (a) `approve` rechaza con `new Error('Transaction expired')` y `transaction()` devuelve `{status:'pending'}` → rechaza y hubo 1 preparación; (b) `onPrepared` rechaza → rechaza, 1 preparación, 0 `approve`.
   - `a second expiry is not retried and says the transaction expired before it was sent`: las dos preparaciones vencen → `NotSubmittedError` con mensaje exactamente `The transaction expired before it could be sent. Nothing was charged; you can try again.`, que no matchea `/previous|Retry payment/`; 2 preparaciones, 0 `onPrepared`, 0 `approve`.
   - `errors that are not a blockhash expiry are not retried`: `rate limited` → `Could not prepare the operation: rate limited`, 1 preparación; `The signer session expired before the code could be verified. A new code has been sent.` → mensaje que empieza con `Could not prepare the operation: The signer session expired`, 1 preparación; primera preparación vence y la 2.ª lectura de `options.blockhash` rechaza `rpc down` → `NotSubmittedError` `/rpc down/`, 1 preparación.
   - `a purchase payment whose prepare expires is retried the same way`: `pay({destination:treasury,amount:'1000'},{onPrepared})` con primera preparación vencida → resuelve, 2 preparaciones, 1 `onPrepared`, 1 `approve`.
   Importar `NotSubmittedError` de `../src/plot/managed-wallet.js`. Los tests existentes no se modifican.

**Verificación:**
```
npx tsx --test tests/plot-crossmint-wallet.test.ts tests/plot-managed-rollback.test.ts tests/plot-managed-new-device.test.ts
grep -rn "previous wallet operation" src   # sin resultados
npm run typecheck && npm run lint
```

## T2 · Integración: apuesta real con código de 60 s
**Leer:** `04-spec-funcional.md` CA-2, CA-3, CA-5; `05-spec-tecnica.md` §2.1 (efecto en `ManagedIntentClient`), §5 (integración), §6.

**Archivos:** `tests/plot-managed-new-device.test.ts` (solo agregar; no cambiar los tests existentes ni sus helpers compartidos).

**Hacer:** agregar un helper local `newDevice(sends)` que arme: `api` que registra `{path,headers}` y devuelve el intent `{id:'intent',instruction:{programId:program,accounts:[],data:'AQ=='},expiresAt:new Date(Date.now()+300_000).toISOString()}` o `{status:'confirmed'}` en `/submit`; `crossmintWallet` real sobre una wallet falsa cuyo `sendTransaction` decodifica y guarda el `recentBlockhash` y sigue un guion (`'expire'` → `offset+=60_000` y rechaza con el error de vencimiento; `'ok'` → `{transactionId:'tx-n'}`); `options.blockhash` con hashes distintos; `new ManagedIntentClient(memory(),api as never,'test',wallet,adapter,()=>{})`. Reloj falso según §5 con `try/finally`. Tests:
- `a first bet whose device code takes 60 s is confirmed without a retry from the user`: guion `['expire','ok']`; `start('key',request)` y `signAndSubmit()` → stage `confirmed`; 2 preparaciones con blockhash distinto; 1 `approve`; `providerRef` `'tx-2'`.
- `the automatic retry keeps the same intent and Idempotency-Key`: mismo guion; exactamente 1 POST a `/api/plot/v1/managed-intents` con header `Idempotency-Key: key`, exactamente 1 POST a `/api/plot/v1/managed-intents/intent/submit`.
- `two expiries in a row leave the bet prepared and the next try confirms it`: guion `['expire','expire','ok']`; el primer `signAndSubmit()` rechaza con `NotSubmittedError` `/expired before it could be sent/`, stage `prepared`, sin `providerRef`; el segundo `signAndSubmit()` → `confirmed`.

**Verificación:**
```
npx tsx --test tests/plot-managed-new-device.test.ts
npm run typecheck && npm run lint
```

## T3 · Helpers puros de la aserción live
**Leer:** `04-spec-funcional.md` CA-9, CA-10, CA-11; `05-spec-tecnica.md` §2.2, §5 (suite live), §6.

**Archivos:** `tests/live/bet-step.ts` (nuevo), `tests/plot-live-bet-step.test.ts` (nuevo).

**Hacer:**
1. Crear `tests/live/bet-step.ts` con `Probe`, `BetOutcome`, `BET_FAILURE`, `stakeLabel`, `betOutcome`, `assertPlaced`, `crossmintFailure` exactamente como en §2.2. Sin imports de runtime (nada de `@playwright/test`).
2. Crear `tests/plot-live-bet-step.test.ts` (`node:test` + `node:assert/strict`, import `./live/bet-step.js`) con `Probe` falsos:
   - `an error alert means the bet failed, even next to a stake`: failure count 1 con texto `"  Could not prepare the operation: x \n"`, placed count 1 → `'failed: Could not prepare the operation: x'`.
   - `the bet is placed only when the stake label is shown`: failure 0, placed 1 → `'placed'`; failure 0, placed 0 → `'waiting'`; `stakeLabel('1000')` → `'you bet 1,000 PLOT'`, `stakeLabel('50')` → `'you bet 50 PLOT'`.
   - `assertPlaced reports the alert text`: `assertPlaced('failed: boom',…)` lanza `/^bet failed: boom$/`; `assertPlaced('placed',…)` no lanza.
   - `a bet still waiting at the deadline fails with a clear message`: `assertPlaced('waiting','you bet 50 PLOT',180)` lanza un mensaje que contiene `180 s`, `you bet 50 PLOT` y `no error appeared`.
   - `a Crossmint transaction error keeps its status and body on one line`: URL `https://staging.crossmint.com/api/2025-06-09/wallets/x/transactions`, status 400, cuerpo con saltos de línea y 600 caracteres → empieza con `crossmint 400 `, sin `\n`, cuerpo ≤ 500 caracteres.
   - `other responses are ignored without reading the body`: status 200 en esa URL y status 500 en `https://plot.cash/api/plot/v1/managed-intents` → `null`, y el `body` falso nunca se llamó.

**Verificación:**
```
npx tsx --test tests/plot-live-bet-step.test.ts
npm run typecheck && npm run lint
```

## T4 · Cablear el paso de la apuesta en la suite live
**Leer:** `04-spec-funcional.md` CA-9, CA-10, CA-11; `05-spec-tecnica.md` §2.3, §4 (adjunto), §5 (suite live).

**Archivos:** `tests/live/plot-live.live.ts`.

**Hacer:**
1. Importar `BET_FAILURE`, `betOutcome`, `assertPlaced`, `stakeLabel`, `crossmintFailure` de `./bet-step.js`.
2. En el paso `` `viewer bets ${amount} PLOT on Sí` ``: reemplazar `failure` y el `expect(...).toPass({timeout:120_000})` por el bucle de §2.3 (180 s, intervalo 1 s, `assertPlaced` al final). `bet.marks.confirmed` se sigue registrando después.
3. En `timeline().track`, después de `rows.push(...)` agregar la línea de `crossmintFailure` de §2.3.
4. No cambiar otros pasos. No correr la suite live.

**Verificación:**
```
npm run typecheck && npm run lint
npx tsx --test tests/plot-live-bet-step.test.ts
```

## T5 · Verificación completa y evidencia en la PR
**Leer:** `04-spec-funcional.md` CA-1, CA-12; `05-spec-tecnica.md` §6, §7, §8.

**Archivos:** ninguno de código.

**Hacer:**
1. Correr la verificación completa de §7. Si algo de los tests existentes falla, corregir en la tarea dueña del archivo (T1–T4), nunca relajando aserciones existentes.
2. Confirmar con `git diff --stat main...HEAD` que no cambiaron `src/plot/managed-wallet.ts`, `src/cloud/plot/managed-intents.ts` ni `.github/workflows/`.
3. Descripción de la PR: pegar la tabla y la conclusión de §8, la tabla CA → test de §6, y la nota de que la suite live no se corrió acá (se valida con el primer run con dispositivo nuevo después del merge, que deja la respuesta de Crossmint en `bet-requests.txt`).

**Verificación:**
```
bash scripts/with-postgres.sh npm test
npm run typecheck && npm run lint
git diff --stat main...HEAD
```
