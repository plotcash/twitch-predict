---
date: 2026-12-04
git_commit: 99cccaf334de307fa028784a12b51ec39437fe18
branch: agent/issue-63-qr-no-activa-seguimiento-automatico-yu8d
repository: ram4-dev/twitch-predict
topic: QR del overlay, entrada a la app por ?channel= y seguimiento de streamer
type: research
tags: [qr, follow, login, mobile-app]
status: complete
---

# Research: QR → app → seguimiento

Síntesis de dos investigadores (preguntas en `01-research-questions-qr-seguimiento.md`). Solo estado actual.

## Summary
- El QR del overlay (`/overlay/twitch/<login>`) y el link/QR descargable del streamer apuntan a `${origin}/app?channel=<login>#markets` (`src/ui/streamer-app.tsx:13,15`, `src/ui/components/streamer-config.tsx:40`). `/s/twitch/<login>` y `/join/...` redirigen 302 a esa misma URL (`src/cloud/app.ts:221-225`). Esto se introdujo en fcd136b (2026-11-28), un día después de crear el issue.
- La app (`src/ui/mobile-app.tsx`) ya tiene auto-follow: lee `?channel=` (línea 95), cae a `sessionStorage['plotSharedChannel']` (96, escrito en 125) y un efecto (144-146) llama `POST /api/channels` cuando hay identidad (`hasPointsIdentity`), luego borra `plotSharedChannel`. Si falla, muestra `Could not follow @x: …` en `message`.
- Sin sesión: `AuthGate` (152). Tras login Phantom/managed, `onSignedIn` hace refresh, página `bets` y deja `?channel=<c>#markets`. Con sesión: `PlotMarketPanel` con `initialQuery` = canal (prefilla el buscador; `plot-market-panel.tsx` filtra por `plotChannelMatches`). Si la cuenta es streamer, se muestra `PlotStreamerManager` y el canal se ignora (155).
- Vuelta de Twitch/Google (`twitch_ticket`/`google_ticket`): reconstruye `?channel=…#markets` y página `bets` (132). Los callbacks del servidor descartan el canal (`/app?twitch_ticket=…#profile`, `app.ts:180`; `google_ticket` `app.ts:134`); el canal sobrevive solo por sessionStorage. `AuthGate` solo inicia Twitch/Google vía `?connect=`.
- Vuelta de Phantom móvil (`phantom_state`): `mobile-app.tsx:123` hace `replaceState` a `#profile` y `setPage('profile')`; el canal sobrevive por sessionStorage, el follow ocurre pero el usuario aterriza en Perfil, no en mercados.
- No existe UI de "seguir": no hay botón ni lista; `GET /api/channels` es público. `followed_channels` (`migrations/012-identity.sql:27-30`) tiene PK `(namespace, login)` sin `account_id`: el seguimiento es global del despliegue (alimenta `accounts.channels()`, unión con streamers), no por usuario. `POST /api/channels` exige bearer válido pero no lo guarda (`accounts.ts:73-74`). `AppSnapshot.followed` (`mobile-app-data.ts:4`) no se rellena fuera del demo.
- Mientras `AuthGate` está visible no hay ninguna mención del canal al que se quiere entrar.

## Testing patterns
- `tests/share-channel.e2e.ts:4` decodifica el QR con jsQR (URL exacta). `tests/streamer-web.e2e.ts:12,21,36` (QR compacto, buscar canal no registra follow, QR a 360/700 px). `tests/streamer-onboarding.e2e.ts` (shareUrl, descarga). `tests/cloud.test.ts:67` y `tests/identity.test.ts:30` cubren `POST /api/channels`.
- **No hay ningún e2e del auto-follow ni de `plotSharedChannel`, ni de que `channel` sobreviva a un login.**
- Sesión en e2e: mocks (`localStorage.pointsToken='fixture'` + `page.route('**/api/account/me')`, `tests/managed-app.e2e.ts:35`, `streamer-onboarding.e2e.ts:11`); real con Phantom falso `tests/fixtures/phantom.ts:18` (`signIn(page)`); Twitch con OAuth interceptado (`tests/social-entry.e2e.ts:9-20`). Servidor: `scripts/e2e-server.ts`; comando `bash scripts/with-postgres.sh npx playwright test`.

## Design system
`DESIGN.md`: Ember `#080808`, texto `#f4f0ed`, secundario `#b6b1ad`, terciario `#8f8a86`, acento `#ff9c78`; Inter 13–14 px; base 4 px; botones de opción 8 px, otros controles 999 px; táctil ≥44 px; reutilizar `PhoneGlass`, `Button`, `phone-*`, `list-state.tsx`. UI en inglés, sentence case. Mobile-first 360/320 px (`AGENTS.md`).

## Open Questions (del research)
- Qué debe significar "seguir" para el usuario (hoy es global y sin UI).
- No se leyó `ManagedLoginButton`/OTP ni si recarga la página.
