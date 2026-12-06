---
type: research
task: issue-137-sesiones-vencen
section: A (preguntas 1-4)
---
# Research backend: sesiones (solo estado actual)
Nota: no existe `.codegraph/` en el repo; se usó grep/lectura directa.

## 1. Ciclo de vida de la sesión
### Esquema
| Objeto | Definición | Cita |
|---|---|---|
| `plot_private.account_sessions` | `namespace, token_hash, account_id, created_at timestamptz DEFAULT now()`, PK `(namespace,token_hash)`, FK `(namespace,account_id)` -> `accounts` ON DELETE CASCADE. Sin columna de vencimiento, último uso ni dispositivo | `migrations/012-identity.sql:16-20` |
| Índice | `account_sessions_account (namespace,account_id)` | `migrations/012-identity.sql:21` |
| RLS | `account_sessions` está en la lista a la que se habilita RLS | `migrations/012-identity.sql:72-74` |
| `accounts` | `(namespace,id)` PK, `name`, `created_at`, `bot_enabled`, `bot_epoch` | `012-identity.sql:4-8` |
| `account_identities` | PK `(namespace,provider,subject)`, UNIQUE `(namespace,account_id,provider)`, provider IN wallet/twitch/google | `012-identity.sql:9-15` |
| `identity_roles` | `is_streamer`, PK `(namespace,account_id)` | `012-identity.sql:22-26` |
Ninguna otra migración toca `account_sessions` (grep: solo 012).

### Funciones que leen o escriben sesiones
| Función | Efecto | Cita |
|---|---|---|
| `tokenHash(token)` | sha256 hex | `src/cloud/accounts.ts:4` |
| `Accounts.me(token)` | token vacío -> `SessionError('Sign in to continue.')`; si no, un solo SELECT `account_sessions JOIN accounts` + LEFT JOIN de roles/identidades (`read`); sin fila -> `SessionError('Invalid session. Sign in again.')`. No actualiza nada | `accounts.ts:28-31`, `9-26` |
| `Accounts.profile(id)` | misma lectura por `account.id` | `accounts.ts:27` |
| `Accounts.logout(token)` | `DELETE` de esa sesión (solo ese hash; otras sesiones siguen) | `accounts.ts:32-33` |
| `login()` (privado) | en transacción con advisory lock; genera `randomBytes(32).hex`; `INSERT` sesión `(namespace,token_hash,account_id)` | `accounts.ts:42-53` (token `:51`) |
| `walletLogin`, `walletLoginForAccount`, `loginWithTwitch`, `loginWithGoogle` | entradas a `login()` | `accounts.ts:54-57` |
| `link`/`unlink`/`botState`/`setBotEnabled` | llaman `me(token)` | `accounts.ts:58-77` |
`Database` no tiene métodos de sesión; solo `query`/`transaction` (`database.ts:30-36`). No hay caché de sesión: la lectura combinada ya existe (una query por `me`), confirmada por el test de presupuesto de queries (`tests/session-query.test.ts:19-28`: `/api/account/me` <=1 query, `/api/plot/v1/account` <=2).
Nada borra sesiones salvo `logout` y el CASCADE al borrar la cuenta. `unlink` no toca sesiones.

### Token: generación y transporte
- Generación: 32 bytes aleatorios en hex; en la base solo el sha256 (`accounts.ts:51`, `:4`). Test: el token no aparece en la tabla (`tests/identity.test.ts:12-13`).
- Salida: en el cuerpo JSON de las respuestas de login (`signedIn(...)`, `src/cloud/app.ts:132-141`: `/api/auth/verify`, `/api/auth/crossmint/session`, `/api/twitch/complete`, `/api/google/complete`).
- Entrada: header `Authorization: Bearer <token>` (`app.ts:85`, `provider-router.ts:20`); no se lee de cookie. Las cookies del servidor son de flujos OAuth (`cookieName`, `botCookieName`, `googleCookieName`) y del operador LoL (`lol-operator-router.ts:13`, cookie HMAC con su propio vencimiento `SESSION_MS`, `:37-46`), ajenas a `account_sessions`.
- Cliente: `localStorage.pointsToken` (`src/ui/mobile-app.tsx:29`, `src/ui/mobile-entry.tsx:7`).

### Llamadores de `me()` / lectura de sesión
| Lugar | Cita |
|---|---|
| `GET /api/account/me` y `/api/points/me` | `app.ts:214` |
| `POST /api/account/logout` | `app.ts:213` |
| `/api/events` (opcional, error ignorado -> 204) | `app.ts:112` |
| onramp orders, usdc-balance | `app.ts:142-143` |
| Google start (valida si hay token) | `app.ts:154-155` |
| unlink Twitch/Google | `app.ts:173,212` |
| streamer helper | `app.ts:225` |
| `POST /api/channels` | `app.ts:243` |
| bot status/start/complete/disable | `app.ts:182-201`, `twitch-bot.ts:51,77` |
| `CloudAuth.challenge` (preferred, con `.catch`) | `src/cloud/auth.ts:8` |
| Wallet auth (preferred token) | `src/auth.ts:21` |
| Twitch/Google start y complete | `src/twitch-auth.ts:26,76`, `src/google-auth.ts:57,97` |
| `login()` con `preferredToken` | `accounts.ts:46` |
| Router PLOT (`actor`) y provider-router (`actor`) | `src/cloud/plot/router.ts` (`deps.actor`), `provider-router.ts:20` |

## 2. Respuesta ante token inválido
- `SessionError` (`src/identity.ts:4`) se mapea a **401** en `route()` (`app.ts:87`), `provider-router.ts:35,43` y `plot/router.ts:46,48,67`. Cuerpo `{error:<mensaje>}`.
| Endpoint | Status / cuerpo con token inválido o ausente | Cita |
|---|---|---|
| Los que usan `route()` (`/api/account/me`, logout con `me`... ver nota, link/unlink, channels, bot) | 401 `{error:'Invalid session. Sign in again.'}` o `'Sign in to continue.'` (token vacío) | `app.ts:87`, `accounts.ts:21,29` |
| `/api/plot/v1/account` y `/api/plot/v1/*` (provider-router) | 401 `{error:'Account unavailable'}` (mensaje genérico, sin código) | `provider-router.ts:35` |
| `respondError` de acciones de provider | 401 `{error:'Operation pending verification or unavailable'}` | `provider-router.ts:43` |
| `plot/router` (orders, account) | 401 `{error:'PLOT read unavailable'}` | `plot/router.ts:46` |
| `/api/events` | 204 siempre | `app.ts:112-117` |
| `/api/account/logout` | `logout` no valida: 200 `{ok:true}` aunque el token no exista | `app.ts:213`, `accounts.ts:33` |
- No hay códigos de error tipados (`code`) para sesión; el cuerpo es solo `error`. Un error con propiedad `code` (p. ej. de pg) da 503 en `route()` (`app.ts:87`).
- Los 401 también pasan por el límite de requests (`app.ts:107+`, `request-limits.ts`); test: `/api/account/me` sin token -> 401 (`tests/config-cache.test.ts:39`).
- Web: `createAccountClient.request` lanza `Error` con `status` (`src/ui/account-client.ts:5-8`); `me()` en 401 borra el token solo si el almacenado sigue siendo el mismo (`account-client.ts:10-12`). `mobile-app.tsx:38` trata 401 como "sin cuenta" (undefined). `lol-operator.tsx:79,87,167` maneja 401 del operador. Los paneles que leen `localStorage.pointsToken` directo (`plot-funding-panel.tsx:22`, `provider-purchase-panel.tsx:52`) no pasan por ese `clear`.

## 3. Tareas periódicas, limpieza, configuración
### Periódicas
| Qué | Cómo se programa | Cita |
|---|---|---|
| Worker: `loop(name,work)` con lease en tabla `leases`; reintenta cada 5 s (`delay(5000)`), renueva lease con `setInterval` 8 s | `src/cloud/worker.ts:21-31` |
| Loops: lol-creation (si `PLOT_LOL_CREATION_ENABLED`), payout, lol-resolution, byte-incentive, twitch-chat, twitch (EventSub cada 300000 ms) | `worker.ts:36-55` |
| Flush analytics | `setTimeout(...).unref()` | `src/cloud/analytics.ts:56` |
| Cierre del API | `setTimeout(process.exit,25000).unref()` | `server.ts:11` |
- No hay barrido de `account_sessions`. Limpieza oportunista (en la ruta de uso, sin job): `auth_challenges` expiradas en cada `challenge()` (`src/cloud/auth.ts:11`), `oauth_flows` expiradas en cada `save` (`src/cloud/oauth-flows.ts:8`).
- `request_limits`: tabla (`migrations/001-cloud.sql:12`) usada por `Database.allowRequest` (`database.ts:53-54`, solo lol-operator-password); sin barrido. El límite general es en memoria (`src/cloud/request-limits.ts`, ventana de minuto, `LIMITS` fijos).
- Tests: no hay test del bucle del worker (grep sin resultados en `tests/` para `worker.ts`); la limpieza de `auth_challenges`/`oauth_flows` se ejerce vía `tests/cloud.test.ts:~40-47` (`oauth_flows` queda en 0 tras completar). `requestLimits(now)` recibe reloj inyectable (`request-limits.ts:69`, usado en `tests/analytics.test.ts:16`, `tests/cloud.test.ts:10`).

### Configuración por entorno
- `cloudConfig(env=process.env)` valida `AUTH_ORIGIN` (HTTPS canónico), `ALLOWED_ORIGINS`, `PLOT_CHANNELS`, `DATABASE_URL`, `DIRECT_DATABASE_URL`, `PLOT_NAMESPACE` (default `plot-staging`) y lanza `Error` si falla (`src/cloud/config.ts:1-17`). Otras variables se leen en el punto de uso con `process.env`/`env` (`worker.ts:32,48-49`, `plot/runtime.ts`).
- Helpers de enteros: `limit(env,key)`/`count(env,key)` lanzan `Invalid <KEY>` (`src/cloud/plot/runtime.ts:59`); ejemplo de duración: `PLOT_SPONSOR_RENT_WINDOW_HOURS` -> ms (`runtime.ts:92`). No hay variable de duración de sesión.
- Documentación: `.env.example` (lista de claves, p. ej. `.env.example:16-19`) y `docs/plot-onchain-integration.md:42`. Constantes fijas en código: `SESSION_MS` del operador, 600000 del flow OAuth (`twitch-bot.ts:54`).

## 4. Migraciones
- Runner: `Database.migrate()` (`database.ts:37-52`): conexión directa (`directPool`), una sola transacción para TODAS las pendientes, `lock_timeout 20s`, `statement_timeout 60s`, `pg_advisory_xact_lock(173918,1)`, lista `migrations/*.sql` con `/^\d+.*\.sql$/` ordenada alfabéticamente, salta las ya registradas en `plot_private.schema_migrations(name)`, ejecuta el archivo entero y registra el nombre. Rollback total si falla.
- Quién migra: API y worker lo llaman al arrancar (`src/cloud/server.ts:7`, `worker.ts:15`); los tests con `withDatabase` (`tests/fixtures/database.ts:10-11`).
- Numeración: `001`..`023`, con prefijos repetidos (`012-identity.sql` y `012-plot-managed-rent-grants.sql`, `014-lol-market-creation.sql` y `014-market-provider.sql`); el orden es léxico por nombre completo. Última: `023-plot-byte-incentive-candidates.sql`.
- Despliegue (`deploy/plot-deploy.sh:67-109`): compara `sha256sum` de `/app/migrations` entre imagen vieja y nueva; si difieren, hace `pg_dump -n plot_private` y luego `compose up -d --no-deps plot-api plot-worker`, espera health del API y 20 s de estabilidad del worker, luego web; si falla, vuelve a las imágenes viejas (rollback de imagen; la migración ya aplicada no se revierte). Por tanto durante el reemplazo el código viejo corre contra el esquema nuevo. `AGENTS.md` lo exige: "las migraciones tienen que funcionar con el código anterior".
- Patrones previos al agregar columnas a tablas con datos:
| Migración | Patrón | Cita |
|---|---|---|
| 010, 011, 013, 020, 021, 023 | `ADD COLUMN IF NOT EXISTS` nullable; 010 luego `SET DEFAULT now()`; 020 `integer NOT NULL DEFAULT 0` | `010:1-2`, `020:2-4` |
| 014 | `ADD COLUMN provider_id text NOT NULL DEFAULT 'solana-devnet'` | `014-market-provider.sql:1-3` |
| 016 | `ADD COLUMN operator_managed boolean NOT NULL DEFAULT false`; otras columnas nullable + `UPDATE` de relleno | `016:1-18` |
| 015 | nullable + `UPDATE` de relleno + `SET NOT NULL` y cambio de PK (no compatible con código viejo) | `015:1-20` |
| 019, 021 | columna nullable + `UPDATE` de relleno por join | `019:12-17`, `021:7` |
| Índices | `CREATE INDEX IF NOT EXISTS` sin `CONCURRENTLY` (dentro de transacción) | `012:21` |

## Testing patterns
- Unit con base real: `withDatabase(async(db,accounts)=>...)` crea `Database` con namespace `test-<uuid>`, migra, limpia por namespace (`tests/fixtures/database.ts:8-24`); se omite sin `PLOT_TEST_DATABASE_URL` (`sqlOptions`). Comando: `bash scripts/with-postgres.sh npm test` (`scripts/with-postgres.sh`; `package.json` `test` = `tsx --test tests/*.test.ts`).
- Sesiones: `accounts.walletLogin('x')` -> `{token,account}`; `loginWithTwitch(...)`; comprobaciones directas por SQL sobre `account_sessions` (`tests/identity.test.ts:8-16`); rol con `grantStreamer` (`tests/fixtures/streamer-role.js`).
- HTTP: `withServer(cloudApp(db,config,fixtureProvider()),async base=>fetch(...))` (`tests/session-query.test.ts:19-40`, `tests/cloud.test.ts`); presupuesto de queries con `countQueries` (`session-query.test.ts:11-16`); revocación inmediata (logout/unlink/rol) en `session-query.test.ts:30-40`.
- 401 por token inválido: `tests/config-cache.test.ts:39`, `tests/byte-incentive-intents.test.ts:140,626`.
- Reloj: no hay reloj inyectable en `Accounts`/`Database`; los tests usan `now()` de Postgres o `UPDATE` directos en SQL; `requestLimits(now)` y bots reciben `now` por parámetro.
- Migraciones: se ejercen indirectamente al migrar en cada `withDatabase`; no se encontró test específico de una migración.
