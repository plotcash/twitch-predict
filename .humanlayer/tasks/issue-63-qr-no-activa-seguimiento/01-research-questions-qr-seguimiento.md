---
type: research-questions
task: issue-63-qr-no-activa-seguimiento
---

# Research questions

## A. Página pública del streamer y QR
1. ¿Cómo se sirve la ruta pública del streamer (`/s/...` o equivalente) y qué hace `src/ui/streamer-app.tsx` con `channel.view`? ¿A qué URL apunta el QR del overlay y el botón "Open Plot to participate"?
2. ¿Cómo se genera y descarga el QR en `streamer-config.tsx` (`shareUrl`)? ¿Qué URLs públicas define `src/public-paths.ts`?

## B. App móvil: entrada por `?channel=`
3. ¿Cómo lee `src/ui/mobile-app.tsx` / `mobile-entry.tsx` el query `channel` y el hash `#markets`? ¿Qué muestra hoy a un visitante sin sesión y a uno con sesión cuando llega con `?channel=`?
4. ¿Cómo funciona hoy el concepto de "seguir" a un streamer (UI, estado en cliente, llamadas a la API, tabla/columna en `src/cloud/accounts.ts` y migraciones)? ¿Qué endpoints existen y qué autenticación exigen?

## C. Login
5. ¿Cómo se dispara el login en la app (managed login, Phantom, Twitch/Google OTP)? ¿Se conserva el estado de navegación (query/hash) tras el login o redirect? ¿Qué mecanismos de "intención pendiente" existen (sessionStorage, query params, etc.)?

## D. Tests y convenciones
6. ¿Qué tests e2e/unitarios cubren QR, share-channel, streamer y follow (`tests/share-channel.e2e.ts`, `tests/streamer-*.e2e.ts`, otros)? ¿Cómo se simula sesión/login en los e2e?
7. Design system: colores, tipografía, espaciado y reglas móviles aplicables a UI de la app móvil (`DESIGN.md`, `AGENTS.md`).

## Key Context Pointers
- src/ui/streamer-app.tsx, src/ui/streamer-page.tsx, src/ui/components/streamer-config.tsx, src/public-paths.ts
- src/ui/mobile-app.tsx, src/ui/mobile-entry.tsx, src/ui/mobile-app-data.ts
- src/cloud/accounts.ts, src/server.ts, migrations/
- tests/share-channel.e2e.ts, tests/streamer-web.e2e.ts, tests/streamer-onboarding.e2e.ts
- DESIGN.md, AGENTS.md
