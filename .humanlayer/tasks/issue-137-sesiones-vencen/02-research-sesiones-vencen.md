---
date: 2026-12-06
git_commit: e87444a
branch: agent/issue-137-las-sesiones-no-vencen-ni-se-pueden-cerr-muzo
repository: plotcash/twitch-predict
topic: Ciclo de vida de sesiones de cuenta, web y tests
type: research
tags: [sessions, accounts, migrations, mobile-app]
status: complete
---
# Research: sesiones de cuenta

## Research Question
Ver `01-research-questions-sesiones-vencen.md` (preguntas 1-8).

## Research Methodology
Tres `rstack:factory-researcher` en paralelo: A backend (1-4) → `02a-research-backend.md`; B web (5-7) → `02b-research-web.md`; C tests (8) → `02c-research-tests.md`. Sin `.codegraph/` en el repo: grep y lectura directa.

## Summary
- `account_sessions(namespace, token_hash, account_id, created_at)`: PK `(namespace,token_hash)`, FK CASCADE, índice por cuenta (`migrations/012-identity.sql:16-21`). Sin vencimiento ni último uso; ninguna otra migración la toca.
- Escritura solo en `login()` (`accounts.ts:42-53`); borrado solo en `logout` (esa sesión) y CASCADE de la cuenta. `me()` es un único SELECT con JOINs; `tests/session-query.test.ts:19-28` exige ≤1 query en `/api/account/me` y ≤2 en `/api/plot/v1/account`.
- Token: 32 bytes hex, sha256 en la base, viaja como `Authorization: Bearer`, se guarda en `localStorage.pointsToken`.
- Token inválido → `SessionError` → 401 `{error:'Invalid session. Sign in again.'}` (vacío: `'Sign in to continue.'`). Sin códigos tipados.
- Worker: loops con lease (`worker.ts:21-55`); limpieza oportunista de `auth_challenges` (`auth.ts:11`) y `oauth_flows` (`oauth-flows.ts:8`). Nada barre sesiones.
- Config: `cloudConfig` valida pocas vars; el resto se lee en el punto de uso con helpers `limit`/`count` que lanzan `Invalid <KEY>` (`plot/runtime.ts:59`); `.env.example` las lista.
- Migraciones: todas en una transacción con advisory lock, orden léxico; API y worker migran al arrancar; durante el deploy el código viejo corre contra el esquema nuevo. Patrones previos: `ADD COLUMN ... NOT NULL DEFAULT` (014, 016, 020).
- Web: 401 se trata como "sin cuenta" (`mobile-app.tsx:38`) y muestra `AuthGate` sin mensaje. Logout conserva las operaciones pendientes por wallet (claves `plot.*.v1.<scope>`), y un 401 tampoco las toca.
- Perfil: filas `.phone-connected-row`, botón `.phone-logout`; sin confirmaciones; `Sheet` existe para diálogos.
- Tests: `withDatabase` (namespace aleatorio), sesiones con `walletLogin`, `withServer(cloudApp(...))`, `countQueries`; envejecer datos con `UPDATE ... now()-interval`; E2E 360 px con `test.use({viewport:{width:360,height:800},isMobile:true,hasTouch:true})`; dos dispositivos con `browser.newContext()` y el mismo wallet (`tests/auth.e2e.ts:3-13`); login con `signIn(page)` (`tests/fixtures/phantom.ts:18`).

## Detailed Findings
En `02a-research-backend.md`, `02b-research-web.md` y `02c-research-tests.md`.

## Open Questions
- No hay reloj inyectable en `Accounts`; las pruebas de tiempo existentes envejecen filas con SQL.
