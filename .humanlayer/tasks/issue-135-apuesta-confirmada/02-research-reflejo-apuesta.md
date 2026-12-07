---
date: 2026-12-07
git_commit: 12b9ecf
branch: agent/issue-135-mostrar-la-apuesta-y-el-pozo-apenas-la-r-ofuo
repository: plotcash/twitch-predict
topic: Cómo llega hoy una apuesta y el pozo a la UI (commitment, submit, polling, sesión, harness)
type: research
tags: [solana, commitment, polling, managed-intents, e2e, perf]
status: complete
---

# Research · reflejo de apuesta y pozo

## Research Question
Preguntas 1–8 de [`01-research-questions-reflejo-apuesta.md`](01-research-questions-reflejo-apuesta.md).

## Research Methodology
Tres `rstack:factory-researcher` en paralelo por área: servidor ([02a](02a-research-server-reads.md)), cliente ([02b](02b-research-client.md)) y tests/harness ([02c](02c-research-tests.md)). Este archivo sintetiza; el detalle y las citas `file:line` están en cada uno.

## Summary
- **Servidor PLOT lee todo en `finalized`** (`solana.ts:274,281-295`) y devuelve `readStatus:'finalized'` fijo; una apuesta PLOT confirmada no aparece en la cuenta ni en el pozo hasta finalizar. Byte lee en `confirmed`, tiene `readStatus:'confirming'` y pozos desde la API de Byte.
- **Feed** = SQL sobre `plot_market_views`, rellenado por un worker cada 1 s (lecturas `finalized` para PLOT), con caché en memoria de 1 s. Sin campo de pendiente.
- **`ManagedIntents.submit`** bloquea la fila (`FOR UPDATE`) y hace `getTransaction(finalized)` y luego `getTransaction(confirmed)` en serie (`managed-intents.ts:118-119`). Estados `prepared|submitted|confirmed|failed`; `submitted→confirmed/failed` solo por `reconcile` (finalized). Una tx confirmed que nunca finaliza queda `submitted` para siempre; PLOT gestionado no tiene worker de reconcile (Byte sí).
- **Cliente**: todo es `poll()` (pausa en pestaña oculta). Feed+cuenta 10 s, `/api/account/me` 10 s, cuenta del header 5/10 s (solo acepta `finalized`), reconcile del intent pendiente 2 s ×15 y luego 10 s, overlay del streamer `setInterval` 10 s sin pausa. Sin push (SSE/WS) en ningún lado.
- **Apuesta en el cliente**: `IntentState` persistido; "pendiente" = `BusyNote` "Confirming your bet: …" mientras el stage es `submitting|submitted`. El submit devuelve solo `status`; la card toma la posición de `account.positions` (lectura on-chain), no del intent; no hay pozo/posición optimista. Al terminar el intent se hace `refresh()`.
- **Sesión**: 401 de `/api/account/me` con el mismo token → "Your session ended. Sign in again.". Rol viene en cada `me()`. Cierre de otras sesiones se detecta solo en el siguiente `me()`.
- **Harness**: E2E sin cadena (provider fixture, `page.route` sobre `/api/plot/v1/**`, harness React). confirmed vs finalized solo se simula en tests node con `connection` falso (`plot-managed-warm.test.ts`). Presupuesto: `appSessionApiFirst30s: 15` requests a `/api/**` en [0,30 s) de reloj virtual (`perf-budget.ts`, `perf.e2e.ts:79-96`). 360/320 con helper `fits`.

## Open Questions
- Número real del delta confirmed→finalized en devnet: no medido.
- Si el overlay del streamer (`streamer-app.tsx`) sigue en uso.
- Dónde vive el CSS de `.phone-busy`.
