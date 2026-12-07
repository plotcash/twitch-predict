---
date: 2026-12-06
git_commit: 29874de
branch: agent/issue-130-bajar-el-costo-fijo-de-cada-request-de-a-27k9
repository: plotcash/twitch-predict
topic: Costo fijo por request de la API cloud (límite de requests, sesión, caché HTTP)
type: research
tags: [cloud, rate-limit, sessions, cache-control, performance]
status: complete
---

# Research: costo fijo por request de la API cloud

## Research Question
Ver `01-research-questions-costo-fijo-request.md` (A: límite de requests y despliegue; B: sesión y perfil; C: caché de config; D: tests, medición y `/api/health`).

## Research Methodology
Tres `rstack:factory-researcher` en paralelo (A+D7, B, C+D6), sin `.codegraph/` en el repo (grep y lecturas puntuales). El coordinador verificó las citas clave y midió TTFB contra plot.cash con curl.

## Summary
- El límite de requests es **un contador global por nombre** (sin IP ni usuario): un upsert sobre una fila `(namespace,name)` por minuto calendario. Corre en cada `/api/*` y `/auth/*` salvo los GET de config, `/live` y `/api/health`.
- `Accounts.me` hace **2 queries**: sesión por hash y perfil (4 LEFT JOIN más un EXISTS). Las sesiones no vencen. `is_streamer` **solo lo cambia SQL manual** (ningún proceso de la app escribe `identity_roles`).
- Hay **1 API y 1 worker** en producción, en contenedores separados, detrás de Cloudflare (plan Free) → Tunnel → Caddy → `plot-api:3000`.
- Todo sale con `Cache-Control: no-store` desde un middleware global. Ningún endpoint de config hace queries (ya hay un test que lo prueba). `/api/auth/config` y `/api/twitch/config` dependen del Origin o del Host. Cloudflare responde `cf-cache-status: DYNAMIC`.
- **Medido** desde ovh-agents (TTFB después de TLS, mediana de n=20, intercalado): sin base 510–521 ms; +1 query (rate limit) 572 ms; +2 queries 615 ms. Cada round trip cuesta unos **45 ms**.

## Detailed Findings

### El límite de requests es un upsert global por nombre
`src/cloud/database.ts:53-54`: `INSERT … VALUES(ns,name,date_trunc('minute',now()),1) ON CONFLICT(namespace,name) DO UPDATE SET … requests = CASE misma ventana THEN +1 ELSE 1 END RETURNING requests`, que devuelve `requests<=limit`. Tabla en `migrations/001-cloud.sql:12`, con PK `(namespace,name)`.

| Nombre | Tope/min | Dónde | Al fallar la base |
|---|---|---|---|
| `waitlist` | 120 | `src/cloud/app.ts:91` (POST `/api/waitlist`, `/waitlist`) | 503 o redirección a la página de error |
| `events` | 1200 | `app.ts:107` (POST `/api/events`, antes del límite compartido; solo si `analytics.enabled`) | se traga el error, 204 |
| `auth` | 120 | `app.ts:117-122` (`/api/auth/*`, `/auth/*`) | 503 `Database unavailable` |
| `public` | 1200 | `app.ts:117-122` (resto de `/api/*`, `/auth/*`) | 503 |
| `bot-auth` | 60 | `app.ts:179,184` (POST bot start) | 400/503 vía `route` |
| `lol-operator-password` | 10 | `src/cloud/lol-operator-router.ts:32` | sin try/catch propio |

- El middleware compartido se saltea `GET */config` y `GET /api/plot/v1/packages` (`app.ts:118-119`). `/live` y `/api/health` están registrados antes.
- Responde 429 con `Retry-After: 60` en `public`/`auth` y en `lol-operator-password`. `waitlist`, `events` y `bot-auth` no ponen `Retry-After`.
- Testing patterns: `tests/cloud.test.ts:22` (contador directo), `tests/cloud.test.ts:84` (waitlist 429 con UPDATE de la fila), `tests/analytics.test.ts:93-100` (events lleno no crea la fila `public`), `tests/analytics.e2e.ts:59` (limpia la tabla). No hay tests de 429 para `public`, `auth`, `bot-auth` ni `lol-operator-password`.

### Despliegue: una API detrás de Cloudflare, Tunnel y Caddy
- `docs/deployment/plot-cash-20261129.md:3-17`: Cloudflare con zona Free, CNAME proxied a Tunnel; `deploy/Caddyfile:25-34` hace proxy de `/api/*`, `/auth/*`, `/live` y `/waitlist` a `plot-api:3000`. El único Cache-Control de Caddy es el de `/downloads/*`.
- `deploy/plot-deploy.sh:21,53,63`: un contenedor por servicio (`plot-api`, `plot-worker`, `plot-web`). El compose vive en Coolify, fuera del repo. `.railway/railway.ts:14,19` también declara 1 réplica de cada uno. `server.ts` hace un solo `listen`, sin `cluster`.
- `app.set('trust proxy',false)` (`app.ts:34`). Ningún código lee `cf-connecting-ip` ni `x-forwarded-for`.
- Pool de `pg`: 5 conexiones (`database.ts:24`). La ubicación de la base de prod no figura en el repo. La medición (unos 45 ms por round trip) indica que no está en la misma máquina que la API.
- `lol-operator-router` se monta en la API LoL (`plot-lol-api.env`, `plot-deploy.sh:44-50`), que es otro despliegue de la misma imagen.

### La sesión cuesta dos queries y no tiene caché ni vencimiento
- `src/cloud/accounts.ts:27-31` `me(token)`: `SELECT account_id FROM account_sessions WHERE namespace=$1 AND token_hash=$2` (PK), y después `profile(id)` (`accounts.ts:9-26`): `accounts` LEFT JOIN `identity_roles`, 3× `account_identities` (wallet, twitch, google) y `EXISTS(plot_twitch_markets … broadcaster=twitch.subject AND operator_managed)`.
- Esquema (`migrations/012-identity.sql`): `account_sessions` PK `(namespace,token_hash)`, `account_id`, `created_at`, sin `expires`. `account_identities` PK `(namespace,provider,subject)` y `UNIQUE(namespace,account_id,provider)`, con FK `ON DELETE CASCADE`. `identity_roles` PK `(namespace,account_id)`, `is_streamer`. `plot_twitch_markets` no tiene índice por `(namespace,broadcaster)` con `operator_managed`, más allá de la PK `(namespace,broadcaster,prediction)`.
- Llamadores (todos pasan por `me`, una vez por request): `GET /api/account/me` (perfil completo al cliente, `app.ts:208`); `provider-router.ts:19` `actor()` en `/account`, `/markets` POST, intents, pagos e incentivos (usan `wallet`, `isStreamer`, `id`); `app.ts:136,137` (wallet); `app.ts:108` events (perfil a analytics); `app.ts:149,237` (solo validan); `twitch-auth.ts`, `google-auth.ts`, `twitch-bot.ts`, `auth.ts`; y dentro de transacciones de `Accounts` (`login`, `link`, `unlink`, `botState`, `setBotEnabled`). El worker usa `profile` (`lol-creation.ts:113`), no `me`. `ownsWallet` es una query aparte que usan los providers de apuestas.
- Escrituras: sesión INSERT en `login` (`accounts.ts:51`), DELETE solo en `logout` (`accounts.ts:33`). `unlink` (`accounts.ts:60-69`) borra la identidad en transacción. `identity_roles`: **ningún INSERT, UPDATE ni DELETE en `src/`**; solo SQL manual (`README.md:49-60`) y tests (`tests/fixtures/streamer-role.ts`).
- Testing patterns: `withDatabase` (`tests/fixtures/database.ts:8-20`, namespace aleatorio, migra, limpia), sesiones con `accounts.walletLogin('x')` → `{token,account}`, rol con `grantStreamer`. Tests en `tests/identity.test.ts`, `auth.test.ts`, `cloud.test.ts`, `plot-streamer-cloud.test.ts`.

### La config no hace queries pero sale con `no-store`
| Endpoint | Fuente | Depende de |
|---|---|---|
| `/api/plot/v1/config` | `provider-router.ts:20` (`plot.config`) | env al arrancar |
| `/api/plot/v1/packages` | `provider-router.ts:21` | env al arrancar |
| `/api/managed-wallet/config` | `app.ts:139` | env; 503 sin provider, error en Byte |
| `/api/google/config` | `app.ts:145` | env |
| `/api/twitch/config` | `app.ts:173` | env y `activeOrigin()` (Origin o Host del request) |
| `/api/auth/config` | `app.ts:132` | `activeOrigin()` |

- `activeOrigin` sale de `resolveValidatedOrigin` (`app.ts:41-47`): el header `Origin` si está permitido, si no el host mapeado y si no `config.origin`. El middleware pone `Vary: Origin` solo si viene `Origin` (`app.ts:66`).
- Front: `/api/managed-wallet/config` **bloquea el primer render de `/app`** (`src/ui/managed-wallet-provider.tsx:25-46`, `mobile-app.tsx:173`). `/api/plot/v1/config` se pide una vez por módulo (`use-market-provider.ts:12`) y no bloquea. `/api/google/config` se pide en un `useEffect`. `/packages` se pide en los paneles de compra. `/api/auth/config` y `/api/twitch/config` no los usa el front.
- `Cache-Control: no-store` global en `app.ts:58` (antes de rutas y static). `express.static` sin `maxAge` (`app.ts:255`). En prod, la web la sirve Caddy.
- Medido: `curl -sI https://plot.cash/api/auth/config` → `cache-control: no-store`, `cf-cache-status: DYNAMIC`. No hay reglas de caché de Cloudflare en el repo (zona Free).
- Testing patterns: `tests/cloud.test.ts:45-53` ya prueba los 6 endpoints con la base inalcanzable y `db.query`/`db.pool.query` reemplazados por contadores: 200 y 0 queries.

### Tests e infraestructura
- `scripts/with-postgres.sh`: flock, initdb temporal y `PLOT_TEST_DATABASE_URL`. `npm test` = `tsx --test tests/*.test.ts`.
- HTTP: `withServer(cloudApp(db,config,fixtureProvider()), base=>fetch(...))` (`tests/fixtures/http.ts`). No hay supertest.
- Contar queries: no hay spy genérico. `Database.query` usa `context.getStore()??pool` (`database.ts:30`) y `transaction` usa `pool.connect()` (`database.ts:31-35`).
- E2E: `playwright.config.ts` (puerto 1358, `scripts/e2e-server.ts` con base real y `fixtureProvider`). Las sesiones se simulan con `localStorage.pointsToken` y `page.route`, o con login real en `cloud.e2e.ts` y `auth.e2e.ts`.

### `/api/health` hace dos queries
`app.ts:115`: `documents.heartbeat()` (lease `twitch-worker`) y `worker_status` de `markets`. Devuelve `ok, service, marketMode, network, protocol, worker, sourceError, sourceCheckedAt`. No pasa por el límite de requests. Ningún test lo ejercita de verdad (`brand.e2e.ts:36` lo simula). El webServer de Playwright y `release.yml:76` lo usan como sonda.

### Medición base (antes), 2026-12-06 desde ovh-agents
Script: `measure.sh` de esta carpeta, `starttransfer - pretransfer` de curl (TTFB después de TLS), 20 vueltas intercaladas.

| Endpoint | Round trips a la base | p25 | mediana | p75 |
|---|---|---|---|---|
| `/live` | 0 | 362 | 510 | 534 |
| `/api/auth/config` | 0 | 499 | 521 | 534 |
| `/api/account/me` sin token | 1 (límite) | 552 | 572 | 581 |
| `/api/account/me` token inválido | 2 (límite + sesión) | 592 | 615 | 634 |
| `/api/health` | 2 | 497 | 613 | 631 |

Un `/api/account/me` con sesión válida suma la query de perfil: unos 3 round trips, ≈ +140 ms sobre `/live` (estimado, sin cuenta real en prod).

## Code References
- `src/cloud/app.ts:51-71` middleware global (no-store, CORS, origin) · `:91,107,117-122,179,184` límites · `:115` health · `:132,139,145,173` config · `:208` me
- `src/cloud/database.ts:24-35,53-54`
- `src/cloud/accounts.ts:9-33,42-69`
- `src/cloud/provider-router.ts:19-24`
- `src/cloud/lol-operator-router.ts:32`
- `migrations/001-cloud.sql:12`, `migrations/012-identity.sql`
- `tests/cloud.test.ts:22,45-53,84`, `tests/analytics.test.ts:93-100`, `tests/fixtures/{database,http,streamer-role}.ts`

## Architecture Documentation
```mermaid
flowchart LR
 C[Cliente] --> CF[Cloudflare Free] --> T[Tunnel] --> Caddy --> API[plot-api x1]
 API -->|1: upsert request_limits| DB[(Postgres)]
 API -->|2: account_sessions| DB
 API -->|3: profile join| DB
 API -->|4..: trabajo del endpoint| DB
```

## Open Questions
- Réplicas reales y ubicación de la base en el compose de Coolify (fuera del repo); la evidencia apunta a 1 API.
- Cloudflare Free no cachea rutas sin extensión sin una Cache Rule del panel; el repo no tiene ninguna.
- Si hay SQL manual en prod que cambie `identity_roles` con frecuencia: sin evidencia en el repo.
