---
type: research-questions
task: issue-130-costo-fijo-request
---

# Research questions

## A. Límite de requests
1. ¿Cómo funciona hoy el límite de requests de la API? Todos los lugares que llaman a `Database.allowRequest` (nombre, tope, ruta y orden respecto de otros middlewares), el esquema y las migraciones de `plot_private.request_limits`, qué pasa cuando la base falla y qué tests existen.
2. ¿Cómo se despliega la API? Cantidad de procesos o instancias de API y worker, qué hay delante (Cloudflare, proxy, `trust proxy`), qué IP de cliente ve Express y qué headers llegan (`cf-connecting-ip`, `x-forwarded-for`).

## B. Sesión y perfil
3. ¿Cómo se resuelve hoy la sesión de un request? `Accounts.me`/`profile`, el esquema de `account_sessions`, `account_identities`, `identity_roles` y tablas relacionadas (índices, columnas como created_at/expires), y **todos** los llamadores de `me`/`profile`/`ownsWallet`, con los campos del perfil que usa cada uno.
4. ¿Qué operaciones cambian lo que devuelve la sesión o el perfil? Cerrar sesión, desvincular identidades, vincular, cambio de rol de streamer (quién escribe `identity_roles` y desde qué proceso: API, worker, scripts, SQL), borrado de cuentas, cambio de wallet.

## C. Caché HTTP de la config
5. ¿Qué devuelve cada endpoint de config (`/api/plot/v1/config`, `/api/plot/v1/packages`, `/api/managed-wallet/config`, `/api/google/config`, `/api/twitch/config`, `/api/auth/config`)? ¿Depende del request (origin, host, usuario, env, tiempo)? ¿Cómo y cuándo lo pide la web (qué bloquea el primer render de `/app`)? ¿Cómo se ponen hoy los headers de caché, incluidos los assets estáticos, y qué configuración de Cloudflare o de caché hay en el repo?

## D. Medición y tests
6. ¿Qué infraestructura de tests hay para la app cloud con base real (`scripts/with-postgres.sh`, helpers que arman `cloudApp` con `Database`, cómo se crean sesiones en tests)? ¿Hay alguna forma de contar queries o interceptar `pg`? ¿Cómo son los E2E (`tests/*.e2e.ts`)?
7. ¿Qué hace `/api/health` exactamente (queries, campos) y qué tests lo cubren? ¿Dónde está la base de producción respecto de la API (misma VM, Supabase, pooler) según `deploy/` y la config?

## Key Context Pointers
- `src/cloud/app.ts`, `src/cloud/database.ts`, `src/cloud/accounts.ts`, `src/cloud/provider-router.ts`, `src/cloud/server.ts`, `src/cloud/worker.ts`
- `migrations/`, `deploy/`, `scripts/with-postgres.sh`, `tests/`
- `AGENTS.md`, `docs/issue-workflow.md`
- Producción: https://plot.cash (`/live`, `/api/health`)
