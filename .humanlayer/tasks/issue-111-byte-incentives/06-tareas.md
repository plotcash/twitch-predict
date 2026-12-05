---
task: issue-111-byte-incentives
type: tareas
fuente: 04-spec-funcional.md, 05-spec-tecnica.md
---

# Tareas · Incentivos de Byte (issue #111)

Verificación común al cerrar cada tarea: `npm run typecheck && npm run lint && npm run build`. Unitarios: `bash scripts/with-postgres.sh npx tsx --test <archivos>` (todo: `bash scripts/with-postgres.sh npm test`). E2E: `INSTABOX_HEADLESS=1 bash scripts/with-postgres.sh npx playwright test <archivo>`.

Reglas para todas: UI en inglés con los textos exactos de 04 §Textos; `AGENTS.md` (360/320, 44 px, safe areas, sin hover, sin solo color); no tocar `.github/workflows/` ni creación/apuesta/liquidación del adapter Byte (`bet-builder.ts`, `lifecycle.ts`, `payout.ts`, `invoke` y `broadcast` de apuestas).

## Grupos acoplados

- **Grupo A (un implementador): T-1 → T-9.** T-1 crea la columna `backed_outcome` que leen T-3 y T-5; T-3 crea los tipos (`MarketIncentive`, `IncentiveCapability`, `PlotIncentives`) y la extensión de `BytePartnerClient` que usan T-4 a T-9; T-5 y T-6 escriben el mismo estado (`plot_managed_intents` con `add_incentive`, `plot_byte_incentives`) y T-6 crea las rutas y el `IncentiveRegistration` que consume T-7; T-8 usa los componentes que cambia T-4. Se hacen en orden por el mismo implementador.
- **Independiente: T-10** (documentación). Solo depende del texto de las specs; puede ir en paralelo.

## T-1 · Columna `backed_outcome` y su escritura
- **Archivos:** `migrations/021-market-backed-outcome.sql` (nuevo), `src/cloud/plot/twitch.ts`, `src/cloud/create-market.ts`, `src/cloud/lol-creation.ts`, `tests/market-backed-outcome.test.ts` (nuevo).
- **Estado que escribe:** `plot_private.plot_twitch_markets.backed_outcome`.
- **Specs:** 05 §3.1, §3.3. 04 CA-1 (parte servidor), CA-2, CA-4.
- **Hecho cuando:** pasan los casos de CA-1, CA-2 y CA-4 de 05 §8 en `tests/market-backed-outcome.test.ts`, y `tests/lol-creation.test.ts`, `tests/cloud.test.ts` siguen verdes.
- **Verificación:** `bash scripts/with-postgres.sh npx tsx --test tests/market-backed-outcome.test.ts tests/lol-creation.test.ts tests/cloud.test.ts`.
- **Depende de:** nada.

## T-2 · Selector "Bounty option" en el composer
- **Archivos:** `src/ui/proposals-ui.tsx`, `src/ui/plot-streamer-manager.tsx` (tipo), `public/mobile-app.css` (`.composer-backed`), `tests/plot-manager-layout.e2e.ts`.
- **Estado que escribe:** ninguno propio (manda `backedOption` a `POST /api/plot/manage/create`).
- **Specs:** 05 §5.4. 04 CA-1, CA-21 (composer).
- **Hecho cuando:** pasa `bounty option picker at 360 and 320`; el test existente sigue verde (el radio de ganador `T1` vive fuera del form; acotar los nuevos locators a `getByRole('form',{name:'Create market'})`).
- **Verificación:** `INSTABOX_HEADLESS=1 bash scripts/with-postgres.sh npx playwright test tests/plot-manager-layout.e2e.ts`.
- **Depende de:** T-1 (campo `backedOption` de `createMarketInput`). **Acoplada con T-1.**

## T-3 · Lectura: tipos, partner client, `marketView`, feed y parse
- **Archivos:** `src/markets/provider.ts`, `src/markets/byte/partner-client.ts` (esquemas de `incentiveTotals`/`incentives`/`sol.escrow`, `incentiveQuote`, `addIncentive`), `src/markets/byte-provider.ts` (solo `marketView.incentives`), `src/markets/read.ts`, `src/plot/plot-read-client.ts`, `src/ui/components/optimistic-incentive.tsx` (re-export del tipo), `tests/fixtures/byte-transport.ts` (campos de incentivo, escrow, quote y ruta partner), `tests/byte-incentive-read.test.ts` (nuevo), `tests/plot-read-client.test.ts`, `tests/byte-partner-client.test.ts` (casos de `incentiveQuote` y `addIncentive`: unidades, 4xx rejected, 5xx/timeout ambiguous, sin reenviar cuerpo).
- **Estado que escribe:** ninguno (solo lectura).
- **Specs:** 05 §2.1, §2.2, §2.5, §3.4, §4.1 (primer punto). 04 CA-5 (lectura), CA-6, CA-7, CA-8 (`canAdd`).
- **Hecho cuando:** pasan los casos CA-5, CA-6, CA-7 y CA-8 de `tests/byte-incentive-read.test.ts` y `tests/plot-read-client.test.ts`; `tests/byte-*.test.ts` existentes siguen verdes (un `incentiveTotals` roto no rompe apuestas).
- **Verificación:** `bash scripts/with-postgres.sh npx tsx --test tests/byte-incentive-read.test.ts tests/plot-read-client.test.ts tests/byte-partner-client.test.ts tests/byte-bet-intents.test.ts tests/byte-provider-account.test.ts`.
- **Depende de:** T-1 (columna). **Acoplada.**

## T-4 · Componentes: barra, sheet, resultado y tarjetas
- **Archivos:** `src/ui/components/optimistic-incentive.tsx`, `src/ui/components/plot-market-card.tsx`, `src/ui/components/plot-resolution-card.tsx`, `public/mobile-app.css` (si hace falta para el sheet o el bloque de resultado), `tests/optimistic-incentive.test.ts` (adaptar los 5 casos: la tarjeta lee `market.incentives`; `channel` → `paidBy`; textos nuevos).
- **Estado que escribe:** ninguno.
- **Specs:** 05 §5.2, §5.3 (tarjetas). 04 §Textos, CA-3 (UI), CA-6, CA-8, CA-10 (sheet), CA-19, CA-20.
- **Hecho cuando:** pasan en `tests/optimistic-incentive.test.ts` los casos de CA-3, CA-6, CA-8, CA-10, CA-19 y CA-20 de 05 §8.
- **Verificación:** `npx tsx --test tests/optimistic-incentive.test.ts`.
- **Depende de:** T-3 (`PlotIncentives`, `MarketIncentive.backers:number|null`). **Acoplada.**

## T-5 · Transferencia de aporte y builder del servidor
- **Archivos:** `src/markets/byte/incentive.ts` (nuevo: constantes, build, decode, `validateByteIncentive`; sin zod), `src/markets/byte/incentives.ts` (nuevo: `byteIncentiveRequest`, `buildByteIncentive`, `quote`, `invoke('incentive.prepare')`), `src/plot/sponsor.ts`, `src/plot/plot-intent-client.ts` (operación `add_incentive`), `migrations/022-plot-byte-incentives.sql` (nuevo), `src/cloud/plot/managed-intents.ts` (`initializeManagedIntents` aplica 022), `tests/byte-incentive-instruction.test.ts` (nuevo).
- **Estado que escribe:** `plot_managed_intents` (filas `add_incentive`, programa Tokenkeg), `plot_byte_incentives` (estado `prepared`).
- **Specs:** 05 §2.3, §2.4, §3.2, §4.2 (`managed`, `bound`, `quote`, `buildByteIncentive`, `incentive.prepare`). 04 CA-3 (servidor), CA-13, CA-14, CA-16.
- **Hecho cuando:** pasan los casos CA-13 y CA-16 de `tests/byte-incentive-instruction.test.ts`.
- **Verificación:** `bash scripts/with-postgres.sh npx tsx --test tests/byte-incentive-instruction.test.ts`.
- **Depende de:** T-3 (tipos, `incentiveQuote`, `escrow`), T-1 (columna). **Acoplada con T-6** (mismo estado).

## T-6 · Submit, registro en Byte, rutas y worker
- **Archivos:** `src/markets/byte/incentives.ts` (`get`, `submit`, `reconcile`, `broadcast`, `registerOne`, `registerPending`, alerta), `src/markets/byte-provider.ts` (prop `incentives` según `PLOT_BYTE_INCENTIVES`), `src/cloud/provider-router.ts`, `src/cloud/worker.ts`, `src/analytics/events.ts`, `tests/byte-incentive-intents.test.ts` (nuevo, `cloudApp` + Postgres).
- **Estado que escribe:** `plot_managed_intents` (`status`, `signature`), `plot_byte_incentives` (`pending`/`registered`/`rejected`, `attempts`, `next_attempt_at`, `last_error`).
- **Specs:** 05 §4.2 (`invoke`, `registerOne`, `registerPending`, alerta), §4.3, §4.4, §6. 04 CA-3, CA-5 (404), CA-12 (servidor), CA-14, CA-15, CA-16, CA-17, CA-18 (quote).
- **Hecho cuando:** pasan todos los casos de `tests/byte-incentive-intents.test.ts` listados en 05 §8 y `tests/byte-incentive-read.test.ts` (404 en PLOT).
- **Verificación:** `bash scripts/with-postgres.sh npx tsx --test tests/byte-incentive-intents.test.ts tests/byte-incentive-read.test.ts tests/byte-bet-intents.test.ts`.
- **Depende de:** T-5. **Acoplada con T-5.**

## T-7 · Controlador del cliente
- **Archivos:** `src/plot/client-controller.ts`, `tests/byte-phantom-client.test.ts` (ruta de incentivos), `tests/byte-incentive-client.test.ts` (nuevo) (estado aparte del de apuestas; reconcile previo y T-pending-op; mapeo de errores 409/422/503; `Invalid Byte bounty.` nunca firma).
- **Estado que escribe:** `localStorage` `plot.managed.intent.v1.<scope>.byte-usdc-devnet.incentive`.
- **Specs:** 05 §5.1. 04 CA-11, CA-12, CA-13, CA-15, CA-18 (textos de error).
- **Hecho cuando:** pasan los tests unitarios nombrados.
- **Verificación:** `npx tsx --test tests/byte-phantom-client.test.ts tests/byte-incentive-client.test.ts tests/plot-intent-client.test.ts`.
- **Depende de:** T-5 (`validateByteIncentive`, `BYTE_INCENTIVES_PATH`), T-6 (rutas y `registration`). **Acoplada.**

## T-8 · Pantalla de mercado y E2E
- **Archivos:** `src/ui/plot-market-panel.tsx`, `tests/byte-incentives.e2e.ts` (nuevo).
- **Estado que escribe:** estado React `bounty`, `bountyNote`.
- **Specs:** 05 §5.3 (panel), §8 (arnés E2E). 04 CA-5, CA-8 a CA-13, CA-15, CA-17 a CA-21.
- **Hecho cuando:** pasan todos los casos de `tests/byte-incentives.e2e.ts` a 360 y 320, y `tests/byte-usdc-bet.e2e.ts` sigue verde.
- **Verificación:** `INSTABOX_HEADLESS=1 bash scripts/with-postgres.sh npx playwright test tests/byte-incentives.e2e.ts tests/byte-usdc-bet.e2e.ts`.
- **Depende de:** T-4, T-7. **Acoplada.**

## T-9 · Paso de evidencia devnet en el script del operador
- **Archivos:** `scripts/byte-devnet-evidence.ts` (flag `--incentive`, salida por defecto `.humanlayer/tasks/issue-111-byte-incentives/08-evidencia-devnet.md`), `tests/byte-devnet-evidence.test.ts`.
- **Estado que escribe:** ninguno en la app; en devnet, lo que haga el operador.
- **Contenido del paso:** crea un mercado USDC (reutiliza el paso de #110), lee `incentiveTotals` y `incentive-quote`, firma con el keypair de prueba `buildByteIncentiveTransfer` (1 USDC), registra con `partner.addIncentive`, reenvía la misma firma, vuelve a leer `incentiveTotals`, resuelve o anula y anota el destino de los fondos (saldos USDC del escrow y de la wallet). Nunca imprime la key; aborta si el génesis no es devnet.
- **Specs:** 04 CA-23; 03 §"Evidencia a cargo del operador".
- **Hecho cuando:** pasa el caso CA-23 de 05 §8 con fakes. La corrida real queda para el operador.
- **Verificación:** `npx tsx --test tests/byte-devnet-evidence.test.ts`.
- **Depende de:** T-3 (`addIncentive`, `incentiveQuote`), T-5 (`buildByteIncentiveTransfer`). **Acoplada.**

## T-10 · Documentación
- **Archivos:** `docs/deployment/byte-usdc.md` (sección "Bounties" + checklist de evidencia de incentivos + rollback: apagar `PLOT_BYTE_INCENTIVES` en API y worker), `DESIGN.md` §6 (bloque real, textos neutrales, sin `IncentiveGoal` ni "(optimistic)", opción respaldable), `BYTE_MARKETS.md` (un párrafo), `tests/byte-docs.test.ts`.
- **Estado que escribe:** ninguno.
- **Specs:** 04 CA-22; 03 Q1/Q2/Q3 resueltas.
- **Hecho cuando:** pasa el caso CA-22 de `tests/byte-docs.test.ts`.
- **Verificación:** `npx tsx --test tests/byte-docs.test.ts`.
- **Depende de:** nada (texto de las specs). **Independiente.**

## Cierre
`npm run check` y `INSTABOX_HEADLESS=1 bash scripts/with-postgres.sh npx playwright test` verdes. PR demo con capturas 360/320 de: tarjeta con bounty, sheet, T-added, resultados (paid/lost/void) y composer. CA-23 queda abierto como paso del operador; habilitar `PLOT_BYTE_INCENTIVES` pide el OK del usuario.
