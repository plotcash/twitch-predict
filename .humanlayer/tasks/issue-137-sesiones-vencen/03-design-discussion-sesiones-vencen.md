---
task: issue-137-sesiones-vencen
type: design-discussion
repo: plotcash/twitch-predict
branch: agent/issue-137-las-sesiones-no-vencen-ni-se-pueden-cerr-muzo
sha: 38e9eb396159627fa722344d55935905fcdb80f6
---
# Design discussion: las sesiones vencen y se pueden cerrar desde otro dispositivo

## Summary of change request
Una sesión de cuenta tiene que dejar de servir después de un tiempo sin uso y de un máximo absoluto (los dos configurables y documentados). Usar la app renueva la inactividad escribiendo en la base como mucho una vez por intervalo. Las sesiones vencidas se borran solas. Desde el perfil se cierran las demás sesiones de la cuenta. Una sesión vencida lleva al login con un mensaje claro y no toca las operaciones pendientes guardadas por wallet. La migración funciona con el código anterior y las sesiones existentes empiezan a contar desde el despliegue. No se agregan round trips a la lectura de sesión (#130).

## Current State
- Al iniciar sesión, el dispositivo guarda un token que sirve para siempre. Solo deja de servir si ese mismo dispositivo toca "Log out".
- Un teléfono perdido o viejo sigue con la cuenta abierta, y el usuario no tiene cómo cerrarla desde otro lado.
- Si el servidor rechaza el token, la app vuelve a la pantalla "Sign in" sin explicar por qué. Las operaciones pendientes por wallet quedan guardadas.
- El perfil muestra las cuentas conectadas y "Log out". No hay ninguna acción sobre otros dispositivos.
- Cada inicio de sesión agrega una fila que no se borra nunca.

## Desired End State
- Una sesión que pasa el tiempo de inactividad sin usarse, o que llega a su vida máxima, deja de servir: la próxima request devuelve 401, igual que hoy con un token desconocido.
- Mientras la app está abierta y visible (polling cada 10 s, que se pausa con la pestaña oculta), la sesión se renueva. La base registra el uso como mucho una vez por hora y por sesión.
- En el perfil, una fila "Sign out other devices" cierra todas las sesiones de la cuenta menos la actual y confirma con un texto ("Signed out 2 other devices." / "No other devices were signed in.").
- El dispositivo cerrado o vencido vuelve a "Sign in" con el aviso "Your session ended. Sign in again." (`role="status"`, con texto y no solo color). Sus operaciones pendientes por wallet siguen ahí.
- En ese mismo momento la web también cierra la sesión de Crossmint del navegador (`managed.logout()`, best-effort), así que volver a entrar con "Continue with Google or email" pide el OTP otra vez.
- Por defecto una sesión vence a los 30 días sin uso o a los 90 días de vida (`PLOT_SESSION_IDLE_HOURS=720`, `PLOT_SESSION_MAX_HOURS=2160`).
- Las sesiones vencidas desaparecen de la tabla sin intervención.
- Al desplegar, nadie pierde la sesión: las sesiones existentes cuentan inactividad y vida máxima desde el momento de la migración.

## What we're not doing
- Lista de dispositivos o sesiones con nombre, user-agent o IP: no hay esos datos y guardarlos suma datos personales. El ticket pide "cerrar las demás", no elegir cuál.
- Rotar el token al renovar, o pasar el token de `localStorage` a una cookie.
- Cerrar sesiones automáticamente al desvincular una identidad o al perder el rol de streamer.
- Cambiar los 401 de `/api/plot/v1/*` (`'Account unavailable'`, `'PLOT read unavailable'`) o agregar códigos de error tipados.
- Que los paneles que leen `localStorage.pointsToken` directamente reaccionen al 401: el polling de 10 s del snapshot ya detecta la sesión caída y muestra "Sign in".
- Un loop nuevo en el worker para barrer sesiones.
- La sesión del operador LoL (cookie HMAC propia, `SESSION_MS`).
- Las sesiones de los proveedores de identidad: Crossmint (cookies/storage `crossmint-jwt` y `crossmint-refresh-token`, refresh de ~30 días según documentación no oficial) no se revoca desde el servidor porque no conocemos una API para eso; solo se cierra del lado del navegador (ver Q2). Las sesiones de Twitch y Google OAuth y la conexión de Phantom viven en el proveedor o en la wallet y quedan fuera de nuestro control: cerrar Plot no las cierra.

## Proposed End State Architecture

### Forma de los datos (primero)
Fila de sesión después de la migración `024-account-session-expiry.sql`:

```
plot_private.account_sessions
 namespace     text        NOT NULL          -- igual
 token_hash    text        NOT NULL          -- igual (PK con namespace)
 account_id    text        NOT NULL          -- igual (FK CASCADE)
 created_at    timestamptz NOT NULL DEFAULT now()   -- igual, no se reescribe
 last_used_at  timestamptz NOT NULL DEFAULT now()   -- nuevo: base de la inactividad
 counted_from  timestamptz NOT NULL DEFAULT now()   -- nuevo: base de la vida máxima
```

Se guardan instantes y no vencimientos (`expires_at`). Así, si cambia la configuración, el cambio vale para todas las sesiones, y el código viejo que inserta `(namespace,token_hash,account_id)` sigue llenando bien las dos columnas por default. Para las filas existentes, `counted_from` vale el instante de la migración, aunque su `created_at` sea viejo: eso hace que "empiecen a contar desde el despliegue".

Política (en el servidor, valores por entorno):

```ts
// src/cloud/session-policy.ts
export type SessionPolicy={idleMs:number;maxMs:number;touchMs:number};
export function sessionPolicy(env:NodeJS.ProcessEnv=process.env):SessionPolicy;
// PLOT_SESSION_IDLE_HOURS (default 720 = 30 días), PLOT_SESSION_MAX_HOURS (default 2160 = 90 días) — Q1
// enteros positivos, max >= idle; si no, lanza `Invalid PLOT_SESSION_*` al construir.
// touchMs = min(1 h, idleMs/2): fijo, no configurable.
```

Una sesión es válida si `last_used_at > now() - idle` **y** `counted_from > now() - max`.

### Dos formas evaluadas (límite Accounts / app / worker / web)

**Forma A, elegida: `Accounts` es el único dueño del ciclo de vida.**
```ts
class Accounts {
 constructor(database:Database, policy:SessionPolicy=sessionPolicy());
 me(token):Promise<AccountProfile>;      // misma firma; una sola sentencia: valida + renueva si toca
 logout(token):Promise<void>;            // igual
 logoutOthers(token):Promise<number>;    // nuevo: cierra las demás de la cuenta, devuelve cuántas
 // login(): además borra las sesiones vencidas del namespace (barrido oportunista)
}
// app.ts: POST /api/account/sessions/close-others -> {closed:number} vía route() (401 si la sesión no sirve)
```
Los seis lugares que hacen `new Accounts(database)` (app, runtime, twitch-bot, lol-creation, byte-provider, solana-provider) y todos los llamadores de `me()` quedan sin cambios: no tienen que saber de vencimiento ni de renovación. Los tests pasan una política explícita si la necesitan.

**Forma B, descartada: vencimiento guardado y renovación afuera.** `login()` escribe `expires_at`; un middleware de `app.ts` hace `UPDATE last_used_at` después de autenticar, y un loop del worker borra las vencidas. La renovación sería una segunda query por request (rompe `tests/session-query.test.ts`: ≤1 en `/api/account/me`). El estado de la sesión quedaría repartido entre `Accounts`, `app.ts`, `provider-router`, `plot/router` y el worker. Cada router nuevo tendría que acordarse de renovar. Además, `expires_at` fija la configuración del día del login.

Motivo de A: un solo dueño (`Accounts`) para validar, renovar, barrer y revocar, sin cambios en quienes llaman y sin round trips extra.

### Lectura de sesión: una sentencia
```sql
WITH session AS (
  SELECT * FROM plot_private.account_sessions
  WHERE namespace=$1 AND token_hash=$2
    AND last_used_at > now() - make_interval(secs => $3)   -- idle
    AND counted_from > now() - make_interval(secs => $4)   -- max
), touched AS (
  UPDATE plot_private.account_sessions s SET last_used_at=now() FROM session
  WHERE s.namespace=session.namespace AND s.token_hash=session.token_hash
    AND session.last_used_at < now() - make_interval(secs => $5)  -- touch
)
SELECT ...columnas actuales de read()... FROM session JOIN plot_private.accounts account ON ...
```
`read()` ya recibe `from/where/values`; `me()` le pasa el prefijo `WITH` y `FROM session JOIN accounts`. Sigue siendo un solo `pool.query`.

### Web: forma del estado "sesión terminada"
- Elegida: `useSnapshot` devuelve además `ended:boolean`. Vale `true` cuando había `pointsToken` antes de `client.me()` y la respuesta fue 401. Vuelve a `false` al iniciar sesión. `PhoneApp` pasa `notice` a `<AuthGate notice=…>`, que lo muestra arriba de los botones. Hay un solo dueño (el hook) y nada nuevo persistido.
- Descartada: una bandera en `sessionStorage` escrita por `clear()` del account-client y leída por `AuthGate`. Agrega una clave más que limpiar, y su dueño quedaría repartido entre el cliente y la pantalla.
- Reacción a `ended` (Q2): `PhoneApp` (que ya está dentro de `ManagedWalletProvider`) llama una vez a `endProviderSession(managed.logout)` cuando `ended` pasa a `true` y el SDK terminó de cargar (`managed.status!=='loading'`). La función nunca lanza. No toca `localStorage` salvo lo que ya borra `client.me()` (`pointsToken`), así que las operaciones pendientes por wallet quedan.

```ts
// src/ui/lib/session-end.ts (sin React, testeable con node --test)
export const SESSION_ENDED_NOTICE='Your session ended. Sign in again.';
/** sent: token que llevó la lectura; current: el guardado después. Un 401 de ese token, sin reemplazo, es una sesión terminada. */
export function sessionEnded(sent:string|null,error:unknown,current:string|null):boolean;
/** Best-effort: cierra la sesión del proveedor que podría crear otra de Plot sin OTP. Nunca lanza. */
export async function endProviderSession(logout:()=>Promise<void>):Promise<void>;
```

```mermaid
flowchart LR
 W[Web: Bearer token] -->|cada request autenticada| ME[Accounts.me: 1 sentencia]
 ME -->|válida| OK[perfil + touch si pasó 1 h]
 ME -->|vencida / cerrada / desconocida| E401[401 'Invalid session. Sign in again.']
 E401 --> SNAP[useSnapshot: había token -> ended=true]
 SNAP --> GATE[AuthGate notice: 'Your session ended. Sign in again.']
 SNAP --> CM[endProviderSession: managed.logout, best-effort]
 CM -.->|borra crossmint-jwt / refresh en el navegador| CX[(Crossmint SDK)]
 LOGIN[login()] -->|DELETE vencidas del namespace| T[(account_sessions)]
 PROF[Perfil: Sign out other devices] -->|POST /api/account/sessions/close-others| LO[Accounts.logoutOthers]
 LO -->|DELETE misma cuenta, otro hash| T
```

## Decisiones tomadas
1. **Lectura y renovación en una sola sentencia (CTE con `UPDATE`).** Evidencia: prototipo en Postgres 18 local (`scripts/with-postgres.sh` + psql, fuera del repo). Con `last_used_at` de hace 2 h, la sentencia devolvió la cuenta y actualizó `last_used_at`. Una segunda llamada inmediata devolvió la cuenta sin volver a escribir. Con `last_used_at` de hace 721 h devolvió 0 filas y no tocó la fila. Es un solo `pool.query`, así que respeta ≤1 / ≤2 de `tests/session-query.test.ts` y lo que pide #130.
2. **Migración aditiva: `ADD COLUMN IF NOT EXISTS last_used_at` y `counted_from`, las dos `timestamptz NOT NULL DEFAULT now()`, sin `UPDATE` ni índice.** Evidencia: en el prototipo, las filas existentes recibieron el instante de la migración en las dos columnas (con `created_at` de hace 400 días intacto), y un `INSERT` con las columnas del código viejo funcionó. `now()` no es volátil, así que `ADD COLUMN` con ese default no reescribe la tabla (PG ≥ 11). Mismo patrón que 014, 016 y 020. Durante el reemplazo, el código viejo ignora las columnas, y un rollback de imagen las deja sin efecto.
3. **`counted_from` como columna aparte, en vez de reescribir `created_at`.** Un `UPDATE` de toda la tabla dentro de la transacción de migración bloquea filas mientras corre el código viejo, y además borra un dato real. Una columna con default solo cambia metadatos.
4. **Se guardan instantes y los límites se calculan al leer.** Así se cumple "configurables" de verdad: cambiar la variable vale para todas las sesiones, y el código viejo no necesita escribir nada.
5. **Configuración: `PLOT_SESSION_IDLE_HOURS` y `PLOT_SESSION_MAX_HOURS`, en horas, validadas al construir `Accounts` (lanza `Invalid <KEY>`).** Sigue el patrón de `PLOT_SPONSOR_RENT_WINDOW_HOURS` y de `limit/count` en `plot/runtime.ts`. Se documentan en `.env.example` y en la lista de variables de `docs/plot-onchain-integration.md`. Un valor inválido rompe el arranque y el deploy vuelve a la imagen anterior por el health check.
6. **Intervalo de renovación fijo: `min(1 h, idle/2)`.** El ticket pide configurables solo los dos límites. Una hora de imprecisión sobre días de inactividad no cambia el resultado.
7. **Renueva cualquier lectura de sesión válida, incluido el polling.** `poll()` se pausa con `document.hidden`, así que solo renueva una pestaña visible ("usar la app"). La vida máxima corta igual una pestaña abierta para siempre.
8. **Barrido oportunista dentro de `login()`: `DELETE` de las sesiones vencidas del namespace.** Es el mismo patrón que `auth_challenges` en `challenge()` y `oauth_flows` en `save()`. No suma round trips a las requests autenticadas ni un loop nuevo con lease. La tabla queda acotada a las sesiones vivas. Corre después de confirmar la transacción del login y sus errores se ignoran: así no retiene locks de filas vencidas mientras dura el login, y un fallo del barrido no impide entrar.
9. **El servidor no distingue "vencida", "cerrada desde otro dispositivo" y "desconocida": las tres son 401 `'Invalid session. Sign in again.'`.** Las vencidas pueden estar ya borradas, y distinguirlas le daría información a quien tenga un token viejo. Se mantiene el contrato de `tests/session-query.test.ts`.
10. **El aviso lo decide la web: había token y llegó 401 → "Your session ended. Sign in again."** Con un solo texto alcanza para vencida y para cerrada desde otro lado, sin cambiar la API.
11. **Las operaciones pendientes no se tocan.** Hoy un 401 solo borra `pointsToken` (y solo si sigue siendo el mismo). El cambio no agrega limpieza: el E2E siembra `plot.managed.intent.v1.x` y verifica que siga después del cierre.
12. **"Cerrar las demás" = `POST /api/account/sessions/close-others` → `{closed:number}`, implementado como `me(token)` y luego `DELETE` de la misma cuenta con otro hash.** Usa `route()`, así que una sesión inválida da 401. No es un camino caliente, así que la segunda query no importa. La sesión actual sigue sirviendo.
13. **UI: una fila más en el perfil, arriba de "Log out", con un botón "Sign out other devices" (estilo `.phone-logout`, mínimo 44 px, sin confirmación) y el resultado en texto con `role="status"`.** "Log out" y "Disconnect" ya actúan al primer toque. La acción no afecta este dispositivo y se deshace iniciando sesión de nuevo. Ocupa el ancho completo debajo de `22rem` (360/320 px), como `.phone-connected-action`.
14. **El botón se muestra siempre, sin conteo previo.** Contar las sesiones obligaría a cambiar la consulta de `me()` o a sumar una lectura. El resultado ("No other devices were signed in.") ya informa.
15. **Tests:** unitarios con `withDatabase`, envejeciendo filas con `UPDATE … now()-interval` (patrón existente; `Accounts` no tiene reloj): vence por inactividad, vence por máximo, renueva solo pasado el intervalo, fila vieja migrada sigue sirviendo, barrido en login, `logoutOthers` y política inválida. `session-query.test.ts` mantiene el presupuesto. Un E2E a 360 px con dos `browser.newContext()` y el mismo wallet (`tests/auth.e2e.ts`) cierra el otro dispositivo, recarga el segundo y ve el aviso con la operación pendiente intacta.
16. **La decisión "sesión terminada" y la llamada al proveedor viven en `src/ui/lib/session-end.ts`, sin React.** Así se prueban con `node --test` (no hay test de componentes React en `tests/*.test.ts`), y `useSnapshot`/`PhoneApp` solo las llaman. El E2E no puede verificar el logout real de Crossmint: necesita la clave staging (`tests/managed-app.e2e.ts` se salta sin ella).
17. **No hay paso manual de despliegue.** Las dos variables tienen default y la migración es aditiva: la PR se puede encolar en la merge queue.

## Design Questions
(ninguna abierta)

## Resolved Design Questions

### Q1 · Valores por defecto de inactividad y vida máxima — resuelta por el dueño (ram4-dev)
**Elegida: A. Inactividad 30 días, máximo 90 días** (`PLOT_SESSION_IDLE_HOURS=720`, `PLOT_SESSION_MAX_HOURS=2160`).
- Rationale: la cuenta mueve dinero, y en móvil volver a entrar cuesta un deep link de Phantom o un login social. Con A, quien usa la app al menos una vez por mes no pierde la sesión hasta los 3 meses, y un dispositivo perdido queda abierto como mucho 30 días sin uso. Los dos valores se cambian por entorno sin desplegar código.
- Pseudocódigo:
```ts
const DEFAULT_IDLE_HOURS=720,DEFAULT_MAX_HOURS=2160;
export function sessionPolicy(env=process.env):SessionPolicy{
 const idle=hours(env,'PLOT_SESSION_IDLE_HOURS',DEFAULT_IDLE_HOURS),max=hours(env,'PLOT_SESSION_MAX_HOURS',DEFAULT_MAX_HOURS);
 if(max<idle)throw new Error('Invalid PLOT_SESSION_MAX_HOURS');
 const idleMs=idle*3_600_000;return {idleMs,maxMs:max*3_600_000,touchMs:Math.min(3_600_000,idleMs/2)};
}
```
- Descartadas:
  - B. 14 días / 30 días (`336`/`720`): fricción mensual; obliga a todos a volver a entrar cada mes, y más seguido en móvil.
  - C. 30 días / 365 días (`720`/`8760`): un token robado y usado seguido vive un año.

### Q2 · Sesión de Crossmint cuando la sesión de Plot termina — resuelta por el dueño (ram4-dev)
Contexto: "Continue with Google or email" canjea un JWT de Crossmint por un token de Plot (`src/ui/managed-login-button.tsx`, `src/cloud/auth.ts:23`). La sesión de Crossmint (`crossmint-jwt`, `crossmint-refresh-token`; refresh de ~30 días según documentación no oficial) vive en el navegador y no conocemos una API para revocarla desde el servidor. El logout de Plot ya llama a `managed.logout()` (`src/ui/mobile-app.tsx:67-74`). Sin cambios, un dispositivo cerrado desde otro lado (o vencido) vuelve a entrar con un toque: `ManagedLoginButton` ve `status==='ready'` y canjea el JWT vivo sin OTP.

**Elegida: cuando la web recibe el 401 de una sesión que tenía (vencida o cerrada desde otro dispositivo), también llama a `managed.logout()`.**
- Rationale: cerrar las demás sesiones tiene que cerrar de verdad el acceso en ese dispositivo. Es best-effort del lado cliente: si el dispositivo no vuelve a abrir la app, la sesión de Crossmint sigue en su navegador, pero no sirve para Plot sin pasar de nuevo por el canje (que en ese dispositivo pasaría a pedir OTP en cuanto abra la app). Las operaciones pendientes por wallet se conservan: la llamada no toca `localStorage` de Plot.
- Pseudocódigo:
```ts
// useSnapshot.refresh
const sent=localStorage.getItem('pointsToken');
const account=await client.me().catch(error=>{
 if(sessionEnded(sent,error,localStorage.getItem('pointsToken')))setEnded(true);
 if(status(error)===401||!localStorage.getItem('pointsToken'))return undefined;throw error;});
if(hasPointsIdentity(account))setEnded(false);
// PhoneApp
const managed=useManagedWallet(),cleared=useRef(false);
useEffect(()=>{if(!ended){cleared.current=false;return;}
 if(cleared.current||managed.status==='loading')return;cleared.current=true;void endProviderSession(managed.logout);},[ended,managed.status]);
```
- Descartadas:
  - Dejar viva la sesión de Crossmint: un dispositivo cerrado desde otro lado vuelve a entrar sin OTP con un toque.
  - Revocar la sesión de Crossmint desde el servidor: no hay API conocida.
- Fuera de alcance (documentado en "What we're not doing"): sesiones de Twitch y Google OAuth y la conexión de Phantom; son del proveedor o de la wallet.

## Patterns to follow

Columna nueva con default, compatible con el código viejo (`migrations/014-market-provider.sql:1-3`, `020`):
```sql
-- actual (014)
ALTER TABLE ... ADD COLUMN provider_id text NOT NULL DEFAULT 'solana-devnet';
-- propuesto (024-account-session-expiry.sql)
ALTER TABLE plot_private.account_sessions
 ADD COLUMN IF NOT EXISTS last_used_at timestamptz NOT NULL DEFAULT now(),
 ADD COLUMN IF NOT EXISTS counted_from timestamptz NOT NULL DEFAULT now();
```

Limpieza oportunista (`src/cloud/auth.ts:11`, `src/cloud/oauth-flows.ts:8`), aplicada en `Accounts.login()` después de confirmar la transacción (best-effort):
```ts
// propuesto
await this.database.query(`DELETE FROM plot_private.account_sessions WHERE namespace=$1
 AND (last_used_at <= now()-make_interval(secs=>$2) OR counted_from <= now()-make_interval(secs=>$3))`,
 [this.namespace,this.policy.idleMs/1000,this.policy.maxMs/1000]);
```

`me()` reutiliza `read(from,where,values)` (`src/cloud/accounts.ts:9-31`):
```ts
// actual
return this.read('plot_private.account_sessions session JOIN plot_private.accounts account ON ...','session.namespace=$1 AND session.token_hash=$2',[ns,tokenHash(token)]);
// propuesto: read() acepta un prefijo WITH; from = 'session JOIN plot_private.accounts account ON ...'
```

Duración por entorno (`src/cloud/plot/runtime.ts:59,92`):
```ts
// actual
const hours=limit(env,'PLOT_SPONSOR_RENT_WINDOW_HOURS'); // lanza Invalid <KEY>
// propuesto
const idle=hours(env,'PLOT_SESSION_IDLE_HOURS',DEFAULT_IDLE_H),max=hours(env,'PLOT_SESSION_MAX_HOURS',DEFAULT_MAX_H);
if(max<idle)throw new Error('Invalid PLOT_SESSION_MAX_HOURS');
```

Envejecer filas en tests (`tests/byte-bet-intents.test.ts:252`):
```ts
await db.query("UPDATE plot_private.account_sessions SET last_used_at=now()-interval '721 hours' WHERE namespace=$1",[db.namespace]);
await assert.rejects(accounts.me(token),{message:'Invalid session. Sign in again.'});
```

Dos dispositivos a 360 px (`tests/auth.e2e.ts:3-13`, `tests/mobile-responsive.e2e.ts:4`):
```ts
test.use({viewport:{width:360,height:800},isMobile:true,hasTouch:true});
const other=await browser.newContext({baseURL:new URL(page.url()).origin,viewport:{width:360,height:800}});
// signIn(page); signIn(otherPage); otherPage siembra plot.managed.intent.v1.x
// page: #profile -> "Sign out other devices" -> status "Signed out 1 other device."
// otherPage.reload() -> región "Sign in" + "Your session ended. Sign in again." + clave pendiente intacta
```
