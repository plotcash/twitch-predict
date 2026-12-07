---
date: 2026-12-07
git_commit: aaa11e1
type: research
status: complete
---
# Síntesis del research (estado actual, sin recomendaciones)
Detalle: `02-research-creacion.md` (estados, reconciliación, migraciones), `02-research-feed.md` (feed, UI, reproducción), `02-research-operacion.md` (ambiguous, logs, health, tests).

## Hechos clave
1. Un mercado Byte sin `provider_market_id` recibe `chainStatus:null`, `venue:null`, `twitchStatus:'open'` (`phase` por defecto) y el feed lo devuelve mientras `chain_settled_at IS NULL` (`src/markets/read.ts:10`). Reproducido con `cloudApp` real (`02-research-feed.md`): el vencido y el reciente son idénticos salvo fechas. La consola del streamer los muestra "Creating"; el espectador filtra por `open|locked` en `plot-market-panel.tsx:285` pero el JSON público y el chat/otros consumidores no.
2. **El código ya contiene la terminal para "nunca creado"**: `reconcileTwitchMarket` (`src/cloud/plot/twitch.ts:89`) hace `settle('never_created')` (pone `chain_settled_at`, NO cambia `phase`) cuando `exists()` es falso y `now>=close+60 s`, y emite `market_settled{never_created}`. Un mercado así sale del feed 2 h después del cierre (`read.ts:10`). Que los 16 mercados sigan en el feed >13 h tras el cierre implica que `chain_settled_at` sigue NULL, es decir que ese camino no se ejecuta o falla para ellos en producción. Causas posibles que el código permite (no verificadas en producción):
   - `lifecycleFor(chain,m)` llama `providers.get(m.provider_id)`, que lanza `ProviderError 503` si el provider de la fila no está registrado en el worker (`src/markets/registry.ts:16-20`); el error se captura por mercado y queda como `source_error='Market reconciliation unavailable'` (`twitch.ts:132-134`, `worker.ts:55`). `market-view-worker` salta esos providers (`views.ts:20`) → sin vista → `chainStatus:null`.
   - El worker `twitch-worker` no corre o no tiene el lease (`canRun`), o un mercado anterior en el orden bloquea el ciclo.
   - La fila tiene un `provider_id` distinto de `byte-usdc-devnet`, así que `exists` consulta otro adapter.
3. Para `ambiguous:` y `rejected:` la fila de comando no se reenvía nunca (`landed()` siempre true, `lifecycle.ts:112`); solo se resuelven con `scripts/byte-ambiguous.ts` (`associate`/`absent`). `rejected:` no tiene camino de resolución.
4. Falla de creación sin firma (rechazo 4xx, 409/422, `partner.config()`): se reintenta a los 120 s mientras `now<close+60 s` y `close>now+15 s`; el error solo queda como `source_error='Market reconciliation unavailable'` y en el log `PLOT market advance unavailable` del camino del streamer. No hay log por mercado ni evento de analytics para esa falla (sí `byte_create_ambiguous`, `byte_create_mismatch`, `market_create_ambiguous`).
5. `/api/health` expone `ok, service, marketMode, network, protocol, worker, sourceError, sourceCheckedAt` (`app.ts:120`); shape testeado en `tests/request-limits.test.ts:99`.
6. #129 está cerrado (PR #143) y `read.ts` en `main` no tiene otras ramas abiertas que lo toquen. No hay endpoint de operador para anular un mercado.
7. `phase` es text sin CHECK; `plot_chain_commands.signature/decision` texto libre; migraciones deben ser aditivas y compatibles con el código anterior.
8. Tests: unit con `tests/fixtures/byte-transport.ts` (`failNext.create`), `withDatabase`, siembra por INSERT directo; E2E de feed `tests/market-feed.e2e.ts` siembra con provider `solana-devnet`; ningún E2E siembra un Byte sin `provider_market_id`.

## Abierto (requiere producción)
- Estado real de los 16 mercados (`provider_id`, `chain_settled_at`, fila de `plot_chain_commands`) y salud del worker en producción: lo consulta el dueño.
