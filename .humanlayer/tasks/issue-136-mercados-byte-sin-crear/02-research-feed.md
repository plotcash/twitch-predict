---
date: 2026-12-07
git_commit: aaa11e19a76d2f6bd825287894c7a1f1be517096
branch: agent/issue-136-mercados-byte-que-nunca-se-crearon-queda-bknk
repository: plotcash/twitch-predict
topic: Lectura y feed de mercados con provider_market_id vacío (sección B, preguntas 4-5)
type: research
status: complete
---
# Sección B: lectura y feed

## P4. Qué devuelve el feed y qué hace la UI

Ruta y caché
- `GET /api/plot/v1/markets` está montada en `src/cloud/app.ts:130` (`providerRouter`). El handler es `src/cloud/provider-router.ts:46`; llama a `readMarkets` con caché en memoria de 1 s por clave (`provider-router.ts:18-19`). Un error de lectura responde 503 `Markets unavailable`; una query inválida, 400.
- Tres scopes por query (`provider-router.ts:21-27`): sin query = `feed`; `?plotBroadcaster=<id numérico>` = `broadcaster`; `?ids=b:p,...` (1-100, `b:p` partido en el primer `:`) = `ids`. `plotBroadcaster` e `ids` son excluyentes.
- `src/cloud/plot/router.ts:101,112` define otro `GET /markets` (`marketReadHandler`, lee `phase` y la cadena en vivo). `plotRouter` no se monta en `app.ts` (solo lo importan `tests/plot-markets-cache.test.ts` y `tests/plot-sol-http-postgres.test.ts`).

`readMarkets` (`src/markets/read.ts`, 35 líneas)
- Una sola query (`read.ts:9-20`) sobre `plot_twitch_markets` con LEFT JOIN a `games`, `lol_market_resolution`, `plot_market_views` (vista guardada) y a la etiqueta del canal. Sin red; no llama al provider.
- Filtro de scope (`read.ts:10-12`): feed = `chain_settled_at IS NULL OR closes_at > now()-2h`; broadcaster = `broadcaster=$2 AND prediction LIKE 'plot-%'`; ids = pares en el `unnest`. Los tres con `namespace=$1`. LIMIT 100, con los no liquidados primero (`read.ts:19`).
- Un mercado sale del feed solo cuando tiene `chain_settled_at` y `closes_at` pasó hace más de 2 h. Con `chain_settled_at IS NULL` no sale nunca, por viejo que sea (test: `tests/market-read.test.ts`, "feed window").
- `twitchStatus` = columna `phase` de la fila (`read.ts:28`, `winnerId` = `winner`). Default `'open'` (`migrations/002-plot-onchain.sql:17`).
- `chainStatus`, `venue`, bps, fees, stakes e `incentives` salen solo de `plot_market_views.view` (`read.ts:21-27`). La vista se descarta si no hay provider (`providers.get(row.provider_id)` falla, `read.ts:24`) o si sus opciones no coinciden con `outcomes` (`read.ts:26`). Sin vista: `chainStatus: null`, `venue: null`, stakes y `optionIndex` null (`read.ts:28`).
- `asset` y `marketIdentity` salen del provider de la fila, no de la vista.
- `chatMarkets` (`read.ts:31-34`, usado por `src/cloud/worker.ts:47`) solo deja los de `chainStatus==='open'` y `closesAt` futuro.

Streamer y operador
- El streamer lee `?plotBroadcaster=<id>` (`src/ui/plot-streamer-manager.tsx:66`) y filtra en el cliente `broadcasterId===broadcaster && predictionId.startsWith('plot-')` (`:67`). `plot-` es el prefijo que genera `src/cloud/create-market.ts:32`.
- Sus acciones van a `POST /api/plot/manage/action` (`src/cloud/app.ts:236-239`), que solo acepta mercados propios (`wallet===me.wallet`) y no operator_managed; la UI no ofrece botones si `chainStatus` no es `open`/`locked` (`plot-streamer-manager.tsx:38`).
- `?ids=` lo usa el cliente para traer los mercados de las posiciones propias que faltan en el feed (`src/plot/client-controller.ts:145,247`).
- El router del operador (`src/cloud/lol-operator-router.ts`: `/session`, `/channels`, `/settings`, `/name-from-stream`, `/discover`, `/verify`, `/create`) no tiene endpoint que liste mercados. Los mercados LoL aparecen en el mismo feed con `operatorManaged` y `match` (`read.ts:28`). "No encontrado": otra lectura de mercados específica del operador.

UI con `twitchStatus: open` y `chainStatus: null`
- Feed del espectador: `src/ui/plot-market-panel.tsx:285` solo muestra `chainStatus === 'open' || 'locked'`. Con `null` el mercado no aparece, tenga la fecha que tenga. Lo mismo para `marketOpen` (`:53`) y `ready` en la tarjeta (`src/ui/components/plot-market-card.tsx:35`).
- `PlotMarketCard`, si se la renderiza igual: estado `Confirming` (`plot-market-card.tsx:41`), monto `Confirming … USDC at stake` (`:59`, `total===null`), porcentajes `—`.
- Consola del streamer: `marketStage` devuelve `{badge:'Creating', note:'Creating the market on Solana…', pending:true}` si `chainStatus===null` (`plot-streamer-manager.tsx:26`), antes de mirar `twitchStatus` o `closesAt`. Con `pending` el panel refresca cada 3 s en vez de 10 s (`:73-74`). No hay botones de acción. La nota dice "Solana" aunque el provider sea Byte.
- Nada en `src/ui` ni en `public/` compara `closesAt` con `chainStatus===null` para cambiar el estado (grep `chainStatus` en `src/ui`).

Tests de esta parte
- `tests/market-read.test.ts` (DB real, provider `offline()` que falla si se lo llama), `tests/market-feed-http.test.ts` (HTTP sobre `cloudApp`), `tests/market-feed.e2e.ts`, `tests/plot-read-client.test.ts` (parse), `tests/plot-manager-layout.e2e.ts` + `tests/fixtures/plot-manager-harness.tsx` (UI del streamer con rutas simuladas), `tests/plot-streamer-manager.test.ts` (solo `optionStakeLabel`).
- No encontrado: test que siembre un mercado Byte vencido sin `provider_market_id` ni vista, ni que cubra `marketStage` con `chainStatus:null` y `closesAt` pasado (grep `marketStage` en `tests/`: sin resultados).

## P5. Issue #129 y estado de `read.ts`
- #129 "El feed de mercados tarda 1,7-3 s: sacar el RPC y Byte del request" está CERRADO (2026-12-07T00:41:24Z). Lo resolvió el PR #143 (MERGED 2026-12-07T00:41:23Z), que tocó `src/markets/read.ts`, `src/plot/plot-read-client.ts` y los tests `market-read`, `plot-read-client`, `byte-incentive-read`.
- PRs abiertos hoy (`gh pr list --state open`): solo #152 (issue 132, `agent/issue-132-...`). Toca `src/markets/byte-provider.ts`, `provider.ts`, `solana-provider.ts`; no toca `src/markets/read.ts`.
- Ramas locales/remotas: ninguna difiere de `main` en `src/markets/read.ts` (comparado con `git diff main...<rama>` sobre todas). `main` = `origin/main` = `5364806`; esta rama solo agrega el commit de tarea.
- Historial de `read.ts` en `main`: `505ded1` (feed desde la base), `38db3a7` (lecturas Byte acotadas, mercados vivos siempre en el feed), `a70bc5e` (ocultar Add bounty en Byte), antes `fac5f23` y `c31c9df`.
- Estado actual: el archivo descrito en P4 (35 líneas, sin red).

## Reproducción (salida real)
Script descartable fuera del repo: `/tmp/claude-1001/-home-agents--t3-worktrees-twitch-predict-agent-issue-136-mercado-d71952502b7551c7/cd0e5b8f-acbd-4f23-9781-99e242793ebc/scratchpad/seed-feed.mts` (Postgres descartable de `scripts/with-postgres.sh`; `cloudApp` real; provider de fixture con `config.id='byte-usdc-devnet'` cuyo `marketView` lanza `ProviderError('Market not created',409)`, igual que `byte-provider.ts:221-223`).
Comando: `OUT_JSON=<scratchpad>/feed.json bash scripts/with-postgres.sh npx tsx <scratchpad>/seed-feed.mts`

Siembra: dos filas `provider_id='byte-usdc-devnet'`, `provider_market_id=NULL`, `phase='open'`, `chain_settled_at=NULL`, sin fila en `plot_market_views` (`VIEWS ROWS 0`):
- `plot-expired-unlinked`: creada hace 4 h, `closes_at` hace 3 h.
- `plot-fresh-unlinked`: creada hace 1 min, cierra en 10 min.

Resultado:
- `GET /api/plot/v1/markets` -> 200; `?plotBroadcaster=123` -> 200; `?ids=123:plot-expired-unlinked` -> 200.
- Feed y broadcaster devuelven las dos filas (fresh primero); `ids` devuelve la vencida. La vencida, completa: `"twitchStatus":"open","chainStatus":null,"venue":null,"streamerBps":null,"incentives":null,"providerId":"byte-usdc-devnet","asset":{"symbol":"USDC","decimals":6},"options":[{"id":"o1","label":"Win","stake":null,"optionIndex":null},...],"closesAt":"2026-12-07T02:13:47.777Z"`. Idéntica a la reciente salvo las fechas.
- `chatMarkets('123')` = `[]`; el provider no fue llamado (`provider calls=[]`).
- `marketStage` (ambas): `{"badge":"Creating","note":"Creating the market on Solana…","pending":true}`.
- `PlotMarketCard` (SSR, texto): `1 @123 Confirming Who wins? Confirming USDC at stake Win — Lose —` (ambas).
- Feed del espectador, mismo filtro que `plot-market-panel.tsx:285` sobre el JSON real: `[]` (ninguna se muestra).
- Consola del streamer en Chromium 360 px con el JSON real de `?plotBroadcaster=123` y `tests/fixtures/plot-manager-harness.tsx`: `MANAGER TEXT "@streamerCreating\nWho wins?\n\nCreating the market on Solana…\n\nWin\nLose\n@streamerCreating\nWho wins?..."`, `data-stage` = `Creating` en las dos tarjetas, único botón `Create market`. Captura: `<scratchpad>/manager-360.png` (script `<scratchpad>/ui.mjs`).
- Conclusión de estado: la vencida hace 3 h y la recién creada se ven igual para el feed, el streamer y el espectador; ninguna sale del feed (`chain_settled_at` NULL).
- No probado: la vista del espectador renderizada en navegador (se evaluó el filtro sobre el JSON real, no `PlotMarketExperience` completo).
