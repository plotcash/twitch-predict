---
date: 2026-12-07
git_commit: aaa11e1
branch: agent/issue-136-mercados-byte-que-nunca-se-crearon-queda-bknk
repository: plotcash/twitch-predict
topic: creación de mercados Byte, estados y marketView
type: research
status: complete
---
# Research A: creación, estados, marketView, migraciones

## Q1. Creación de un mercado Byte
1. Dos entradas llaman a `reserveMarket` (`src/cloud/create-market.ts:44-62`) → `TwitchProjection.register` (`src/cloud/plot/twitch.ts:12-30`): el streamer por `POST /api/plot/manage/create` (`src/cloud/app.ts:231-235`) y el worker LoL por `LolCreation.create` (`src/cloud/lol-creation.ts:227-278`, usa `registerMarket` u `registerOperatorMarket`).
2. El INSERT en `plot_twitch_markets` deja `provider_market_id` NULL y `phase='open'` (default, `migrations/002-plot-onchain.sql:17`). `register` no escribe en `plot_chain_commands`; la fila `operation='create'` la reserva `claim` dentro de `reconcileTwitchMarket` (`twitch.ts:91`, `59-74`).
3. El streamer dispara `advanceTwitchMarket` en la misma request (tope 10 s, `app.ts:222-229`); si falla devuelve 'waiting'. El camino LoL no llama a `advance`: solo lo cubre el worker `twitch-worker` (`reconcileTwitchMarkets` sobre `chain_settled_at IS NULL ORDER BY closes_at`, `worker.ts:53-55`, `twitch.ts:126-136`), loop de 5000 ms con lease de 30 s (`worker.ts:20-30`).
4. `reconcileTwitchMarket` (`twitch.ts:86-94`), si `exists()` es falso (`provider_market_id` NULL), en orden:
   - `now >= close+60 s` → `settle('never_created')`, devuelve 'settled'.
   - `phase!=='open'`, o `close<=now+15 s`, o `timeout<=close` → 'waiting' sin reservar.
   - si no, `claim` y `byteLifecycle.create` desde `send`.
5. `byteLifecycle.create` (`src/markets/byte/lifecycle.ts:70-110`): valida título/etiquetas (409); exige ventana `close-now` entre 60 y 604800 s (422, `lifecycle.ts:17,77-78`); idempotencia = sha256 de `[namespace,broadcaster,prediction]`; `partner.config()` y `partner.create`. `provider_market_id` se asigna solo en `lifecycle.ts:101-103` (UPDATE ... WHERE provider_market_id IS NULL tras `assertUsdcMarket`) y en `associateByteMarket` (`src/markets/byte/ambiguous.ts:30`).

### Estados de `plot_chain_commands(create)` (`lifecycle.ts:48-50`, `twitch.ts:75-79`)
| Estado | Cuándo | Reconciliador |
|---|---|---|
| sin fila | antes de reservar | `claim` reserva (INSERT ON CONFLICT DO NOTHING) |
| `signature` y `sent_at` NULL | reservada / caída a mitad de envío | `claim` false, 'waiting' (`twitch.ts:66`) |
| `signature` NULL y `sent_at` fijado | `create` lanzó error: `ByteError` 'rejected' 4xx (`partner-client.ts:176-177`), `ProviderError` 409/422, fallo de `partner.config()` | a los 120 s (`STALE_COMMAND_SECONDS`) borra y re-reserva, si `now<close+60 s` y `close>now+15 s` |
| `pm_…` | creado y vinculado | `exists` true → `read` |
| `ambiguous:<requestId>` | respuesta perdida tras reenvío inmediato (`lifecycle.ts:90-94`) o creado pero no verificable por RPC/base (`lifecycle.ts:107-108`) | `landed()` siempre true (`lifecycle.ts:112`): `claim` false para siempre; solo el operador reenvía |
| `rejected:<pm_…>` | `ByteError` 'mismatch' o UPDATE sin filas (`lifecycle.ts:97,103,105`) | igual que ambiguous, sin reintento |

- `ambiguous`/`rejected` dejan `provider_market_id` NULL. Sin intervención, el mercado llega a `never_created` a close+60 s (test `tests/byte-lifecycle.test.ts:82-97`).
- Reintentos que existen: reenvío inmediato con el mismo cuerpo ante error ambiguous (`lifecycle.ts:90-91`); re-reserva a los 120 s con firma vacía; `declareByteMarketAbsent` borra la fila create `ambiguous:%` (`ambiguous.ts:42-48`). No hay reintento automático para `ambiguous:` ni `rejected:`.
- Cuando `create` lanza, `send` actualiza `sent_at` en su `finally` (`twitch.ts:78`); el error sube al worker y queda como `source_error='Market reconciliation unavailable'` (`worker.ts:55`). En el camino del streamer, `advance` lo atrapa y loguea 'PLOT market advance unavailable' (`app.ts:226-227`).
- Ventanas mínimas: streamer `durationSeconds` ≥30 (`create-market.ts:12`); LoL ≥60 (`lol-creation.ts:23`); Byte exige ≥60 s al crear (`lifecycle.ts:17,78`), medido en el momento del envío.
- Tests: `tests/byte-lifecycle.test.ts`, `tests/byte-ambiguous.test.ts`, `tests/lol-creation.test.ts`, `tests/lol-resolution.test.ts:74`, E2E `tests/plot-manager-layout.e2e.ts:20,56`.

## Q2. `pending_chain` y estados terminales
- `pending_chain` no es estado de base ni enum: es el `status` de la respuesta HTTP de creación/acción (`app.ts:234,240`, `lol-creation.ts:278`; `lol-operator-router.ts:100` lo traduce a HTTP 201, los demás a 409; etiqueta de UI `src/ui/lol-operator.tsx:22`). No aparece en migraciones.
- Columnas de estado de `plot_twitch_markets`: `phase` (text, default 'open', sin CHECK), `winner`, `source`, `chain_settled_at`, `payouts_settled_at`, `payouts_retry_at`, `payouts_attempts` (`migrations/002`, `013`, `020`). `twitch_status` no existe en base: `twitchStatus` es campo de salida del feed (`src/plot/plot-read-client.ts:10`).

| Transición | Quién | Efecto | Evidencia |
|---|---|---|---|
| open → locked/resolved/canceled | `TwitchProjection.ingest` | actualiza `phase`, `winner`, `source` salvo que ya sea resolved/canceled | `twitch.ts:40-43` |
| open/locked → resolved/canceled | `LolResolution.save` | `source='lol'`; exige `chain_settled_at IS NULL` y `timeout_at>now()` | `lol-resolution.ts:113-118` |
| phase → canceled, `source='chain'` | reconciliador si la cadena terminó el mercado | luego `settle(state.phase)` | `twitch.ts:96-101` |
| `chain_settled_at` fijado ('resolved'/'canceled') | reconciliador | el mercado ya no se lee | `twitch.ts:82-85,100` |
| `chain_settled_at` fijado ('never_created') | reconciliador si `exists` falso y `now>=close+60 s` | **`phase` no cambia** | `twitch.ts:89` |
| `payouts_settled_at` | `payFinishedMarkets`, sobre `chain_settled_at NOT NULL` | backoff `payouts_retry_at` | `twitch.ts:140-163` |

- `settle` emite el hecho analytics `market_settled` con `result` 'resolved'/'canceled'/'never_created' (`twitch.ts:57`, `src/analytics/events.ts:41`).
- Un mercado `never_created` conserva `phase='open'` en base; solo `chain_settled_at` lo distingue.
- No hay endpoint de operador para cancelar/anular. El `cancel` de Byte es `partner.invalidate(pm,'plot_canceled')`, disparado por el reconciliador (`lifecycle.ts:127`, decisión `twitch.ts:109`). Acciones del operador sobre un mercado sin vínculo: solo `scripts/byte-ambiguous.ts`.
- `associateByteMarket` no toca `chain_settled_at` (`ambiguous.ts:29-33`); el reconciliador excluye lo liquidado (`twitch.ts:128`).

## Q3. `marketView` de Byte y `market-view-worker`
- Sin `provider_market_id`, `marketView` lanza `ProviderError('Market not created',409)` (`byte-provider.ts:221-223`; `binding()` null, `lifecycle.ts:62-66`). `readView` lo mapea a `{status:'absent'}` (`byte-provider.ts:242-246`).
- Único escritor de `plot_market_views`: `marketViewRefresher` (`src/markets/views.ts`), `loop('market-view-worker', …, 1000)` (`worker.ts:~50`), lease de 30 s.
- Selección (`views.ts:55-60`): mercados del namespace con `views.final IS NOT TRUE` y (`chain_settled_at IS NULL` o sin fila de vista o `observed_at < now()-60 s`), orden `observed_at ASC NULLS FIRST`; agrupa por `provider_id` (`views.ts:15,64`).
- Escritura (`views.ts:41-52`): 'absent' guarda `view` NULL y `final = market.settled`; solo actualiza `WHERE final IS NOT TRUE`.
- Un vencido sin vínculo: mientras `chain_settled_at` sea NULL se relee cada ~1 s; tras `settle('never_created')` (close+60 s) la primera lectura 'absent' lo marca `final=true` y deja de leerse.
- Lectura 'unavailable' conserva la última vista (`views.ts:36-37`).
- Tests: `tests/byte-market-views.test.ts`, `tests/plot-market-views-migration.test.ts`.

## Q8. Migraciones
- 27 archivos `NNN-nombre.sql`. `Database.migrate` (`src/cloud/database.ts:39-53`): advisory lock, orden lexicográfico, solo lo que falta en `plot_private.schema_migrations`, en transacción, `lock_timeout` 20 s, `statement_timeout` 60 s. Numeración no única: dos `012-` y dos `014-`.
- Relevantes: `002` (`plot_twitch_markets`, `phase` sin CHECK), `004` (`plot_chain_commands`, PK `(namespace,broadcaster,prediction,operation)`, `decision`/`signature` texto libre), `013` (`chain_settled_at`, índice parcial unsettled, `sent_at`), `014-market-provider` (`provider_id`, `provider_market_id`, índice único parcial), `017`, `019`, `020`, `021` (`backed_outcome` + CHECK), `025` (`plot_market_views`, aditiva).
- No hay enum/CHECK de `phase`, de estado de comando ni de `twitch_status`.
- Convención: migraciones no se deshacen y deben funcionar con el código anterior (`AGENTS.md:20`, `docs/issue-workflow.md:102`); aditivas y nullable, varias con `ADD COLUMN IF NOT EXISTS`.

## No encontrado
- Endpoint de operador para anular/cancelar un mercado.
- Reintento automático para `ambiguous:`/`rejected:`.
- CHECK/enum de `phase` o del estado del comando.
- Uso de `pending_chain` fuera de respuestas HTTP y etiqueta de UI.
