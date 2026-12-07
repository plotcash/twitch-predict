---
type: research-questions
task: issue-135-apuesta-confirmada
---

# Research questions

## A · Lecturas on-chain y commitment (servidor)

1. ¿Qué commitment usa cada lectura on-chain del servidor (feed de mercados, pozos, posiciones del usuario, saldo, cobros/claims, verificación de intents)? ¿Dónde se configura, qué funciones lo reciben y qué consumidores dependen de cada una? Incluir `src/cloud/plot/solana.ts`, `chain.ts`, `market-queries.ts`, `reconcile.ts`, `src/markets/*-provider.ts`.
2. ¿Cómo funciona hoy `ManagedIntents.submit` paso a paso (`src/cloud/plot/managed-intents.ts`): qué llamadas al RPC hace, en qué orden, qué fila bloquea y cuándo, qué verifica de la transacción, qué estados escribe y cómo se pasa de "confirmada" a "finalizada" (o a fallida/expirada)? ¿Qué pasa con una transacción confirmada que nunca finaliza (fork/drop)? ¿Hay algún reconcile o worker que la revise después?
3. ¿Cómo se construye la respuesta del feed de mercados y de la cuenta (`/api/account/me` y endpoints de posiciones/pozos)? ¿Hay caché en el servidor (TTL, invalidación), qué la invalida, y qué datos de pozo y de posición viajan al cliente (campos, si existe algún campo de "pendiente"/estado de confirmación)? Los issues #129 y #132 cambiaron el feed y la lectura de cuenta: describir el estado actual en `main`.

## B · Cliente: polling, sesión y estado optimista (UI)

4. ¿Qué pollers existen en el cliente (feed, cuenta, sesión, overlay del streamer, otros)? Para cada uno: intervalo, endpoint, cómo se pausa con la pestaña oculta (`src/ui/lib/poll.ts`), si se dispara a demanda después de una acción, y dónde se inicia (`src/ui/plot-market-panel.tsx`, `src/ui/mobile-app.tsx`, `src/ui/streamer-app.tsx`, `src/plot/client-controller.ts`). ¿Existe algún canal push (SSE, WebSocket, long-poll) en el servidor o el cliente hoy?
5. ¿Cómo fluye en el cliente una apuesta desde que el usuario toca apostar hasta que la card la muestra: firma (wallet gestionada y Phantom), submit al servidor, qué respuesta vuelve, qué estado local/optimista existe (p. ej. `optimistic-incentive`), cómo se muestra "pendiente" hoy y cuándo se limpia? ¿Qué textos/estados muestra la card de mercado y la de resolución (ganador/perdedor, resultado personal, apuesta, cobro, neto)?
6. ¿Cómo se valida la sesión hoy (endpoint, frecuencia, qué pasa al detectar logout o cambio de rol, `session-policy.ts`, cierre de otras sesiones)? ¿Qué invalidación de sesión ya existe en el servidor y cómo se entera el cliente?

## C · Tests, harness E2E y medición de requests

7. ¿Cómo funciona el harness E2E (Playwright config, `scripts/with-postgres.sh`, cómo se simula la cadena/RPC/wallet en E2E — mocks, devnet, validator local, "mock isolation"), y cómo se mide hoy el presupuesto de requests en `tests/perf.e2e.ts` / `tests/perf-budget.ts` (qué cuenta, ventana de 30 s, valores actuales)? ¿Hay forma de simular commitments `confirmed` vs `finalized` y de medir tiempos en el harness? ¿Qué tests unitarios cubren `managed-intents`, `solana.ts`, `poll.ts`?
8. ¿Qué patrones de tests E2E a 360/320 px existen (p. ej. `mobile-responsive.e2e.ts`, `managed-app.e2e.ts`), cómo se loguea un viewer y cómo se hace una apuesta gestionada en E2E, y dónde se guardan capturas?

## Key Context Pointers

- `src/ui/plot-market-panel.tsx:133`, `src/ui/mobile-app.tsx:42,118`, `src/ui/streamer-app.tsx`, `src/ui/lib/poll.ts`, `src/plot/client-controller.ts`
- `src/cloud/plot/solana.ts:212-214`, `src/cloud/plot/managed-intents.ts:115-118`, `src/cloud/plot/reconcile.ts`, `src/cloud/plot/chain.ts`, `src/cloud/session-policy.ts`
- `tests/perf.e2e.ts`, `tests/perf-budget.ts`, `tests/poll.test.ts`, `tests/optimistic-incentive.test.ts`, `tests/plot-managed-*.test.ts`, `playwright.config.ts`, `scripts/with-postgres.sh`
- `.humanlayer/tasks/issue-132-*` (lectura de cuenta acotada), issue #129 (feed sin RPC en el request)
- `AGENTS.md`, `DESIGN.md`, `.agents/skills/responsive-design/SKILL.md`
- Librería: `@solana/web3.js` (commitment `processed`/`confirmed`/`finalized`, `getSignatureStatuses`, `getTransaction`, `onAccountChange`/websocket subscriptions)
