---
task: issue-110-byte-usdc-adapter
type: tareas
specs: 04-spec-funcional.md, 05-spec-tecnica.md
---

# Tareas · Adapter Byte USDC (issue #110)

## Reglas para todas las tareas

- Leé solo las secciones citadas de `04-spec-funcional.md` (F§) y `05-spec-tecnica.md` (T§).
- Tests con `node:test` y `node:assert/strict`. Los que usan Postgres usan `sqlOptions` y `withDatabase` de `tests/fixtures/database.ts`.
- Sin red externa en tests: Byte y RPC se simulan con `tests/fixtures/byte-transport.ts` (T1) o con stubs locales.
- Prohibido tocar `src/ui/components/optimistic-incentive.tsx`, el cableado de incentivos, `.github/workflows/`, `migrations/` y `scripts/e2e-server.ts`.
- Nunca escribir una key real. En tests la key es `byte-test-only`.
- Cada tarea termina con su comando de verificación en verde, más `npm run typecheck` y `npx eslint <archivos tocados> --no-warn-ignored`.
- Commit por tarea: `T<n>: <resumen>`.

## Orden y paralelismo

```text
T1 ─┬─ T3 ─┬─ T4
T2 ─┘      └─ T5 ─ T6 ─ T7 ─ T8 ─ T9
T1 ─ T10 ─ T11 ─ T12
T1+T2 ─ T14          T13 (en cualquier momento)          T15 (al final)
```

Pueden correr en paralelo porque no comparten archivos:
- {T1, T2, T13};
- después de T1 y T2: {T3, T10, T14, T13};
- después de T3: {T4, T5} y la rama T10–T12.

T5–T9 son secuenciales porque comparten `src/markets/byte-provider.ts` y `src/cloud/provider-router.ts`. T10–T12 son secuenciales porque comparten `src/plot/client-controller.ts` y el panel.

---

## T1 · Programa Byte y transporte de prueba
- **CA:** CA-9 (layout), CA-11 (validador), CA-24.
- **Specs:** T§2.1, T§7. Research §7 (PlaceBetToken) y §9 (ClaimToken).
- **Archivos:**
  - `src/markets/byte/program.ts` (nuevo, sin imports `node:*`; `Buffer` de `'buffer'`);
  - `tests/fixtures/byte-transport.ts` (nuevo);
  - `tests/byte-program.test.ts` (nuevo).
- **Hacer:**
  - Constantes, `associatedTokenAddress`, `betAddress`, `buildPlaceBetToken`, `decodePlaceBetToken`, `validateBytePlaceBet`, `buildClaimToken` y `createAtaIdempotent`, exactamente como en T§2.1.
  - El fixture `byteFixture()` con `fetch` y `connection` falsos, y `swigExecution()`, como en T§7. Para firmar en los tests: `Keypair` real y `Transaction.sign`.
- **Tests:**
  1. La data mide 33 B y empieza con `9f8dd94084a55f84`. Las 9 cuentas van en orden, con los flags de T§2.1. El PDA `bet` coincide con el derivado a mano y el ATA de un owner fuera de la curva se deriva bien.
  2. `validateBytePlaceBet` acepta la instrucción buena y rechaza, en casos separados: otro programa, otro mint, otro token program, cuentas permutadas, ATA del bettor ajeno, PDA con otro nonce, `market` distinto de `marketAccount`, otra opción, otro monto, firmante extra y discriminador alterado.
  3. `buildClaimToken` respeta el orden de cuentas de research §9 y su data es solo el discriminador.
  4. `connection.sendRawTransaction` del fixture acepta una apuesta firmada válida y rechaza: firma inválida, otro programa, PDA mal derivado, otro mint, monto `<100000`, monto `>maxBet` y pozo excedido.
- **Verificación:** `npx tsx --test tests/byte-program.test.ts`
- **Depende de:** nada.

## T2 · Cliente de la API partner
- **CA:** CA-10 (config fijada), CA-27.
- **Specs:** T§2.2. Patrón `git show 8e947a0:src/byte.ts` (request, errores, base URL).
- **Archivos:** `src/markets/byte/partner-client.ts` (nuevo), `tests/byte-partner-client.test.ts` (nuevo, con `fetch` stub inline).
- **Tests:**
  1. `create` manda `Authorization: Bearer byte-test-only`, `Idempotency-Key`, `currency:'usdc'` y `redirect:'error'`.
  2. Un timeout (abort), un 500, un error de red o un JSON inválido dan `ByteError kind 'ambiguous'`.
  3. Un 401, 403, 404, 409 o 429 dan `kind 'rejected'` con su status.
  4. El mensaje nunca contiene el cuerpo upstream ni `byte-test-only`. Se espía `console.error` y `console.log` y tampoco aparece.
  5. `config()` cachea 60 s (con `now` inyectado). Con otro programa, mint, token program o decimales lanza `kind 'mismatch'` y status 503.
  6. Los montos llegan como `bigint` desde number o string.
  7. `BYTE_BASE_URL` con `http://example.com` o con credenciales se rechaza.
  8. `chainSync` nunca lanza.
- **Verificación:** `npx tsx --test tests/byte-partner-client.test.ts`
- **Depende de:** nada.

## T3 · Lifecycle: crear, leer, resolver, anular
- **CA:** CA-3, CA-5, CA-6, CA-8, CA-16, CA-17, CA-20 (lock).
- **Specs:** F§2.2, F§2.5. T§2.3. `src/cloud/plot/twitch.ts` (`claim`, `send`, `reconcileTwitchMarket`).
- **Archivos:**
  - `src/markets/byte/lifecycle.ts` (nuevo);
  - `src/analytics/events.ts` (sumar `market_create_ambiguous:MarketFact`);
  - `tests/byte-lifecycle.test.ts` (nuevo).
- **Tests** (Postgres; inserta filas `plot_twitch_markets` con `provider_id='byte-usdc-devnet'`, título y `outcome_labels`; maneja el tiempo con `now` y con `UPDATE plot_chain_commands SET sent_at=now()-interval '121 seconds'`):
  1. `reconcileTwitchMarket` con `byteLifecycle` hace un `POST` USDC con las etiquetas en orden y guarda el `pm_…` en `provider_market_id` y como firma.
  2. Con `failNext.create='timeout'`:
     - la firma queda `ambiguous:…` y se alerta una vez;
     - después de 121 s no hay un segundo `POST` (`state.calls`);
     - pasado cierre+60 s, el resultado es `settled` / `never_created`.
  3. `wrong-currency` y `wrong-owner` dejan `provider_market_id` en NULL y la firma `rejected:pm_…`, no reenvían y emiten la alerta `create_mismatch`.
  4. Con un 409 al crear, a los 121 s hay un segundo `POST` y no antes.
  5. Con `windowSecs` fuera de rango no hay `POST`.
  6. `read`:
     - open antes de `closeMs` → open;
     - open después de `closeMs` → locked;
     - resolved → winner mapeado;
     - invalid → canceled;
     - `pool` y `sides` correctos.
  7. Después de `closeMs`, con el mercado resuelto en Plot, envía `/resolve {winner:index}` una vez. Un 409 alerta `resolve_conflict`.
  8. Hay cancel (`/invalidate`) en cuatro casos: fase canceled, vacío al cierre, un solo lado en locked y timeout.
  9. `lock` no genera llamadas a Byte.
- **Verificación:** `bash scripts/with-postgres.sh npx tsx --test tests/byte-lifecycle.test.ts`
- **Depende de:** T1, T2.

## T4 · Herramienta de operador para creaciones ambiguas
- **CA:** CA-7.
- **Specs:** F§2.2 (último punto), T§2.4.
- **Archivos:** `src/markets/byte/ambiguous.ts` (nuevo), `scripts/byte-ambiguous.ts` (nuevo, CLI fino), `tests/byte-ambiguous.test.ts` (nuevo).
- **Tests** (Postgres + fixture):
  1. `associate` rechaza: comando no ambiguo, `pm` mal formado, `pm` no USDC, opciones distintas, owner incorrecto y `pm` ya asociado a otro mercado (`pm already linked`).
  2. Si se acepta, escribe `provider_market_id` y la firma, y el siguiente `reconcileTwitchMarket` lee el mercado.
  3. `absent` borra el marcador. Exactamente un ciclo posterior hace un `POST`, y si vuelve a ser ambiguo queda marcado otra vez.
  4. La salida del CLI no contiene la key: se invoca la función `main` exportada con un env falso.
- **Verificación:** `bash scripts/with-postgres.sh npx tsx --test tests/byte-ambiguous.test.ts`
- **Depende de:** T3. **Paralelizable con:** T5.

## T5 · Provider Byte: config, lectura, cuenta y entrega observada
- **CA:** CA-18 (servidor), CA-28 (`readMarkets`).
- **Specs:** F§2.5. T§2.5 (config, `marketView`, `account`, `paymentBalance`, `blockhash`, `close`). T§3 (filas `provider.ts`, `read.ts`, `runtime.ts`).
- **Archivos:**
  - `src/markets/byte-provider.ts` (nuevo; `invoke` responde 404 a todo por ahora);
  - `src/markets/provider.ts` (`venue?` en `MarketView` y `'intent.broadcast'` en `ProviderAction`);
  - `src/markets/read.ts`;
  - `src/cloud/plot/runtime.ts` (devolver `rentFunding`, `managedRecovery`, `sponsor`, `genesis`);
  - `tests/byte-provider-account.test.ts` (nuevo).
- **Tests** (Postgres; sponsor pool = `database.pool` tras `initializeManagedIntents`):
  1. `createByteUsdcProvider` con génesis no devnet lanza, y construir no llama a `fetch`.
  2. `marketView` da `venue` con min, max, pool y `account`, `bps` 0 y `chainStatus` mapeado.
  3. `account` con intenciones `confirmed` insertadas (data de `buildPlaceBetToken`) da `stake` sumado, `sequence` = cantidad y `optionId` correcto. Una intención `submitted` da `readStatus 'confirming'`.
  4. Los estados de entrega de F§2.5 (`payout`/`claimed`) salen de cerrar cuentas `bet` y de registrar el delta USDC en el fixture: ganado pendiente, ganado pagado, perdido, anulado pendiente y anulado devuelto.
  5. `readMarkets` con una fila de proveedor no registrado devuelve el mercado sin cadena en lugar de lanzar.
  6. `readMarkets` con un Byte caído (fetch que lanza) lista el mercado sin cadena.
- **Verificación:**
  - `bash scripts/with-postgres.sh npx tsx --test tests/byte-provider-account.test.ts tests/market-provider-funding.test.ts`
  - `npx tsx --test tests/plot-cloud-config.test.ts`
- **Depende de:** T3.

## T6 · Apuesta USDC en el servidor (intenciones, verificación, broadcast, rutas)
- **CA:** CA-9, CA-10, CA-12, CA-14 (servidor), CA-20 (prepare en locked).
- **Specs:** F§2.3. T§2.5 (`invoke`, `buildBytePlaceBet`, `ManagedIntents` con `rentScope`). T§3 (filas `managed-intents.ts`, `provider-router.ts`). T§6.
- **Archivos:**
  - `src/cloud/plot/managed-intents.ts` (`rentScope` opcional; el comportamiento por defecto no cambia);
  - `src/markets/byte/bet-builder.ts` (nuevo: `buildBytePlaceBet`);
  - `src/markets/byte-provider.ts` (`invoke` de `intent.*`);
  - `src/cloud/provider-router.ts` (solo las rutas `/providers/:providerId/managed-intents…` y el target por `providerId`);
  - `tests/byte-bet-intents.test.ts` (nuevo).
- **Tests** (Postgres + fixture, a través de `cloudApp(db,env,new MarketProviders(plotFixture,[byte]))` como en `tests/market-provider-funding.test.ts`):
  1. `POST /api/plot/v1/providers/byte-usdc-devnet/managed-intents` devuelve una instrucción que `decodePlaceBetToken` acepta, con la `market` de Byte y el nonce = `sequence`.
  2. Rechazos con su status y código:
     - `<0,1 USDC` → 422 `below_min`;
     - `>maxBet` → 422 `above_max`;
     - pozo excedido → 422 `pool_full`;
     - config contradictoria → 503 `Byte bets are paused.`;
     - config ilegible → 503;
     - mercado `locked` o a menos de 15 s del cierre → 409 `market_closed`;
     - otra opción ya apostada → 409;
     - nonce usado → 409 `stale_sequence`;
     - streamer → 403;
     - wallet ajena → 403.
  3. Una recarga de rent por nonce: dos apuestas en el mismo mercado generan dos grants (`plot_managed_rent_grants`).
  4. `/submit` acepta una tx top-level y una tx Swig (`swigExecution`) con la instrucción exacta. Rechaza: tx con `meta.err`, fuera de la ventana y con otra data. Si confirma, llama a `chain-sync`.
  5. `/broadcast` acepta bytes firmados por la wallet con solo esa instrucción y rechaza: fee payer distinto, instrucción extra, data alterada e intención vencida.
  6. Regresión: las rutas PLOT `/managed-intents` siguen yendo a PLOT.
- **Verificación:** `bash scripts/with-postgres.sh npx tsx --test tests/byte-bet-intents.test.ts tests/plot-managed-actions.test.ts tests/plot-managed-warm.test.ts tests/market-provider-funding.test.ts`
- **Depende de:** T5.

## T7 · Recarga por intención (`fundingTarget`)
- **CA:** CA-21 y CA-22 (servidor).
- **Specs:** F§2.4. T§2.5 (`fundingTarget`). `src/markets/funding.ts` (no cambia).
- **Archivos:** `src/markets/byte-provider.ts`, `tests/byte-funding.test.ts` (nuevo).
- **Tests** (Postgres; PLOT fixture con `topUpUsdc` espía):
  1. Una intención Byte `prepared` → `/markets/:b/:p/actions/:id/onramp` devuelve la orden con `requiredUnits`=monto. Un segundo pedido devuelve la misma orden y `topUpUsdc` se llama una sola vez.
  2. Rechazos:
     - intención de otro usuario → 404;
     - vencida → 409;
     - de otro mercado → 404 o 409;
     - de otro programa → 422;
     - mercado cerrado → 409.
  3. Si `topUpUsdc` lanza `EnoughUsdcError`, responde 409 `enough_usdc` y libera la reserva.
- **Verificación:** `bash scripts/with-postgres.sh npx tsx --test tests/byte-funding.test.ts tests/market-provider-funding.test.ts`
- **Depende de:** T6.

## T8 · Cobro de respaldo (`payOut` con ClaimToken)
- **CA:** CA-19.
- **Specs:** F§2.5 (último punto). T§2.6. `payFinishedMarkets` en `src/cloud/plot/twitch.ts`.
- **Archivos:**
  - `src/markets/byte/payout.ts` (nuevo);
  - `src/markets/byte/lifecycle.ts` (usar `deps.payout`);
  - `src/markets/byte-provider.ts` (cablear `bytePayout` con `runtime.sponsor`);
  - `tests/byte-payout.test.ts` (nuevo).
- **Tests:**
  1. Liquidado hace menos de 10 min, con 2 `bet` abiertas → devuelve 2 sin enviar tx.
  2. Pasados 10 min → el fixture recibe `CreateIdempotent` + `ClaimToken` con fee payer sponsor, validados. Las `bet` se cierran y devuelve 0.
  3. `single:true` envía una por tx.
  4. Sin `bet` abiertas → 0 y `payFinishedMarkets` marca `payouts_settled_at`.
  5. Si falla una tx, las demás igual se envían.
- **Verificación:** `bash scripts/with-postgres.sh npx tsx --test tests/byte-payout.test.ts tests/byte-lifecycle.test.ts`
- **Depende de:** T7, porque comparte `byte-provider.ts`.

## T9 · Fábrica, defaults del router y escenario mixto
- **CA:** CA-1, CA-2, CA-4, CA-23, CA-28.
- **Specs:** F§2.1, F§2.6. T§3.1. T§3 (fila `provider-router.ts` punto 1).
- **Archivos:**
  - `src/markets/factory.ts` (4.º parámetro opcional `deps` para inyectar el runtime);
  - `src/cloud/provider-router.ts` (`/config`, `/packages`, `/account` por defecto = `providers.plot??current`);
  - `tests/byte-factory.test.ts` (nuevo);
  - `tests/byte-mixed.test.ts` (nuevo).
- **Tests:**
  1. Sin variable → `current.config.id==='solana-devnet'`.
  2. Byte con key → current es Byte y `get('solana-devnet')` existe.
  3. Byte sin key → lanza y el mensaje no contiene la key.
  4. Génesis localnet + Byte → lanza. Génesis localnet + default con key → Byte no se registra.
  5. Valor `foo` → `Unknown PLOT_MARKET_PROVIDER`.
  6. Default PLOT + key → `get('byte-usdc-devnet')` existe.
  7. Con Byte como current, `GET /config` devuelve la config PLOT.
  8. Byte caído: `/markets` 200 con PLOT completo, la acción Byte responde 503 y `reconcileTwitchMarkets` procesa el mercado PLOT y relanza el primer error.
  9. Mixto (Postgres): mercado PLOT con posición y Byte como current.
     - Manual (`/api/plot/manage/create`), `POST /api/plot/v1/markets` y `registerOperatorMarket` registran `byte-usdc-devnet`.
     - El mercado PLOT avanza con el lifecycle PLOT (fixture espía) hasta resolver y pagar.
     - `/account?providerId=` devuelve cada posición con su proveedor.
- **Verificación:** `bash scripts/with-postgres.sh npx tsx --test tests/byte-factory.test.ts tests/byte-mixed.test.ts tests/plot-streamer-cloud.test.ts tests/lol-creation.test.ts`
- **Depende de:** T6 (comparte router) y T8.

## T10 · Cliente: carriles por proveedor
- **CA:** CA-11, CA-13 (lógica), CA-15.
- **Specs:** F§2.3. T§3 (filas `plot-read-client.ts`, `plot-account-client.ts`, `managed-wallet.ts`). T§4 (sin Phantom).
- **Archivos:**
  - `src/plot/plot-read-client.ts`;
  - `src/plot/plot-account-client.ts`;
  - `src/plot/managed-wallet.ts` (parámetro `path`);
  - `src/plot/client-controller.ts`;
  - `tests/byte-client.test.ts` (nuevo).
- **Tests** (fetch falso, como `tests/plot-intent-client.test.ts`):
  1. `parsePlotMarkets` conserva `providerId`, `asset` y `venue`. Un `venue` inválido queda `null` y los mercados sin estos campos siguen parseando.
  2. Con un mercado Byte y una sesión gestionada:
     - `refresh` lee `/account?providerId=byte-usdc-devnet`;
     - `preparePrediction` hace POST a `/providers/byte-usdc-devnet/managed-intents` con `sequence` de la posición Byte;
     - la wallet recibe la instrucción.
  3. Con una instrucción alterada (otro mint, otra `market`, otro monto) la wallet no se llama y el estado no queda `submitting`.
  4. Los mercados PLOT siguen por `/managed-intents`.
  5. Con un `providerId` desconocido el mercado no es apostable.
  6. Una sesión Phantom sin signer deja el carril Byte en solo lectura.
  7. `preparePrediction` aplica min, max y pozo con `venue`.
- **Verificación:** `npx tsx --test tests/byte-client.test.ts tests/plot-intent-client.test.ts tests/plot-read-client.test.ts tests/provider-client.test.ts tests/plot-action-guards.test.ts`
- **Depende de:** T1. **Paralelizable con:** T3–T9 y T14.

## T11 · Phantom inyectado en mercados Byte
- **CA:** CA-14.
- **Specs:** T§4 (`PhantomInstructionClient`).
- **Archivos:** `src/plot/phantom-instruction-client.ts` (nuevo), `src/plot/client-controller.ts` (carril Byte con `signer`), `tests/byte-phantom-client.test.ts` (nuevo).
- **Tests:**
  1. Arma la tx con `feePayer`=wallet y el blockhash de `/api/managed-wallet/blockhash`, llama a `signTransaction` (signer falso con `Keypair`) y llama a `onPrepared(sig)` antes del POST a `/…/:id/broadcast`. Devuelve `{hash:sig}`.
  2. Si el signer devuelve una tx con otra instrucción o sin firma, lanza sin POST.
  3. `lookup` devuelve `sent:true`.
  4. El controller con `signer` y sin `client` usa este cliente en el carril Byte.
- **Verificación:** `npx tsx --test tests/byte-phantom-client.test.ts tests/byte-client.test.ts`
- **Depende de:** T10.

## T12 · UI: sheet USDC, recarga y estados de entrega (360/320)
- **CA:** CA-11 (E2E), CA-13, CA-15, CA-18, CA-21, CA-22.
- **Specs:** F§2.3–§2.5, F§3 (CA-13, CA-18, CA-21, CA-22). T§5, T§10. DESIGN.md §5 (Sheet, BetSheet, botones), §7 y §8.
- **Archivos:**
  - `src/ui/components/bet-sheet.tsx`;
  - `src/ui/components/bet-top-up-sheet.tsx` (nuevo);
  - `src/ui/plot-market-panel.tsx`;
  - `src/ui/components/plot-resolution-card.tsx` (solo prop `paidBy` y textos; no tocar `incentive`);
  - `public/mobile-app.css` (solo si hace falta, sin colores nuevos);
  - `tests/fixtures/byte-market-harness.tsx` (nuevo);
  - `tests/byte-usdc-bet.e2e.ts` (nuevo).
- **Tests E2E** (cada uno a 360×800 y 320×740, con `scrollWidth<=clientWidth` y botones ≥ 44 px):
  1. "managed bet in USDC at 360 and 320": el sheet muestra `USDC to bet`, `Limits`, `Min 0.1 · max 25 USDC per bet`, `Closes`, `Network fee` y la nota. No muestra `If … wins`. Al confirmar, `window.byteTestInstructions.length===1` y la tarjeta muestra `{amount} USDC`.
  2. "tampered instruction is never signed": se muestra `Could not prepare your bet. Nothing was charged.` y no hay instrucciones registradas.
  3. Límites: 0.05 y 30 deshabilitan con su mensaje `role=alert`.
  4. "short balance tops up by card and confirms again":
     - con saldo 1 USDC y monto 3, se ve `Add 2 USDC by card`;
     - aparece el checkout `Checkout order-1` con su texto;
     - al subir el saldo a 3 USDC se ve `Your USDC arrived.`;
     - `Confirm bet 3 USDC` firma una vez.
  5. Doble toque en `Add …` → una sola orden (contador de la ruta).
  6. Cierre del mercado durante la espera → texto `This market closed before your USDC arrived…` y cero instrucciones.
  7. `enough_usdc` → pasa directo a confirmar.
  8. "settlement states at 360 and 320" en "My bets":
     - ganado pendiente (`Payout pending`);
     - ganado pagado (`Paid to your wallet`, Net `+… USDC`);
     - perdido (`−… USDC`, con U+2212);
     - anulado pendiente y anulado devuelto (`Refunded to your wallet`);
     - cada opción con `Won`, `Lost` o `Voided` en texto;
     - una posición PLOT en PLOT junto a ellas.
  9. Phantom en móvil sin wallet inyectada (`method=phantom` y UA móvil): se ve `To bet with this wallet, open Plot inside Phantom.` y "Open in Phantom".
- **Verificación:** `bash scripts/with-postgres.sh npx playwright test tests/byte-usdc-bet.e2e.ts tests/plot-market-onchain.e2e.ts tests/resolution.e2e.ts tests/mobile-responsive.e2e.ts tests/plot-purchase-managed.e2e.ts`
- **Depende de:** T10, T11.

## T13 · Configuración y documentación de producción
- **CA:** CA-26, CA-27 (grafo de imports web).
- **Specs:** F§2.7. T§6 (punto del bundle), T§8.
- **Archivos:**
  - `.env.example`;
  - `BYTE_MARKETS.md` (reescritura);
  - `docs/deployment/byte-usdc.md` (nuevo);
  - `docs/plot-provider-design.md`;
  - `tests/byte-docs.test.ts` (nuevo).
- **Tests:**
  1. `.env.example` contiene la línea activa `PLOT_MARKET_PROVIDER=solana-devnet` y, comentadas, `byte-usdc-devnet` y `PLOT_BYTE_API_KEY=` sin valor.
  2. `BYTE_MARKETS.md` menciona `byte-usdc-devnet`, `USDC`, `PLOT_BYTE_API_KEY`, `scripts/byte-ambiguous.ts` y la limitación de Phantom deep link, y no menciona `partner-markets.md`.
  3. `docs/deployment/byte-usdc.md` contiene secciones de habilitación (con OK del usuario), rollback (mantener la key) y checklist de evidencia.
  4. Ningún archivo de la carpeta contiene `byk_` seguido de caracteres.
  5. Ningún archivo bajo `src/ui/` ni `src/plot/` importa, de forma directa o transitiva, `src/markets/byte/{partner-client,lifecycle,payout,ambiguous,bet-builder}.ts` ni `src/markets/byte-provider.ts`.
- **Verificación:** `npx tsx --test tests/byte-docs.test.ts`
- **Depende de:** nada. Se puede correr en cualquier momento: el test 5 pasa antes de T10/T12 y vuelve a correr en T15.

## T14 · Script de evidencia devnet (operador)
- **CA:** CA-25.
- **Specs:** F§2.7. 03 §(c) (los 7 puntos). T§2.1, T§2.2, T§6 (último punto).
- **Archivos:** `scripts/byte-devnet-evidence.ts` (nuevo), `tests/byte-devnet-evidence.test.ts` (nuevo).
- **Hacer:**
  - Exportar `runByteEvidence(deps:{partner;connection;io:{prompt(q:string):Promise<string>;write(md:string):Promise<void>};wallet:string;keypair?:Keypair;now})` y un `main()` que solo corre si el archivo es el entrypoint.
  - `main` lee la key de `PLOT_BYTE_API_KEY|BYTE_API_KEY`, el RPC de `BYTE_EVIDENCE_RPC_URL`, la wallet de `BYTE_EVIDENCE_WALLET` y un keypair opcional de `BYTE_EVIDENCE_KEYPAIR_FILE`, y escribe en `--out` (por defecto `.humanlayer/tasks/issue-110-byte-usdc-adapter/08-evidencia-devnet.md`).
  - Pasos:
    1. Génesis igual a `DEVNET_GENESIS` y config fijada (si falla, abortar antes de cualquier `POST`).
    2. Crear el mercado A.
    3. Reintentar con el mismo cuerpo y la misma `Idempotency-Key` y registrar si duplica (invalidar el duplicado).
    4. Saldos USDC y SOL antes.
    5. Prompt al operador para recargar por FIAT y apostar desde `/app`, o apostar con el keypair.
    6. Firma, comisión y saldos.
    7. Resolver, observar `ClaimToken` (firmante, delta y rent) y saldos finales.
    8. Mercado B: apuesta, invalidar y observar la devolución.
    9. `simulateTransaction` con `usdcMaxBet+1` (esperar 6015). Para el pozo lleno, registrar "no reproducible sin 500 USDC" si corresponde.
  - El reporte es una tabla con firmas, saldos antes y después y comisiones, y un encabezado que dice que es evidencia devnet.
  - El script no corre en CI ni en esta máquina.
- **Tests** (con `byteFixture` e `io` falso):
  1. Con génesis distinto aborta y `state.calls` no tiene ningún POST.
  2. Con config contradictoria aborta.
  3. El recorrido completo con keypair produce un reporte con las secciones "FIAT → USDC → bet → resolution → payout" y "Invalidation refund", con firmas, saldos y comisiones.
  4. El reporte y la salida no contienen `byte-test-only`.
- **Verificación:** `npx tsx --test tests/byte-devnet-evidence.test.ts`
- **Depende de:** T1, T2. **Paralelizable con:** T3–T13.
- **Pendiente fuera de esta PR:** el operador corre `npx tsx scripts/byte-devnet-evidence.ts` con la key habilitada y adjunta `08-evidencia-devnet.md`. Si Byte rechaza Swig como bettor, se documenta en el issue y Byte queda deshabilitado para wallets gestionadas.

## T15 · Verificación final
- **CA:** CA-24, más la regresión de todos.
- **Hacer:**
  1. Correr la suite completa y corregir lo que rompa, sin tocar archivos prohibidos.
  2. Confirmar que `git diff --stat main` no incluye `migrations/`, `.github/workflows/`, `optimistic-incentive.tsx` ni `scripts/e2e-server.ts`.
  3. En la PR, documentar:
     - que Phantom deep link no firma transacciones (CA-15) y que hay que abrir un issue aparte (lo abre el orquestador con OK del usuario);
     - que la evidencia devnet está pendiente del operador;
     - que el cambio de `PLOT_MARKET_PROVIDER` en producción requiere el OK explícito del usuario.
- **Verificación:**
  - `bash scripts/with-postgres.sh npm run check`
  - `bash scripts/with-postgres.sh npx playwright test`
- **Depende de:** T1–T14.
