---
task: issue-130-costo-fijo-request
type: design-discussion
repo: plotcash/twitch-predict
branch: agent/issue-130-bajar-el-costo-fijo-de-cada-request-de-a-27k9
sha: 797255cafe92e4eaa6093bd442c3c80f1ad88666
---

# Design discussion: bajar el costo fijo de cada request de API

## Summary of change request
Cada request a `/api/**` paga hasta tres round trips a la base antes de hacer su trabajo (unos 45 ms cada uno medidos desde ovh-agents): el upsert del límite de requests, la búsqueda de la sesión y el perfil. Además, la config estática sale con `no-store`. El cambio deja un request autenticado típico en una sola query antes de su trabajo y hace que la config estática se pueda reutilizar, sin cambiar los topes ni debilitar la seguridad de sesiones.

## Current State
- Cualquier llamada a la API (ver mis mercados, mi cuenta, mi saldo) espera primero a que la base anote el request en un contador global compartido por toda la app, y después hace dos lecturas más para saber quién soy.
- Si la base no responde, incluso los endpoints que no la necesitan (búsqueda de canales de Twitch, blockhash) contestan 503 porque el contador falla primero.
- Al abrir `/app` en el celular, la pantalla espera la config de la billetera gestionada, que viaja siempre al origen aunque no cambie entre despliegues.
- Cuando se supera un tope, algunas respuestas 429 dicen cuándo reintentar (`Retry-After`) y otras no (waitlist, conexión del bot).
- Cerrar sesión, desvincular una identidad o perder el rol de streamer surten efecto en el request siguiente.

Medido (research, mediana n=20, TTFB después de TLS): `/live` 510 ms; `/api/account/me` sin token 572 ms (1 round trip); con token inválido 615 ms (2). Con sesión válida se estiman 3 round trips (≈ +140 ms sobre `/live`). En local (prototipo de este diseño, contando `pool.query`): `GET /api/account/me` = 3 queries, `GET /api/plot/v1/account` = 4.

## Desired End State
- `GET /api/account/me` con sesión válida: **1 query** (sesión + perfil juntas). `GET /api/plot/v1/account`: **2** (sesión + lista de mercados). Un test lo exige.
- El límite de requests de la app vive en memoria del proceso: mismos nombres, mismos topes, ventana fija por minuto, contador global por nombre. No escribe en la base ni serializa requests. El error por instancia está documentado.
- Todos los 429 llevan `Retry-After`.
- Los cuatro endpoints de config que solo dependen del entorno se pueden cachear en el navegador y en Cloudflare; los dos que dependen del Origin/Host solo en el navegador. Errores y todo lo demás siguen `no-store`.
- `/api/health` igual que hoy.
- Logout, unlink y cambio de rol surten efecto en el request siguiente (no hay caché de sesión).
- La PR trae la medición "antes"; el "después" se mide tras el deploy automático y se publica como comentario en la PR.

## What we're not doing
- No borramos ni migramos `plot_private.request_limits`: la sigue usando `lol-operator-password` y el código anterior (rollback) la necesita. Sin migraciones en este cambio.
- No agregamos límite por IP ni por usuario (`trust proxy` sigue en `false`; nadie lee `cf-connecting-ip`).
- No cacheamos sesiones ni perfiles.
- No agregamos índices: el `EXISTS` ya usa el prefijo de la PK (ver Decisiones).
- No tocamos vencimiento de sesiones (otro issue, depende de este), ni lectura de mercados ni de cuenta on-chain.
- No creamos la Cache Rule de Cloudflare desde el repo (no hay IaC de Cloudflare; ver Design Questions).
- No cambiamos el front ni `express.static`.

## Proposed End State Architecture

```mermaid
flowchart LR
 subgraph Antes
 A1[request /api] -->|1 upsert request_limits| DB1[(Postgres)]
 A1 -->|2 account_sessions| DB1
 A1 -->|3 perfil join| DB1
 A1 -->|4.. trabajo| DB1
 end
 subgraph Despues
 A2[request /api] -->|0 RequestLimits en memoria| M[Map de 5 nombres]
 A2 -->|1 sesion JOIN perfil| DB2[(Postgres)]
 A2 -->|2.. trabajo| DB2
 end
```

(Diagrama en mermaid; no hay mecanismo visual en este harness de subagente.)

### Forma de los datos: límite de requests
Cruza el límite entre `app.ts`, `lol-operator-router.ts` y `database.ts`. Dos formas consideradas:

**Forma A: misma firma, otra implementación.** `Database.allowRequest(name:string,limit:number):Promise<boolean>` pasa a contar en un `Map` dentro de `Database`.
- Cada llamador sigue sabiendo el tope (números repartidos en 5 lugares) y arma `Retry-After: 60` a mano.
- Un adaptador de base pasa a ser dueño de estado que no es de la base; los tests no controlan el reloj sin meterse en `Database`; `lol-operator-password` perdería el contador durable o necesitaría un flag.

**Forma B (elegida): módulo `src/cloud/request-limits.ts`.**
```ts
export type LimitName='public'|'auth'|'events'|'waitlist'|'bot-auth';
const LIMITS:Record<LimitName,number>={public:1200,auth:120,events:1200,waitlist:120,'bot-auth':60};
export type LimitDecision={allowed:true}|{allowed:false;retryAfter:number}; // segundos hasta la próxima ventana, 1..60
export function requestLimits(now:()=>number=Date.now):{take(name:LimitName):LimitDecision};
```
- `cloudApp` crea una instancia (`options.requestLimits??requestLimits()`) y es el único dueño del contador. Los tests inyectan una con reloj falso.
- Quien llama no conoce topes ni aritmética de ventanas: pide `take('auth')` y, si no pasa, responde 429 con `decision.retryAfter`.
- `take` es síncrono: en Node no hay carrera entre leer y sumar, no hace falta lock.
- Memoria acotada por construcción: las claves son un tipo cerrado de 5 valores, nunca entrada del usuario. Cada entrada es `{window:number;count:number}`.
- Ventana: `Math.floor(now()/60_000)`, la misma semántica de minuto calendario que `date_trunc('minute',now())`.

### Forma de los datos: sesión
**Forma A: caché en `Accounts`** (`Map<tokenHash,{profile,expires}>`, invalidada en `logout`/`unlink`). Dos dueños del mismo estado (base y caché); el rol de streamer se cambia por SQL manual, que la caché no ve; con más de una instancia la invalidación no cruza procesos. Rechazada.

**Forma B (elegida): una sola query.** `me(token)` hace `account_sessions JOIN accounts` y los mismos LEFT JOIN y `EXISTS` que `profile(id)`. La base sigue siendo el único dueño. `profile(id)` y `me(token)` comparten el `SELECT` y difieren solo en `FROM/WHERE`. Firma, tipo devuelto (`AccountProfile`) y errores (`SessionError`, mismos mensajes) sin cambios: ningún llamador cambia.

### Caché HTTP de config
Helper local en `app.ts`, llamado solo en el camino de éxito, después de calcular el cuerpo:

| Endpoint | Depende de | Política (éxito) | Error |
|---|---|---|---|
| `/api/plot/v1/config` | env | `public, max-age=300` + `Vary: Origin` | n/a |
| `/api/plot/v1/packages` | env | `public, max-age=300` + `Vary: Origin` | n/a |
| `/api/managed-wallet/config` | env | `public, max-age=300` + `Vary: Origin` | 503 sin provider o error del provider: `no-store` (heredado del middleware) |
| `/api/google/config` | env | `public, max-age=300` + `Vary: Origin` | n/a |
| `/api/auth/config` | Origin/Host | `private, max-age=300` + `Vary: Origin` | n/a |
| `/api/twitch/config` | env + Origin/Host | `private, max-age=300` + `Vary: Origin` | n/a |

Todo lo demás conserva el `no-store` del middleware global.

### Archivos a tocar (para las specs)
`src/cloud/request-limits.ts` (nuevo), `src/cloud/app.ts`, `src/cloud/accounts.ts`, `tests/request-limits.test.ts` (nuevo), `tests/cloud.test.ts`, `tests/analytics.test.ts`, `docs/deployment/plot-cash-20261129.md` (error por instancia y Cache Rule opcional), `measure.sh` de esta carpeta (token opcional). `lol-operator-router.ts` y `database.ts` no cambian.

## Decisiones tomadas

1. **Qué nombres pasan a memoria.** `public`, `auth`, `events`, `waitlist` y `bot-auth` protegen capacidad: si alguien inunda, conviene rechazar sin tocar la base. `lol-operator-password` (10/min) protege un secreto compartido contra adivinanza: ahí importa el conteo exacto entre instancias y reinicios (un deploy por merge reiniciaría el contador en memoria), y se usa unas pocas veces por día, así que la query no pesa. **Se queda en la base, sin cambios** (`Database.allowRequest`, `Retry-After: 60`). Evidencia: `lol-operator-router.ts:32` es su único uso fuera de `app.ts`, y `plot-lol-api.env` es env del mismo contenedor `plot-api` (`deploy/plot-deploy.sh`, override `plot-api.env_file`), no otro despliegue.
2. **Error por instancia acotado.** Hay 1 `plot-api` (`plot-deploy.sh`, `.railway/railway.ts`, un solo `listen`). Con N réplicas el tope efectivo de cada nombre en memoria es como mucho N×tope; un reinicio abre una ventana nueva (como mucho un tope extra por reinicio). Se documenta en el comentario del módulo y en `docs/deployment/plot-cash-20261129.md`. El ticket acepta explícitamente "error por instancia acotado y documentado".
3. **`Retry-After` en todos los 429.** Los de memoria devuelven los segundos hasta la próxima ventana (`ceil`, 1..60), calculados con el mismo reloj inyectado. Se agrega a `waitlist` (también al 429 JSON del form nativo, que hoy no redirige y se deja así) y a `bot-auth`. `lol-operator-password` mantiene `60` (cota superior válida). `events` nunca responde 429 (descarta en silencio) y sigue igual.
4. **La base caída ya no corta el paso por el límite.** El middleware compartido deja de responder `503 Database unavailable`: el límite en memoria no falla. Los endpoints que usan la base siguen devolviendo 503 desde su handler (`route()`); los que no la usan pasan a funcionar. Es una mejora, no un cambio de contrato.
5. **Sin caché de sesión, una sola query.** Ver Forma B. El ticket acepta "a lo sumo una query". Una caché no puede ver cambios de rol por SQL manual (`README.md:49-60`, ningún código escribe `identity_roles`) y bajaría de 1 a 0 queries solo en repeticiones. Logout, unlink y cambio de rol siguen surtiendo efecto en el request siguiente sin trabajo extra.
6. **`EXISTS` sin índice nuevo.** Prototipo (`EXPLAIN` en Postgres desechable con `scripts/with-postgres.sh`): la sesión entra por `account_sessions_pkey`, las identidades por `account_identities_namespace_account_id_provider_key`, el rol por `identity_roles_pkey`, y el `EXISTS` usa `plot_twitch_markets_pkey` con `Index Cond: namespace AND broadcaster` y filtro `operator_managed`. Recorre solo los mercados de ese canal.
7. **Presupuesto de queries.** El prototipo contando `pool.query` dio 3 y 4 queries hoy. Después: `/api/account/me` ≤ 1, `/api/plot/v1/account` ≤ 2 (el `fixtureProvider().account` no usa la base). El test espía `db.pool.query` y `db.pool.connect` (no `db.query`, que delega en `pool.query` y contaría doble; `connect` cubre transacciones).
8. **Tests del límite sin esperar un minuto.** Unitarios de `requestLimits` con reloj falso: tope exacto por nombre (N pasa, N+1 no), ventana nueva al cruzar el minuto, `retryAfter` correcto y nombres independientes. HTTP: se inyecta la instancia en `cloudApp`, se llena `public` con `take()` directo y se verifica 429 + `Retry-After`; se adelanta el reloj y vuelve 200. Igual para `auth`, `waitlist` y `bot-auth`. Se reescriben los dos tests que manipulaban la tabla (`tests/cloud.test.ts:84` waitlist y `tests/analytics.test.ts:93-100` events) para usar la instancia inyectada; la propiedad "events lleno no consume `public`" se prueba igual con la instancia. `tests/cloud.test.ts:22` (`db.allowRequest`) y la limpieza de `tests/analytics.e2e.ts:59` quedan, porque la tabla y el método siguen.
9. **Política de caché.** `max-age=300`: la config solo cambia con un deploy, y como mucho 5 min de config vieja tras un deploy cuesta, en el peor caso, una transacción fallida en devnet, no fondos. Los dos que dependen de Origin/Host van `private` porque Cloudflare ignora `Vary` y podría servir el origen de otro host; el front no los usa (research), así que no se pierde nada. `Vary: Origin` siempre en los seis, porque `Access-Control-Allow-Origin` depende del Origin. La cabecera se pone después de calcular el cuerpo y solo si sale 200, así que el 503 de managed-wallet (sin provider o `ProviderError` 503 de `solana-provider.ts:123`, o el `notFound` de Byte) sigue `no-store`. El front pide estas URLs sin `cache:'no-store'` (`managed-wallet-provider.tsx:25`, `mobile-app.tsx:82`, `plot-funding-panel.tsx:180`, `provider-purchase-panel.tsx:26`), así que el navegador las reutiliza sin tocar el front.
10. **La Cache Rule de Cloudflare no bloquea el merge automático.** El código es correcto con o sin la regla: sin ella Cloudflare sigue en `DYNAMIC` y el navegador ya reutiliza. No es un paso de despliegue necesario, así que la PR se encola con `gh pr merge --merge --auto` (AGENTS.md). La regla queda documentada como seguimiento opcional (ver Design Questions).
11. **`/api/health` sin cambios.** Está registrado antes del middleware de límite y no se toca. Se agrega un test de regresión: con `public` lleno sigue respondiendo 200 con los mismos campos.
12. **Medición.** "Antes" ya está en el research (`measure.sh`, n=20). "Después": tras el deploy automático, `measure.sh 20` y comentario en la PR con la misma tabla. Sin una cuenta en producción, el token inválido sirve de proxy: después del cambio, token válido e inválido hacen el mismo único round trip (la query con join devuelve 0 o 1 fila). "Antes, válido" se estima como inválido + 1 round trip. Esperado: exceso sobre `/live` de ≈150 ms a ≈45 ms; sin token, de ≈60 ms a ≈0. `measure.sh` acepta un `PLOT_MEASURE_TOKEN` opcional, que nunca se commitea, por si el usuario quiere medir una sesión real. El desglose por request queda en el test de presupuesto de queries.

## Design Questions

Ninguna abierta (Q1 resuelta abajo).

### Q1 · Cache Rule de Cloudflare para los 4 endpoints de config `public`
Cloudflare Free no cachea rutas sin extensión sin una Cache Rule del panel, y el repo no tiene acceso ni IaC de Cloudflare. Es una decisión de permisos u operación: alguien con acceso a la zona tiene que crearla. Además solo es segura si ningún cliente de navegador de otro origen (`ALLOWED_ORIGINS` de prod, fuera del repo) lee esos endpoints, porque Cloudflare ignora `Vary: Origin` y podría servir un `Access-Control-Allow-Origin` ajeno.
- **A (Recommended):** merge automático ahora. La regla (ruta exacta de los 4 endpoints, "Eligible for cache", respetar el `Cache-Control` del origen) queda documentada en `docs/deployment/` como seguimiento para el usuario, después de revisar `ALLOWED_ORIGINS`. La parte "Cloudflare" del criterio se verifica cuando se aplique (`cf-cache-status: HIT`). Trade-off: el issue cierra con ese punto pendiente de un paso manual.
- **B:** sacar a Cloudflare del alcance y quedarse con la caché del navegador. Trade-off: más simple, pero la primera carga de `/app` sigue yendo al origen para la config de la billetera.
- **C:** no encolar la PR hasta que el usuario cree la regla. Trade-off: bloquea las mejoras de rate limit y sesión por un paso que no afecta su corrección.

## Resolved Design Questions

### Q1 · Cache Rule de Cloudflare → A
**A: merge automático ahora y la regla documentada como seguimiento opcional.** Lo resolvió el coordinador sin preguntar, porque elegir A no crea ningún permiso ni configuración. La decisión de crear la regla, y la revisión previa de `ALLOWED_ORIGINS`, siguen siendo del dueño, que la ve en la PR (Blast Radius, como paso opcional y no requerido) y en `docs/deployment/plot-cash-20261129.md`. El código es correcto con o sin la regla (Decisión 10).
- Patrón: los endpoints `public` mandan `Cache-Control: public, max-age=300`; cuando exista la regla, Cloudflare los cachea respetando el origen, y se verifica con `cf-cache-status: HIT`.
- Descartadas: B (deja sin documentar una mejora gratuita para la primera carga) y C (bloquea rate limit y sesión por un paso que no afecta su corrección).

## Patterns to follow

**Límite compartido**, actual (`src/cloud/app.ts:121`):
```ts
try{const name=...?'auth':'public';if(!await documents.allowRequest(name,name==='auth'?120:1200)){res.set('Retry-After','60').status(429).json({error:'Too many requests. Try again in a minute.'});return;}next();}catch{res.status(503).json({error:'Database unavailable'});}
```
Propuesto:
```ts
const limits=options.requestLimits??requestLimits();
const tooMany=(res:express.Response,retryAfter:number,error:string)=>res.set('Retry-After',String(retryAfter)).status(429).json({error});
// middleware
const decision=limits.take(name);if(!decision.allowed){tooMany(res,decision.retryAfter,'Too many requests. Try again in a minute.');return;}next();
// waitlist / bot-auth: mismo patrón, mismos mensajes de hoy
```

**Sesión**, actual (`src/cloud/accounts.ts:27-31`): `SELECT account_id FROM account_sessions ...` y después `this.profile(id)`.
Propuesto:
```ts
private async read(from:string,where:string,values:unknown[]):Promise<AccountProfile>{ /* SELECT común (el de profile) + from + where; sin fila → SessionError('Invalid session. Sign in again.') */ }
profile(id:string){return this.read('plot_private.accounts account','account.namespace=$1 AND account.id=$2',[this.namespace,id]);}
me(token:string){if(!token)throw new SessionError('Sign in to continue.');
 return this.read('plot_private.account_sessions session JOIN plot_private.accounts account ON account.namespace=session.namespace AND account.id=session.account_id','session.namespace=$1 AND session.token_hash=$2',[this.namespace,tokenHash(token)]);}
```

**Caché de config**, actual (`src/cloud/app.ts:139`): `res.json(walletProvider.managedWalletConfig())` con el `no-store` global.
Propuesto:
```ts
const cacheFor=(res:express.Response,scope:'public'|'private')=>res.set('Cache-Control',`${scope}, max-age=300`).vary('Origin');
// const body=walletProvider.managedWalletConfig(); cacheFor(res,'public').json(body);
```

**Conteo de queries**, patrón existente en `tests/cloud.test.ts:45-53` (reemplazar `db.pool.query` por un contador). Para el presupuesto, envolver en vez de reemplazar: `const original=db.pool.query.bind(db.pool); db.pool.query=((...a)=>{count++;return original(...a);}) as typeof db.pool.query;`, más lo mismo con `db.pool.connect`.
