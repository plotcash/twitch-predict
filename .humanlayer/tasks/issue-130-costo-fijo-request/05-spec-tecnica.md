---
task: issue-130-costo-fijo-request
type: spec-tecnica
fuente: 03-design-discussion-costo-fijo-request.md, 04-spec-funcional.md
---

# Spec técnica: bajar el costo fijo de cada request de API (issue #130)

## 1. Forma de los datos (detalle y alternativas en 03, Proposed End State Architecture)

**Límite de requests.** Dos formas:
- **A:** misma firma `Database.allowRequest(name,limit)` con un `Map` dentro de `Database`. Los topes quedan repartidos en cinco llamadores, cada uno arma `Retry-After` a mano, un adaptador de base pasa a guardar estado que no es de la base y los tests no controlan el reloj.
- **B (elegida):** módulo `src/cloud/request-limits.ts` con un tipo cerrado de nombres, topes adentro y `take(name)` síncrono que devuelve `retryAfter`. `cloudApp` crea la única instancia (o la recibe en los tests). Quien llama no sabe topes ni ventanas. `lol-operator-password` sigue en `Database.allowRequest` (03, Decisión 1).

**Sesión.** Dos formas:
- **A:** caché en `Accounts` invalidada en `logout` y `unlink`. Hay dos dueños del estado, no ve los cambios de rol por SQL y la invalidación no cruza procesos. Rechazada.
- **B (elegida):** una query `account_sessions JOIN accounts` con el mismo `SELECT` de `profile`. La base es el único dueño y la firma pública no cambia.

**Caché de config.** Un helper `cacheConfig(res,scope)` es el único dueño de la política (`max-age`, `Vary`). Hay un ajuste respecto de 03: el helper vive en `src/cloud/config-cache.ts` y no dentro de `app.ts`, porque `/api/plot/v1/config` y `/packages` los sirve `provider-router.ts`. Si viviera en `app.ts`, `provider-router.ts` tendría que importar de `app.ts` (un ciclo) o recibir la política como parámetro (quien llama sabría más).

## 2. Interfaces

### 2.1 `src/cloud/request-limits.ts` (nuevo)
```ts
/**
 * In-process fixed-window request limits (calendar minute), one counter per name.
 * Never touches the database. Instance error: today there is one plot-api; with N replicas the
 * effective cap is at most N×cap, and a restart opens a new window (at most one extra cap per restart).
 * lol-operator-password stays durable in Database.allowRequest: it guards a shared secret.
 */
export type LimitName='public'|'auth'|'events'|'waitlist'|'bot-auth';
export const LIMITS:Readonly<Record<LimitName,number>>={public:1200,auth:120,events:1200,waitlist:120,'bot-auth':60};
export type LimitDecision={allowed:true}|{allowed:false;retryAfter:number}; // seconds to the next window, 1..60
export type RequestLimits={take(name:LimitName):LimitDecision};
export function requestLimits(now:()=>number=Date.now):RequestLimits;
```
Semántica exacta:
- `window=Math.floor(now()/60_000)`. Una entrada por nombre: `{window:number;count:number}` en un `Map<LimitName,…>`.
- Si la entrada es de otra ventana, `count=1`; si no, `count+1`. Siempre se guarda, también cuando se rechaza (igual que el upsert de hoy, que suma siempre).
- `count<=LIMITS[name]` da `{allowed:true}`. Si no, `{allowed:false,retryAfter:Math.max(1,Math.ceil(((window+1)*60_000-now())/1000))}`.
- Es síncrono: en Node no hay carrera entre leer y sumar. La memoria está acotada porque las claves son los 5 valores del tipo y nunca vienen del usuario.

### 2.2 `src/cloud/app.ts`
- Firma: `cloudApp(documents,env?,markets?,options:{lolSources?:LolCreationSources;stream?:Pick<TwitchStream,'game'>;analytics?:Analytics;requestLimits?:RequestLimits}={})`. Los llamadores actuales no cambian (`server.ts`, `scripts/e2e-server.ts`, tests).
- Al principio: `const limits=options.requestLimits??requestLimits();` y `const tooMany=(res:express.Response,retryAfter:number,error:string)=>{res.set('Retry-After',String(retryAfter)).status(429).json({error});};`.
- Middleware compartido (hoy en la línea 117): mismo `limited` y `staticConfig`. Se quitan `async`, `await documents.allowRequest` y el `catch` que respondía `503 Database unavailable`:
  ```ts
  const decision=limits.take(req.path.startsWith('/api/auth/')||req.path.startsWith('/auth/')?'auth':'public');
  if(!decision.allowed){tooMany(res,decision.retryAfter,'Too many requests. Try again in a minute.');return;}next();
  ```
- Waitlist (línea 91): `const decision=limits.take('waitlist');if(!decision.allowed){tooMany(res,decision.retryAfter,'Too many sign-ups. Try again in a minute.');return;}`. Vale para JSON y para el form nativo (sigue sin redirigir).
- Events (línea 107): dentro del `if(analytics.enabled)try{…}` existente, `if(limits.take('events').allowed){…}`. Sigue sin 429.
- Bot (líneas 179 y 184): `const decision=limits.take('bot-auth');if(!decision.allowed){tooMany(res,decision.retryAfter,'Too many pending connections');return;}`, después del chequeo de Origin, igual que hoy.
- Config (líneas 132, 139, 145 y 173): siempre se calcula el cuerpo primero y después se llama `cacheConfig(res,scope).json(body)`:
  - `/api/managed-wallet/config`: sin provider, sigue el 503 de hoy, sin helper. Con provider, `const body=walletProvider.managedWalletConfig();cacheConfig(res,'public').json(body);`. Si `managedWalletConfig()` tira, la cabecera nunca se pone y el error sale por `route()` con `no-store`.
  - `/api/google/config`: `'public'`. `/api/auth/config` y `/api/twitch/config`: `'private'`.
- `/api/health` no cambia: está registrado antes del middleware de límite.
- Ya no queda ninguna llamada a `documents.allowRequest` en `app.ts`.

### 2.3 `src/cloud/config-cache.ts` (nuevo)
```ts
import type {Response} from 'express';
/** Config that only changes with a deploy. Call only on success, after computing the body; everything else keeps the global no-store.
 *  'private' when the body depends on Origin/Host: Cloudflare ignores Vary and could serve another host's copy. */
export function cacheConfig(res:Response,scope:'public'|'private'):Response{return res.set('Cache-Control',`${scope}, max-age=300`).vary('Origin');}
```

### 2.4 `src/cloud/provider-router.ts`
- `router.get('/config',(_req,res)=>{cacheConfig(res,'public').json(plot.config);});`
- `router.get('/packages',(_req,res)=>{const body=plot.packages();cacheConfig(res,'public').json(body);});`
- Nada más cambia (`actor()` sigue llamando a `accounts.me`).

### 2.5 `src/cloud/accounts.ts`
Las firmas públicas, el tipo devuelto (`AccountProfile`) y los errores no cambian:
```ts
private async read(from:string,where:string,values:unknown[]):Promise<AccountProfile>;
async profile(id:string):Promise<AccountProfile>;   // read('plot_private.accounts account','account.namespace=$1 AND account.id=$2',[ns,id])
async me(token:string):Promise<AccountProfile>;     // sin token: SessionError('Sign in to continue.')
```
- `read` arma `SELECT <columnas de hoy, incluido el EXISTS> FROM ${from} <los 4 LEFT JOIN de hoy> WHERE ${where}` con `this.database.query` (así respeta la transacción en curso de `login`, `link` y `unlink`), y mapea la fila igual que hoy. Si no hay fila, `SessionError('Invalid session. Sign in again.')`.
- `me`: `from='plot_private.account_sessions session JOIN plot_private.accounts account ON account.namespace=session.namespace AND account.id=session.account_id'`, `where='session.namespace=$1 AND session.token_hash=$2'`, `values=[ns,tokenHash(token)]`.
- `from` y `where` son siempre literales del módulo; los valores del usuario van solo como parámetros `$n`.

### 2.6 Lo que no cambia
`src/cloud/database.ts` (`allowRequest` sigue para `lol-operator-password` y para el rollback), `src/cloud/lol-operator-router.ts`, migraciones, front, `.github/workflows/`.

## 3. Datos y migraciones
No hay migraciones. `plot_private.request_limits` queda como está: solo escribe `lol-operator-password`, y la versión anterior la sigue usando si hay rollback. Si se hace rollback, el código anterior vuelve a contar en la tabla desde una ventana nueva; las filas viejas se pisan solas porque el upsert reinicia la ventana. `account_sessions` solo se lee de otra forma.

## 4. Seguridad
- Los topes son los mismos. Con 1 instancia, el conteo equivale al de hoy salvo por los reinicios (como mucho un tope extra por deploy). `lol-operator-password`, que protege un secreto, sigue siendo durable.
- No hay caché de sesión: logout, unlink y cambio de rol surten efecto en el request siguiente (CA-8).
- El SQL de `me` sigue parametrizado; solo se interpolan literales del módulo.
- Ninguna config cacheada depende de la sesión (CA-14). Las dos que dependen del Origin o del Host van `private`. Hay `Vary: Origin` siempre, porque `Access-Control-Allow-Origin` depende del Origin.
- Los errores no se cachean: la cabecera se pone solo después de calcular el cuerpo con éxito.
- Base caída: el límite ya no corta. Los endpoints con base siguen devolviendo 503 desde `route()` o desde su propio `catch`.

## 5. Archivos a tocar
| Archivo | Cambio | Tarea |
|---|---|---|
| `src/cloud/request-limits.ts` | nuevo (2.1) | T-1 |
| `tests/request-limits.test.ts` | nuevo: unitarios (T-1) y HTTP (T-2) | T-1, T-2 |
| `src/cloud/app.ts` | límites (T-2) y config (T-4) | T-2, T-4 |
| `tests/cloud.test.ts` | test de waitlist (línea 84) pasa a usar la instancia inyectada | T-2 |
| `tests/analytics.test.ts` | test `a full events limit…` (líneas 93-101) pasa a usar la instancia inyectada | T-2 |
| `src/cloud/accounts.ts` | `read`, `profile`, `me` (2.5) | T-3 |
| `tests/session-query.test.ts` | nuevo | T-3 |
| `src/cloud/config-cache.ts` | nuevo (2.3) | T-4 |
| `src/cloud/provider-router.ts` | `/config` y `/packages` (2.4) | T-4 |
| `tests/config-cache.test.ts` | nuevo | T-4 |
| `tests/config-cache.e2e.ts` | nuevo (lo exige el check "PR demo") | T-4 |
| `docs/deployment/plot-cash-20261129.md` | sección "Límite de requests y caché de config" | T-5 |
| `.humanlayer/tasks/issue-130-costo-fijo-request/measure.sh` | token opcional `PLOT_MEASURE_TOKEN` | T-5 |

`tests/cloud.test.ts:22` (`db.allowRequest`) y la limpieza de `tests/analytics.e2e.ts:59` quedan como están: la tabla y el método siguen existiendo.

## 6. Tests

Helpers de test (en cada archivo que los necesite, sin fixture nuevo):
- `const fill=(limits:RequestLimits,name:LimitName)=>{while(limits.take(name).allowed)continue;};` llena el nombre en la ventana actual.
- Reloj falso: `let t=Date.UTC(2026,11,6,12,0,10);const limits=requestLimits(()=>t);`. Para pasar al minuto siguiente, `t+=60_000`.
- Contador de queries (CA-7): envolver sin reemplazar `db.pool.query` y `db.pool.connect`, sumando en cada llamada y delegando en la original. Se pone a cero justo antes del `fetch` medido. No se cuenta `db.query`, que delega en `pool.query` y contaría doble.
- Base inalcanzable (CA-16): `new Database('postgres://invalid@127.0.0.1:1/unreachable','test',{env:{}})`, como en `tests/cloud.test.ts:45`.

### 6.1 Tabla CA → test → tarea
| CA | Archivo | Test | Tarea |
|---|---|---|---|
| CA-1 | `tests/request-limits.test.ts` | `request limits never write request_limits` (requests a public, auth, waitlist, events con analytics y bot-auth; 0 filas en `request_limits` del namespace) | T-2 |
| CA-1 | `tests/session-query.test.ts` | `an authenticated request stays within its query budget` (el límite no suma queries) | T-3 |
| CA-2 | `tests/request-limits.test.ts` | `request limits allow exactly the cap per name within a minute` (los 5 nombres: tope pasa, tope+1 no) | T-1 |
| CA-2, CA-3, CA-4 | `tests/request-limits.test.ts` | `the shared limit answers 429 with Retry-After and recovers in the next window` (public y auth por HTTP, reloj falso inyectado) | T-2 |
| CA-3 | `tests/request-limits.test.ts` | `request limits open a new window at the next minute` | T-1 |
| CA-4 | `tests/request-limits.test.ts` | `a rejected take reports the seconds until the next window` (t=:10 da 50; t=:00.000 da 60; t=:59.500 da 1) | T-1 |
| CA-4 | `tests/request-limits.test.ts` | `waitlist and bot connections answer 429 with Retry-After` (waitlist JSON y nativo, los dos POST de bot con Origin permitido; mensajes exactos) | T-2 |
| CA-4 | `tests/cloud.test.ts` | `waitlist HTTP validates native forms, foreign origins and rate limits` (reescrito: `fill` en lugar del UPDATE; 429 con `Retry-After`) | T-2 |
| CA-5 | `tests/request-limits.test.ts` | `request limit names are independent` (unitario: llenar uno no afecta a otro) | T-1 |
| CA-5 | `tests/analytics.test.ts` | `a full events limit drops events without touching the app limit` (reescrito: `fill(limits,'events')`, 204, 0 eventos enviados y después 1200 `take('public')` permitidos) | T-2 |
| CA-5 | `tests/request-limits.test.ts` | `the shared limit answers 429…` (con public lleno, `POST /api/auth/challenge` no da 429) | T-2 |
| CA-6 | revisión | `grep -n "N×\|N ×" src/cloud/request-limits.ts docs/deployment/plot-cash-20261129.md` encuentra el texto en ambos | T-1, T-5 |
| CA-7 | `tests/session-query.test.ts` | `an authenticated request stays within its query budget` (`/api/account/me` ≤ 1, `/api/plot/v1/account` ≤ 2, ambos 200) | T-3 |
| CA-8 | `tests/session-query.test.ts` | `signing out, unlinking and losing the streamer role apply on the next request` | T-3 |
| CA-8 | `tests/cloud.test.ts` | `generic HTTP uses the selected provider…` (logout existente; tiene que seguir verde) | T-3 |
| CA-9 | `tests/session-query.test.ts` | `session errors keep their status and messages` (sin token, token inexistente, `profile(id)` igual a `me(token)`) | T-3 |
| CA-10, CA-11, CA-14 | `tests/config-cache.test.ts` | `static config responses are cacheable and identical with or without a session` | T-4 |
| CA-10, CA-13 | `tests/config-cache.e2e.ts` | `the served app reuses static config and keeps the session uncached` | T-4 |
| CA-12, CA-13 | `tests/config-cache.test.ts` | `config errors and every other response stay no-store` | T-4 |
| CA-15 | `tests/request-limits.test.ts` | `health answers the same with the shared limit full` | T-2 |
| CA-16 | `tests/request-limits.test.ts` | `a disconnected database no longer blocks the shared limit` | T-2 |
| CA-17 | post-merge | comentario en la PR con `measure.sh 20` (ver 7) | T-6 |

### 6.2 Detalle de los tests nuevos
- **`a disconnected database no longer blocks the shared limit`:** `cloudApp(dbInalcanzable,{...config,DATABASE_URL:url},fixtureProvider())`. `GET /api/managed-wallet/blockhash` da 200 con el cuerpo del fixture. `GET /api/account/me` con `Authorization: Bearer x` da 503 `{"error":"Could not complete the operation"}`. Cerrar el `db` en `finally`.
- **`health answers the same with the shared limit full`:** `withDatabase`, se inyecta `limits` y se llama `fill(limits,'public')`. `GET /api/health` da 200, las claves son exactamente las 8 de CA-15, no hay `retry-after` y `cache-control` es `no-store`.
- **`an authenticated request stays within its query budget`:** `withDatabase`. `accounts.walletLogin('budget-wallet')` corre antes de contar. Con `cloudApp(db,config,fixtureProvider())`, `GET /api/account/me` da 200 y ≤ 1 query; `GET /api/plot/v1/account` da 200 y ≤ 2. El mensaje del assert lista el conteo.
- **`signing out, unlinking and losing the streamer role apply on the next request`:** `withDatabase`. Con `walletLogin`, `accounts.linkTwitch(token,{id:'123',login:'budget_streamer',displayName:'Budget',linkedAt:new Date().toISOString()})` y `grantStreamer(accounts,token)`, `/me` da `isStreamer:true`. Después de `UPDATE plot_private.identity_roles SET is_streamer=false WHERE namespace=$1`, el `/me` siguiente da `isStreamer:false` y `streamerChannels:[]`. Después de `POST /api/twitch/disconnect` (body `{}`), el siguiente da `twitch:null`. Con una segunda sesión de la misma wallet, `POST /api/account/logout` deja la primera en 401 y la otra en 200.
- **`static config responses are cacheable and identical with or without a session`:** `withDatabase` y una sesión válida. Para cada uno de los 6 endpoints, con y sin `Authorization` y también con `Origin: https://plot.example`: status 200, `cache-control` según CA-10 o CA-11, `vary` contiene `Origin`, no hay `set-cookie` y los cuerpos son iguales con y sin token.
- **`config errors and every other response stay no-store`:** `cloudApp(db,config)` sin provider: `/api/managed-wallet/config` da 503 con `no-store`. Con `fixtureProvider({managedWalletConfig:()=>{throw new Error('down');}})` no sale 200 y `cache-control` es `no-store`. Con una sesión: `/api/account/me` 200 y 401, `/api/health`, `/api/plot/v1/account` y `/api/plot/v1/markets` tienen `no-store`.
- **`tests/config-cache.e2e.ts` (Playwright, server de `playwright.config.ts`):** `const config=page.waitForResponse(r=>new URL(r.url()).pathname==='/api/managed-wallet/config');`, después `signIn(page)` (de `tests/fixtures/phantom.js`, que abre `/app`). La respuesta da 200, `cache-control` `public, max-age=300` y `vary` con `Origin`. Después, en `page.evaluate`, `fetch('/api/account/me',{headers:{authorization:`Bearer ${localStorage.getItem('pointsToken')}`}})` devuelve status 200 y `cache-control` `no-store`. Con `request.get('/api/plot/v1/config')` da `public, max-age=300` y con `request.get('/api/auth/config')` da `private, max-age=300`. Si el front pidiera `/api/managed-wallet/config` antes de que exista el listener, el `waitForResponse` va antes del `goto` (como arriba).

## 7. Documentación y medición
- `docs/deployment/plot-cash-20261129.md`, sección nueva "Límite de requests y caché de config":
  1. Los límites `public`, `auth`, `events`, `waitlist` y `bot-auth` viven en memoria de `plot-api`, con los topes de la tabla. El error por instancia es el de CA-6. Si se agregan réplicas, revisar los topes. `lol-operator-password` sigue en `plot_private.request_limits`.
  2. Las políticas de caché de los 6 endpoints (tabla de 03).
  3. Paso opcional, no requerido para el deploy: una Cache Rule en la zona `plot.cash` para las rutas exactas `/api/plot/v1/config`, `/api/plot/v1/packages`, `/api/managed-wallet/config` y `/api/google/config`, con "Eligible for cache" y respetando el `Cache-Control` del origen. Antes, revisar que ningún origen de `ALLOWED_ORIGINS` de producción distinto de `https://plot.cash` lea esos endpoints desde el navegador, porque Cloudflare ignora `Vary: Origin`. Se verifica con `curl -sI https://plot.cash/api/plot/v1/config` (segunda vez: `cf-cache-status: HIT`).
- `measure.sh`: si existe la variable `PLOT_MEASURE_TOKEN`, agrega la clave `me_token` (`-H "Authorization: Bearer $PLOT_MEASURE_TOKEN"` contra `/api/account/me`) a la vuelta y al reporte. Sin la variable, la salida es la de hoy. El token nunca se escribe en el archivo ni en la PR.
- Post-merge (T-6): tras el deploy automático, `bash .humanlayer/tasks/issue-130-costo-fijo-request/measure.sh 20` desde ovh-agents y un comentario en la PR con la tabla antes/después y el cálculo de CA-17.
