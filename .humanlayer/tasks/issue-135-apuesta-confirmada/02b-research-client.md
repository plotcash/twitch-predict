---
date: 2026-12-07
git_commit: 3a4c51602ee107f28f7e94c312a0c03a0309dee3
branch: agent/issue-135-mostrar-la-apuesta-y-el-pozo-apenas-la-r-ofuo
repository: twitch-predict (plotcash)
topic: "Cliente: polling, sesion y estado optimista (preguntas B4-B6)"
type: research
tags: [research, client, polling, session, bet-flow, ui-states]
status: complete
---

# Research Question
B4. Que pollers existen en el cliente, intervalos, pausa con pestana oculta, disparo a demanda, y si hay canal push.
B5. Como fluye una apuesta en el cliente (firma, submit, respuesta, estado local/optimista, "pendiente", limpieza) y que textos muestran las cards.
B6. Como se valida la sesion hoy y como se entera el cliente de una invalidacion.

# Summary
- Todo es polling con `poll()` (pausa en pestana oculta, reanuda al volver). No hay SSE/WebSocket/long-poll en `src` (solo el parseo SSE de `src/lol/opgg-mcp.ts:224-233`, ajeno a la app).
- Feed+cuenta: 10 s (`plot-market-panel.tsx:133`). Con operacion pendiente, `reconcileIntent` cada 2 s las primeras 15 veces y luego cada 10 s (`:153`).
- La apuesta se persiste localmente (`IntentState` en `stateStore`) antes de enviar; no hay "pozo optimista": el pozo y la posicion solo cambian cuando la cuenta/feed se releen tras `confirmed`.
- "Pendiente" = `BusyNote` "Placing/Confirming your bet: ..." mientras `stage` es `submitting|submitted`; se limpia cuando el stage pasa a `confirmed|failed|expired_absent`.
- Sesion: `GET /api/account/me` cada 10 s; un 401 con el mismo token enviado => `ended` => AuthGate con "Your session ended. Sign in again.". No hay push de invalidacion.

# Detailed Findings

## B4. Pollers: todos por `poll()`, 10 s por defecto, sin push
- `poll(task,delay,firstDelay)` (`src/ui/lib/poll.ts:5-18`): el siguiente run empieza `delay()` ms despues de terminar el anterior; si `document.hidden` no corre y registra `visibilitychange`, al volver corre una vez de inmediato (`:8,:13`); errores de la tarea se tragan (`:10`). Devuelve `stop`.
- Tabla (todos con `poll`, salvo indicados):
  - Feed + cuenta on-chain + intent: `plot-market-panel.tsx:121-134`, 10 s; `controller.refresh(first?5000:0,...)` si hay wallet, si no `loadPublic()`. Reinicia al cambiar `snapshot.wallet`.
  - Reconcile de intent pendiente: `plot-market-panel.tsx:140-155`, primer run a 1000 ms, luego 2 s las primeras 15 comprobaciones y 10 s despues; solo si `snapshot.wallet&&pending`; salta si `working.current`.
  - Estado del bounty firmado: `plot-market-panel.tsx:157-180`, 2 s x15 y luego 10 s; se detiene (`stop()`) al dejar de esperar.
  - Sesion `GET /api/account/me`: `mobile-app.tsx:52` (`useSnapshot`), 10 s; con cola `queued` si ya hay una en curso (`:38-39,:50`).
  - Cuenta del header (`/api/plot/v1/account`): `mobile-app.tsx:130-148`, 5 s en la pagina wallet y 10 s en otras; NO corre en `bets` salvo que sea streamer (`:135`, comparte lectura con el panel); acepta solo `readStatus==='finalized'` (`:140`).
  - Manager del streamer: `plot-streamer-manager.tsx:74`, 3 s si `settling`, si no 10 s.
  - Bot de chat (config streamer): `components/streamer-config.tsx:24`, 5 s.
  - Overlay/lista del streamer: `streamer-app.tsx:13`, `setInterval` de 10 s SIN `poll()` (no se pausa con pestana oculta), `PlotHttpReadClient.markets()`.
  - Sin `poll()` (setTimeout recursivo propio): top-up de tarjeta cada 4 s (`plot-market-panel.tsx:184-200`, `TOP_UP_POLL_MS`), fondeo (`plot-funding-panel.tsx:116,146`), `usdc-purchase-panel.tsx:45`, `phantom-funding.tsx:30-31` (3 s).
- A demanda: tras terminar un intent, `applyIntent` llama `refresh()` si el stage es final (`client-controller.ts:269-274`); `run()` hace `refresh()` en error (`plot-market-panel.tsx:204-207`); evento `window` `market-account-changed` fuerza la relectura del header (`mobile-app.tsx:146`), emitido solo desde `usdc-purchase-panel.tsx:54` y `provider-purchase-panel.tsx:71` (compras), no desde apuestas.
- Push: no encontrado (grep de `EventSource|WebSocket|text/event-stream|onAccountChange|logsSubscribe` en `src`: solo `src/lol/opgg-mcp.ts`).
- Testing patterns: `tests/poll.test.ts:5-22` (timers simulados, pausa oculta, reanudacion, `stop`). Presupuesto de requests: `tests/perf-budget.ts:14` y `tests/perf.e2e.ts`. Sin test de los intervalos concretos del panel.

## B5. Flujo de la apuesta: persistida, sin pozo optimista, pendiente por stage
1. Tap en opcion -> `setSelection` + `controller.warmPrediction` (`plot-market-panel.tsx:~330` en `onChoose`; `client-controller.ts:~279-286`). Confirmar en `BetSheet` -> `placeBet` (`:243-248`) cierra la hoja y llama `run(submitBet)`.
2. `submitBet` (`:233-241`): `setPlacing({marketIdentity,option,amount})` (estado local previo a firmar), `prepare` -> `controller.preparePrediction` (`client-controller.ts:289-312`) -> `startIntent` (`:315-319`) guarda `IntentState` stage `preparing`->`prepared` y llama `POST /api/plot/v1/intents` con `Idempotency-Key` (`plot-intent-client.ts:23-27`).
3. `controller.signAndSubmitIntent(onSigned)` (`client-controller.ts:323-325`):
   - Phantom: `PlotIntentController.signAndSubmit` firma, guarda stage `submitting`, llama `onSigned` y `POST .../submit` con `{transaction}`; stage = `confirmed` si la respuesta trae `status==='confirmed'`, si no `submitted` (`plot-intent-client.ts:73-83`).
   - Wallet gestionada: `ManagedIntentClient.signAndSubmit` (`src/plot/managed-wallet.ts:~150-172`): `executeInstructions`, guarda `providerRef` y stage `submitting`, luego `signature=hash`, `POST .../submit` con `{signature}`; mismo mapeo `confirmed|submitted`.
   - `onSigned` en el panel: `setSnapshot(signed); setPlacing(null)` (`:240`), o sea "Placing" pasa a "Confirming" en cuanto hay firma.
4. Respuesta del submit: solo se usa `status` (`IntentStatus = prepared|submitted|confirmed|failed|expired_absent`, `plot-intent-client.ts:5,28-31`); no vuelven pozo, posicion ni saldo. Tras `confirmed`, `applyIntent` hace `refresh()` (cuenta+feed) y recien ahi `position`/pozo cambian (`client-controller.ts:269-274`).
5. Estado local: `placing` (React), `intentCache` y el `IntentState` persistido en `stateStore` (`plot.intent.v1.<scope>`, `plot-intent-client.ts:49-51`), restaurado en `loginWithSession` (`client-controller.ts:179-187`). `intentPending` = stage `submitting|submitted` (`plot-action-guards.ts:15`) bloquea nuevas apuestas (`enabled` en `:317`, `blocked={pending}`). `src/ui/components/optimistic-incentive.tsx` NO es estado optimista de apuestas: es el bloque de bounty de Byte (`IncentiveBar/Result/Sheet`).
6. Limpieza: `reconcileIntent` (`client-controller.ts:328-330`) -> `POST .../reconcile`; `failed|expired_absent` muestran error "Your last bet was not placed and your balance was not charged. You can try again." (`plot-market-panel.tsx:148-151`); un error tras firmar con `signature` no se muestra como fallo (`:209-212`).
7. Posicion en la card: `chosenOutcome`/`chosenStake` salen de `account.positions` (`:312`), es decir de la lectura on-chain de cuenta, no del intent. La card no tiene campo de "pendiente"; `readStatus:'confirming'` existe en `PlotAccount` (`plot-account-client.ts:1`) y el saldo solo se usa si es `finalized` (`accountFinalized`, `plot-action-guards.ts:5`).
- Textos exactos (pendiente), `BusyNote` con `role="status"` + `Loader2` 14 px (`list-state.tsx:8`):
  - Sobre la card del mercado: `Placing your bet: {monto} {SIMBOLO} on {opcion}…` o `Confirming your bet: {monto} {SIMBOLO} on {opcion}…` (`plot-market-panel.tsx:296-297,:316`; `opcion` cae a `your option`).
  - Si el mercado no esta en el feed visible: `Placing your bet…` / `Confirming your last transaction…` (`:310`).
  - Bounty: `Adding your bounty: {monto} on {label}…`; `Registering your bounty with Byte…`; `Bounty added: {monto} on {label}.`; `Byte did not record this bounty. We're getting your {monto} back; no action needed.`; `Your bounty was not added. Nothing was charged; you can try again.` (`:30-37,:317-318`).
  - `Could not prepare your bet. Nothing was charged.` (`:26`).
  - `Connecting your Plot wallet…` (`:54`).
- Textos card de mercado (`components/plot-market-card.tsx`): estado de cabecera `Confirming|Open|Resolved|Canceled|Closed` (`:50`); pozo `{total|Confirming} {SIMBOLO} at stake` (`:62`); porcentaje `—` si no hay dato (`:52-54`); en la opcion elegida `you bet {monto} {SIMBOLO}` si stake>0 (`:111`); `Market canceled · Bets refunded` (`:79`); `Market result: winner {X} · lost {Y}` (`:80`); tilde en el ganador (`:108`).
- Textos card de resolucion (`components/plot-resolution-card.tsx`), usada en pestana "My bets" (`plot-market-panel.tsx:327-329`):
  - Pendiente/abierta (`:50-61`): `Your choice`, `Bet {monto} {SIM}`, `Status`: `Open · awaiting close` o `Awaiting resolution`.
  - Resuelta/cancelada: cabecera `Resolved on Devnet` / `Resolved` / `Canceled · Refund` (`:90`); por opcion `Won`/`Lost`/`Voided` con icono Check/X/Minus (`:97-104`); `Official result: {X} · lost {Y}` (`:107`).
  - Resultado personal (`:66-77,:116-126`): encabezado `Payout pending` | `Confirming settlement on-chain` | `Bet refunded · No gain or loss` | `Your net profit` | `Your net loss` | `No gain or loss`; neto `{+|−}{monto} {SIM}` (menos tipografico U+2212, `:27`); si no hay cobro aun: `Confirming your payout on Solana…` o `{paidBy} sends it to your wallet automatically.`
  - Recibo: `Your choice`, `Your bet`, `Total payout (includes stake)` (o `Total payout (refund)` si cancelado), `Net`; valor `Confirming` (PLOT) o `Pending` (venue Byte) mientras `payout===null` (`:36-37,:128-137`); `Streamer / treasury fee` (o `Included by {paidBy} in the payout`).
  - Entrega (`:38-44,:138`): `{Payout|Refund} added to your balance`, `Sending your {payout|refund} to your balance…`, `Paid to your wallet`, `Refunded to your wallet`, `Sending your refund to your wallet…`.
  - `confirmed` de la card = `accountFinalized(account)&&market.chainStatus===position.chainStatus` (`:27`).
- Otros textos de lista: `Loading markets…`, `Loading your bets…`, `No bets yet.`, `We could not load your bets.` (`:331,list-state.tsx:10`).
- Tokens de DESIGN.md relevantes: `--accent #ff9c78` para feedback/`.phone-feedback` (`BusyNote` lo usa, DESIGN.md "Estados"); `BusyNote` = "una linea con `Loader2` de 14 px" (DESIGN.md §5 Estados de lista); error `#ffbaad` sobre `#ff8d7410` (`.phone-error`); tonos `--choice-rgb`/`--choice-ink`: positive `89 210 155`/`#91e9bd`, negative `255 108 127`/`#ff9aa8`; liquid metal `#42c98a`/`#ff646f`; texto secundario `#b6b1ad`, terciario `#8f8a86` (minimo de contraste); incentivo `--incentive-rgb 245 196 81`, `--incentive-ink #ffd77a`; resolucion: separar mercado vs personal, apuesta/cobro total/neto con unidad, `+` y `−` (DESIGN.md §7); movimiento `ease-in-out`, `prefers-reduced-motion` deja forma y texto (DESIGN.md §5, §8); areas tactiles 44 x 44. No hay token propio de "pendiente": usa `--accent`. Definicion CSS de `.phone-busy`: no encontrada en `src/ui/*.css` (grep).
- Testing patterns: `tests/plot-managed-actions.test.ts:109-170` (intent gestionado: firma una vez, anunciado al firmar, stage segun status del servidor), `tests/plot-intent-client.test.ts`, `tests/plot-managed-rollback.test.ts`, `tests/plot-managed-warm.test.ts`; E2E `tests/managed-app.e2e.ts`, `tests/resolution.e2e.ts`. Tests unitarios del texto de las cards: no encontrados (solo E2E).

## B6. Sesion: `/api/account/me` cada 10 s, 401 => sesion terminada
- Endpoint `GET /api/account/me` (alias `/api/points/me`) (`src/cloud/app.ts:218`) -> `accounts.me(token)` (`src/cloud/accounts.ts:28-39`): una sola sentencia que solo lee sesiones dentro de `idleMs` y `maxMs` y renueva `last_used_at` como mucho cada `touchMs`; si no, `SessionError('Invalid session. Sign in again.')`.
- Politica `src/cloud/session-policy.ts:12-15`: por defecto idle 720 h, max 2160 h (`:3-4`), `touchMs=min(1h, idle/2)`; env `PLOT_SESSION_IDLE_HOURS`/`PLOT_SESSION_MAX_HOURS`; ver `docs/account-sessions.md`.
- Cliente: `useSnapshot` (`mobile-app.tsx:37-52`) corre `client.me()` cada 10 s (`poll`) y a demanda via `refresh` (tras login, follow, desconectar, etc.). `sessionEnded(sent,error,current)` (`src/ui/lib/session-end.ts:8-11`) es true si se envio token, el error es 401 y el token actual es null o igual al enviado; entonces `setEnded(true)` salvo `loggingOut.current` (`mobile-app.tsx:48,:21-22`). `client.me()` borra el token en 401 (`session-end.ts` comentario).
- Al terminar: `signedIn` false -> `AuthGate notice="Your session ended. Sign in again."` (`mobile-app.tsx:184`, `SESSION_ENDED_NOTICE` `session-end.ts:1`); y se llama `endProviderSession(managed.logout)` una vez (`mobile-app.tsx:~121-126`). Un error no-401 no equivale a sesion cerrada: `ErrorState` con retry (`:183`).
- Logout propio: `POST /api/account/logout` + `managed.logout()`, borra `pointsToken`, `previousPointsToken`, `plotLoginMethod` y `plot.session.v1.*` y hace `location.replace('/app')` (`mobile-app.tsx:76-84`; servidor `app.ts:216`, `accounts.ts:48-49` borra la fila).
- Cerrar otras sesiones: `POST /api/account/sessions/close-others` (`app.ts:217`, `accounts.ts:41-47` borra las demas filas y cuenta las validas); la UI muestra `closedMessage(closed)` (`src/ui/lib/other-devices.ts:2`); en el otro dispositivo el cierre se detecta solo en el siguiente `me()` (<=10 s) por 401.
- Cambio de rol: el rol (`isStreamer`, `streamerChannels`) viene en cada respuesta de `me()` (`accounts.ts:25-28`) y el render alterna `PlotStreamerManager`/`PlotMarketPanel` segun `isStreamer` (`mobile-app.tsx:~186-188`). `canBet={!isStreamer}`.
- Invalidacion de wallet distinta: `WalletNotice` cubre "otra wallet", `logged-out` (`Your wallet session ended. Sign in again to bet.`) y error (`plot-market-panel.tsx:50-54`).
- Push de invalidacion: no encontrado; el cliente se entera solo por 401 en polling o en la siguiente accion (`mobile-app.tsx:93-95` trata 401 de close-others con `onRefresh`).
- Testing patterns: `tests/session-end.test.ts`, `tests/session-expiry.test.ts`, `tests/session-query.test.ts`, `tests/session-close-others.e2e.ts`.

# Code References
- `src/ui/lib/poll.ts:5-18`; `src/ui/plot-market-panel.tsx:121-155,157-180,233-248,296-318,327-329`
- `src/ui/mobile-app.tsx:37-52,130-148,184`; `src/ui/streamer-app.tsx:13`; `src/ui/plot-streamer-manager.tsx:74`; `src/ui/components/streamer-config.tsx:24`
- `src/plot/client-controller.ts:227-274,289-330`; `src/plot/plot-intent-client.ts:5-11,23-90`; `src/plot/managed-wallet.ts:126-200`; `src/plot/plot-action-guards.ts:5-17`; `src/plot/plot-account-client.ts:1`
- `src/ui/components/plot-market-card.tsx`; `src/ui/components/plot-resolution-card.tsx`; `src/ui/components/list-state.tsx:8`
- `src/ui/lib/session-end.ts`; `src/cloud/accounts.ts:28-49`; `src/cloud/session-policy.ts`; `src/cloud/app.ts:216-218`
- `DESIGN.md` secciones 3, 5 (Estados de lista), 7, 8, 9

# Open Questions
- Numeros de linea de `managed-wallet.ts` (`signAndSubmit`) y de `onChoose` son aproximados (`~`); verificar antes de citar.
- Definicion CSS de `.phone-busy`/`.phone-feedback`/`.phone-spin` no localizada en `src/ui/*.css`; falta confirmar donde vive.
- Origen exacto del cierre de `streamer-app.tsx` (overlay): no se verifico si esta pantalla sigue en uso.
- Lectura de cuenta del servidor (commitment `finalized` vs `confirmed`) esta en la seccion A, no cubierta aqui.
