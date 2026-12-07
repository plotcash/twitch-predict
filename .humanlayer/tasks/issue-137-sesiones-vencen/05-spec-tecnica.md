---
task: issue-137-sesiones-vencen
type: spec-tecnica
issue: 137
functional: 04-spec-funcional.md
design: 03-design-discussion-sesiones-vencen.md
---
# Spec técnica: vencimiento, renovación y cierre de sesiones

## 1. Forma de los datos y dueño del estado

### 1.1 Las dos formas evaluadas
**A (elegida): `Accounts` es el único dueño del ciclo de vida de la sesión.** Valida, renueva, barre y revoca. Quien llama sigue usando `me(token)` sin saber de vencimiento ni de renovación. La política (idle/max/touch) es un valor inmutable que `Accounts` recibe en el constructor, con default leído del entorno.

**B (descartada): vencimiento guardado (`expires_at`) y renovación afuera** (middleware de `app.ts` que hace `UPDATE` después de autenticar, loop del worker que borra). Suma una query por request (rompe ≤1 en `/api/account/me`), reparte el estado entre `Accounts`, `app.ts`, `provider-router`, `plot/router` y el worker, obliga a cada router nuevo a acordarse de renovar, y `expires_at` congela la configuración del día del login.

Motivo de A: un solo dueño por estado (la fila de sesión la escribe y la borra solo `Accounts`), cero cambios en los ~20 llamadores de `me()` y en los seis `new Accounts(database)`, y la renovación queda en la misma sentencia de lectura.

En la web: el estado "sesión terminada" tiene un solo dueño, `useSnapshot` (`ended:boolean`, en memoria). Descartado: bandera en `sessionStorage` escrita por el account-client y leída por `AuthGate` (dos dueños, una clave más para limpiar).

### 1.2 Fila de sesión (después de `024`)
```
plot_private.account_sessions
 namespace     text        NOT NULL                    -- sin cambios
 token_hash    text        NOT NULL                    -- sin cambios; PK (namespace, token_hash)
 account_id    text        NOT NULL                    -- sin cambios; FK -> accounts ON DELETE CASCADE
 created_at    timestamptz NOT NULL DEFAULT now()      -- sin cambios; no se reescribe
 last_used_at  timestamptz NOT NULL DEFAULT now()      -- NUEVO: base de la inactividad
 counted_from  timestamptz NOT NULL DEFAULT now()      -- NUEVO: base de la vida máxima
```
Válida ⇔ `last_used_at > now() - idle` **y** `counted_from > now() - max`. Se guardan instantes, no vencimientos: un cambio de configuración vale para todas las sesiones y el código anterior no tiene que escribir nada nuevo.

### 1.3 Política
```ts
// src/cloud/session-policy.ts (nuevo)
export type SessionPolicy={readonly idleMs:number;readonly maxMs:number;readonly touchMs:number};
export const DEFAULT_SESSION_IDLE_HOURS=720;   // 30 días
export const DEFAULT_SESSION_MAX_HOURS=2160;   // 90 días
/** Lee PLOT_SESSION_IDLE_HOURS y PLOT_SESSION_MAX_HOURS. Ausente o '' -> default.
 *  Valor válido: /^[1-9][0-9]{0,5}$/ (1..999999 h). Si no: throw new Error(`Invalid ${key}`).
 *  max < idle -> throw new Error('Invalid PLOT_SESSION_MAX_HOURS').
 *  touchMs = Math.min(3_600_000, idleMs/2). */
export function sessionPolicy(env:NodeJS.ProcessEnv=process.env):SessionPolicy;
```

## 2. Migración
`migrations/024-account-session-expiry.sql` (nuevo; el siguiente número libre, el runner ordena por nombre):
```sql
-- Sessions expire after inactivity and after a maximum lifetime (issue #137).
-- Additive and compatible with the previous code: it inserts (namespace, token_hash, account_id) and the
-- defaults fill both columns. Existing rows get the migration instant, so they start counting at deploy.
ALTER TABLE plot_private.account_sessions
 ADD COLUMN IF NOT EXISTS last_used_at timestamptz NOT NULL DEFAULT now(),
 ADD COLUMN IF NOT EXISTS counted_from timestamptz NOT NULL DEFAULT now();
```
- Sin `UPDATE`, sin índice nuevo, sin tocar `created_at`. `now()` es estable: Postgres ≥ 11 guarda el valor para las filas existentes como metadato (no reescribe la tabla). El archivo solo nombra `plot_private.account_sessions` (el test de CA-12 lo reemplaza por una tabla temporal).
- Compatibilidad: el código anterior hace `INSERT (namespace,token_hash,account_id)`, `SELECT` por hash con JOIN y `DELETE` por hash; los tres siguen funcionando. Un rollback de imagen no revierte la migración: el código viejo ignora las columnas (las sesiones dejan de vencer mientras dure el rollback y no se renuevan; al volver a desplegar, una sesión usada solo durante un rollback de más de 30 días vencería).
- RLS: la tabla ya tiene RLS habilitado (`012-identity.sql:72-74`); las columnas nuevas no cambian políticas.

## 3. Backend

### 3.1 `src/cloud/accounts.ts`
```ts
constructor(readonly database:Database,private readonly policy:SessionPolicy=sessionPolicy())
```
Los seis `new Accounts(database)` (app, plot/runtime, twitch-bot, lol-creation, byte-provider, solana-provider) no cambian. Un env inválido lanza al construir, o sea al arrancar API/worker.

**`read()`** gana un parámetro opcional `prefix=''` que se antepone al `SELECT` (para el `WITH`). `profile()` no cambia.

**`me(token)`**: misma firma y mismos errores (`''` → `SessionError('Sign in to continue.')`; sin fila → `SessionError('Invalid session. Sign in again.')`). Una sola sentencia (un `pool.query`):
```sql
WITH session AS (
  SELECT namespace, token_hash, account_id, last_used_at FROM plot_private.account_sessions
  WHERE namespace=$1 AND token_hash=$2
    AND last_used_at > now() - make_interval(secs => $3)
    AND counted_from > now() - make_interval(secs => $4)
), touched AS (
  UPDATE plot_private.account_sessions s SET last_used_at=now() FROM session
  WHERE s.namespace=session.namespace AND s.token_hash=session.token_hash
    AND session.last_used_at <= now() - make_interval(secs => $5)
)
SELECT <columnas actuales de read()> FROM session
  JOIN plot_private.accounts account ON account.namespace=session.namespace AND account.id=session.account_id
  LEFT JOIN ... (igual que hoy)
WHERE true
-- values: [namespace, tokenHash(token), idleMs/1000, maxMs/1000, touchMs/1000]
```
Postgres ejecuta el `UPDATE` del CTE aunque el `SELECT` no lo referencie. Validado en prototipo (Decisión 1 del diseño).

**`login()`** (privado): sin cambios dentro de la transacción. Después de que la transacción confirma, `await this.sweep().catch(()=>{})` y devuelve el resultado:
```ts
private async sweep(){await this.database.query(`DELETE FROM plot_private.account_sessions WHERE namespace=$1
 AND (last_used_at <= now()-make_interval(secs=>$2) OR counted_from <= now()-make_interval(secs=>$3))`,
 [this.namespace,this.policy.idleMs/1000,this.policy.maxMs/1000]);}
```
(Si `login()` corre dentro de una transacción heredada, el barrido corre en esa misma; es aceptable.)

**`logoutOthers(token):Promise<number>`** (nuevo):
```ts
/** Ends every other session of this account; returns how many of them were still valid. */
async logoutOthers(token:string){const account=await this.me(token);
 const {rows}=await this.database.query<{closed:number}>(`WITH gone AS (DELETE FROM plot_private.account_sessions
  WHERE namespace=$1 AND account_id=$2 AND token_hash<>$3 RETURNING last_used_at,counted_from)
  SELECT count(*)::int AS closed FROM gone WHERE last_used_at > now()-make_interval(secs=>$4) AND counted_from > now()-make_interval(secs=>$5)`,
  [this.namespace,account.id,tokenHash(token),this.policy.idleMs/1000,this.policy.maxMs/1000]);
 return rows[0]?.closed??0;}
```
Borra también las otras ya vencidas, pero solo cuenta las vigentes (el mensaje habla de dispositivos que seguían con sesión).

`logout(token)` no cambia.

### 3.2 `src/cloud/app.ts`
Junto a `/api/account/logout`:
```ts
app.post('/api/account/sessions/close-others',route(async(req,res)=>res.json({closed:await accounts.logoutOthers(bearer(req))})));
```
- `route()` mapea `SessionError` → 401 `{error}`. Pasa por el límite `public` existente. Sin cuerpo requerido (el cliente manda `{}`).

### 3.3 Configuración y documentación
- `.env.example`: agregar
  ```
  # Account sessions end after this many hours without use / after this many hours in total (defaults 720 = 30 days, 2160 = 90 days).
  PLOT_SESSION_IDLE_HOURS=
  PLOT_SESSION_MAX_HOURS=
  ```
  (vacío = default; por eso `sessionPolicy` trata `''` como ausente).
- `docs/account-sessions.md` (nuevo, corto): qué es una sesión, las dos variables con defaults y validación, renovación (como mucho una escritura por hora y sesión), barrido en cada login, "Sign out other devices", el aviso en la web, que las operaciones pendientes por wallet se conservan, la llamada a `managed.logout()` (best-effort, del lado cliente) y qué queda afuera (Crossmint del lado servidor, Twitch/Google OAuth, Phantom).
- `docs/crossmint-integration.md`: una línea en "Recorrido implementado": cuando la sesión de Plot termina (vencida o cerrada desde otro dispositivo) la web también cierra la sesión de Crossmint del navegador.
- Sin paso manual de despliegue: defaults en código, migración aditiva. La PR se encola en la merge queue.

## 4. Web

### 4.1 `src/ui/lib/session-end.ts` (nuevo, sin React)
```ts
export const SESSION_ENDED_NOTICE='Your session ended. Sign in again.';
/** sent: token que llevó la lectura; current: el guardado después del error.
 *  true solo si había token, el error tiene status 401 y nadie lo reemplazó (current es null/'' o igual a sent). */
export function sessionEnded(sent:string|null|undefined,error:unknown,current:string|null|undefined):boolean;
/** Best-effort: cierra la sesión del proveedor gestionado. Atrapa rechazos y excepciones síncronas; nunca lanza. */
export async function endProviderSession(logout:()=>Promise<void>):Promise<void>;
```
Nota: `client.me()` borra `pointsToken` en 401 solo si sigue siendo el mismo, así que en un 401 de la sesión vigente `current` llega `null`. Si `current` es otro token (login nuevo en curso), no es sesión terminada.

### 4.2 `src/ui/lib/other-devices.ts` (nuevo, sin React)
```ts
/** 0 -> 'No other devices were signed in.'; 1 -> 'Signed out 1 other device.'; n -> `Signed out ${n} other devices.` */
export function closedMessage(closed:number):string;
```

### 4.3 `src/ui/mobile-app.tsx`
**`useSnapshot`** agrega `const [ended,setEnded]=useState(false)` y lo devuelve (`{snapshot,loading,error,refresh,ended}`). En `refresh`:
```ts
const sent=localStorage.getItem('pointsToken');
const account=await client.me().catch(error=>{
 if(sessionEnded(sent,error,localStorage.getItem('pointsToken')))setEnded(true);   // si mounted
 if((error as {status?:number}).status===401||!localStorage.getItem('pointsToken'))return undefined;throw error;});
if(mounted.current){if(hasPointsIdentity(account))setEnded(false);setSnapshot(...);setError('');}
```
**`PhoneApp`**:
```ts
const {snapshot,loading,error,refresh,ended}=useSnapshot();
const managed=useManagedWallet(),providerCleared=useRef(false);
useEffect(()=>{
 if(!ended){providerCleared.current=false;return;}
 if(providerCleared.current||managed.status==='loading')return;
 providerCleared.current=true;void endProviderSession(managed.logout);
},[ended,managed.status]);
// screen(): <AuthGate notice={ended?SESSION_ENDED_NOTICE:undefined} onSignedIn={...igual}/>
```
`PhoneApp` ya está dentro de `ManagedWalletProvider` (`PhonePage`). Con el proveedor deshabilitado, `logout` es un no-op. No se borra ninguna otra clave de `localStorage`.

**`Profile`** (fila nueva, después de los bloques de streamer y antes de `{disconnectError&&<ErrorState>}` y "Log out"):
```tsx
const [closing,setClosing]=useState(false),[closedText,setClosedText]=useState('');
const closeOthers=async()=>{
 setClosing(true);setClosedText('');setDisconnectError('');
 try{const r=await client.authRequest<{closed:number}>('/api/account/sessions/close-others',{});setClosedText(closedMessage(r.closed));}
 catch(e){if((e as {status?:number}).status===401){await onRefresh();return;}   // CA-9 por el camino de siempre
  setDisconnectError((e as Error).message||'Could not sign out other devices.');}
 finally{setClosing(false);}
};
<section className="phone-sessions" aria-label="Other devices">
 <button type="button" className="phone-logout" disabled={closing} onClick={()=>void closeOthers()}>{closing?'Signing out…':'Sign out other devices'}</button>
 {closedText&&<p role="status" className="phone-sessions-status">{closedText}</p>}
</section>
```
Error de red: `request` lanza `TypeError`/`AbortError`; su `message` no vacío se muestra; si está vacío, el texto fijo.

### 4.4 `src/ui/components/auth-gate.tsx`
`AuthGate({onSignedIn,notice}:{onSignedIn:...;notice?:string})`. Después de `<p>Access your points…</p>` y antes del grupo de botones:
```tsx
{notice&&<p className="auth-notice" role="status">{notice}</p>}
```

### 4.5 `public/mobile-app.css`
```css
.phone-sessions{display:grid;justify-items:center;gap:8px;margin-top:24px}
.phone-sessions .phone-logout{margin:0}
.phone-sessions-status{margin:0;font-size:13px;color:#b6b1ad;text-align:center}
@media (max-width:22rem){.phone-sessions .phone-logout{width:100%}}
.auth-notice{margin:12px 0 0;padding:10px 12px;border:1px solid #ffffff1c;border-radius:12px;background:rgb(255 255 255/.04);color:#f4f0ed;font-size:14px}
```
Tokens de `DESIGN.md`; el estado lo comunica el texto, no el color. Sin animaciones.

## 5. Seguridad
- El token sigue sin guardarse en claro (sha256). Las columnas nuevas son instantes; no se guardan IP, user-agent ni datos personales.
- El servidor no distingue vencida, cerrada y desconocida: las tres son el mismo 401. Un token viejo no aprende nada.
- `close-others` exige una sesión válida (`me()`), borra solo filas de esa cuenta (`account_id` sale de la sesión, nunca del cuerpo) y no acepta parámetros. Autenticación por header `Authorization`, no por cookie: no hay CSRF. Límite de requests `public` existente.
- La renovación solo extiende la inactividad; la vida máxima (`counted_from`) no se renueva nunca, así que un token robado y usado sin parar muere a los 90 días.
- Crossmint: el cierre es solo del lado cliente y best-effort; un navegador que no vuelve a abrir la app conserva su sesión de Crossmint, pero sin token de Plot. Documentado.
- Configuración inválida falla cerrado al arrancar (el health check del deploy vuelve a la imagen anterior).

## 6. Archivos a tocar
| Archivo | Cambio | Tarea |
|---|---|---|
| `migrations/024-account-session-expiry.sql` | nuevo | T-1 |
| `src/cloud/session-policy.ts` | nuevo | T-2 |
| `.env.example`, `docs/account-sessions.md` (nuevo), `docs/crossmint-integration.md` | docs | T-2 (crossmint: T-7) |
| `src/cloud/accounts.ts` | constructor, `read(prefix)`, `me()`, `sweep()`, `logoutOthers()` | T-3, T-4, T-5 |
| `src/cloud/app.ts` | ruta `close-others` | T-5 |
| `src/ui/lib/session-end.ts` | nuevo | T-6 |
| `src/ui/mobile-app.tsx` | `useSnapshot.ended`, efecto Crossmint, `notice` (T-7); fila del perfil (T-8) | T-7, T-8 |
| `src/ui/components/auth-gate.tsx` | prop `notice` | T-7 |
| `src/ui/lib/other-devices.ts` | nuevo | T-8 |
| `public/mobile-app.css` | `.auth-notice` (T-7); `.phone-sessions*` (T-8) | T-7, T-8 |
| `tests/session-expiry.test.ts` | nuevo | T-1..T-5 |
| `tests/session-query.test.ts` | caso nuevo de renovación | T-3 |
| `tests/session-end.test.ts`, `tests/other-devices.test.ts` | nuevos | T-6, T-8 |
| `tests/session-close-others.e2e.ts` | nuevo | T-9 |

## 7. Tests

### 7.1 Patrones
- Unit con base: `test(name,sqlOptions,()=>withDatabase(async(db,accounts)=>…))`; envejecer con `UPDATE plot_private.account_sessions SET last_used_at=now()-interval '721 hours' WHERE namespace=$1 AND token_hash=$2` (`tokenHash` de `src/cloud/accounts.js`). Política chica explícita: `new Accounts(db,sessionPolicy({PLOT_SESSION_IDLE_HOURS:'2',PLOT_SESSION_MAX_HOURS:'4'}))`.
- "No escribió": comparar `xmin::text` de la fila antes y después (cambia con cualquier `UPDATE`, aunque el valor sea igual) y `last_used_at`.
- HTTP: `withServer(cloudApp(db,config,fixtureProvider()),…)` y `countQueries` de `tests/session-query.test.ts`.
- E2E: `test.use({viewport:{width:360,height:800},isMobile:true,hasTouch:true})`; dos dispositivos con `browser.newContext({baseURL:new URL(page.url()).origin,viewport:{width:360,height:800},isMobile:true,hasTouch:true})` y el mismo `testWallet()` vía `phantomProvider(entry,wallet)` + clic en "Continue with Phantom" (`tests/auth.e2e.ts`). Para envejecer en E2E: `new Database(testDatabaseUrl!,readFileSync('.e2e-fixtures/namespace','utf8').trim(),{env:{}})` (lo escribe `scripts/e2e-server.ts:14`), `UPDATE … WHERE token_hash=tokenHash(token)`, `close()`. Estados con varios `role="status"`: `page.getByRole('status').filter({hasText:…})`.

### 7.2 Casos
`tests/session-expiry.test.ts`:
1. `sessionPolicy` (sin base): `{}` y `''` → 720 h / 2160 h / touch 1 h; idle `'1'` → touch 30 min; `'0'`, `'-1'`, `'1.5'`, `'abc'`, `'1000000'` → `Invalid <KEY>`; max < idle → `Invalid PLOT_SESSION_MAX_HOURS`; `.env.example` y `docs/account-sessions.md` mencionan las dos claves.
2. Inactividad: `last_used_at` −721 h → `accounts.me` rechaza `'Invalid session. Sign in again.'`; HTTP `/api/account/me` → 401 con ese cuerpo. −719 h → sirve.
3. Vida máxima: `counted_from` −2161 h, `last_used_at` now → rechaza; −2159 h → sirve.
4. Configurable y aplica a sesiones existentes: sesión con `last_used_at` −3 h sirve con `new Accounts(db)` y no con la política 2 h/4 h.
5. Renovación: `last_used_at` −2 h → `me` sirve y `last_used_at` ≈ now (< 60 s); una sesión renovada a −719 h → tras `me`, envejecer 2 h más no la vence.
6. Barrido: cuenta X con una vencida por inactividad, una por máximo y una vigente; cuenta Y vigente; `walletLogin('nuevo')` → quedan solo las vigentes y la nueva. Barrido que falla: envolver `db.query` para rechazar las sentencias que contienen `DELETE FROM plot_private.account_sessions` y `last_used_at <=`; `walletLogin` igual devuelve token válido.
7. `logoutOthers`: cuenta con actual + 2 vigentes + 1 vencida, otra cuenta con 1 → devuelve 2; las 3 otras ya no están; la actual sirve; la de la otra cuenta sirve. HTTP `POST /api/account/sessions/close-others` → 200 `{closed:0}` en una segunda llamada; sin token → 401 `{error:'Sign in to continue.'}`; con token vencido → 401 y el conteo de filas de la cuenta no cambia.
8. Migración: en un cliente de `db.pool.connect()`, `CREATE TEMP TABLE account_sessions_legacy(namespace text NOT NULL,token_hash text NOT NULL,account_id text NOT NULL,created_at timestamptz NOT NULL DEFAULT now(),PRIMARY KEY(namespace,token_hash))`, insertar una fila con `created_at=now()-interval '400 days'`; ejecutar el texto de `migrations/024-account-session-expiry.sql` con `plot_private.account_sessions` reemplazado por `pg_temp.account_sessions_legacy` dentro de `BEGIN` y leer `now()` en esa transacción; tras `COMMIT`, `last_used_at = counted_from =` ese `now()` y `created_at` intacto; un `INSERT (namespace,token_hash,account_id)` llena las dos columnas. En la tabla real: una sesión insertada con la forma del código anterior (`INSERT (namespace,token_hash,account_id)` con `created_at` −400 días explícito) sirve con `me()`; el `SELECT` y el `DELETE` por hash del código anterior funcionan.

`tests/session-query.test.ts` (los tres tests actuales se mantienen sin cambios):
9. Nuevo: "renewing a session writes at most once per interval and keeps the query budget": `last_used_at` −2 h; `/api/account/me` → 200 con ≤1 query y `last_used_at` renovado; después tres `/api/account/me` y un `/api/plot/v1/account` seguidos → 200, ≤1 / ≤2 queries cada uno, y `xmin` y `last_used_at` de la fila iguales a los de después de la renovación.

`tests/session-end.test.ts` (sin base):
10. `sessionEnded`: (`'t'`, 401, `null`) → true; (`'t'`, 401, `'t'`) → true; (`null`, 401, `null`) → false; (`'t'`, 401, `'otro'`) → false; (`'t'`, 500, `null`) → false; (`'t'`, `TypeError`, `null`) → false.
11. `endProviderSession`: llama `logout` una vez; con `logout` que rechaza o que lanza síncrono, resuelve sin lanzar.

`tests/other-devices.test.ts` (sin base):
12. `closedMessage(0|1|2|5)` → los cuatro textos de la spec funcional.

`tests/session-close-others.e2e.ts` (360 px, `test.skip(!testDatabaseUrl,…)` solo en el caso que abre la base):
13. "closing other devices signs the other one out with a notice and keeps its pending operations": A y B con el mismo wallet; B guarda `plot.managed.intent.v1.x='pending'`; A en "My profile": a 360 y 320 px el botón "Sign out other devices" mide ≥44 px de alto y no hay scroll horizontal (`scrollWidth<=clientWidth`); clic → `status` "Signed out 1 other device."; A recarga y sigue con `data-signed-in="true"`; B recarga → región "Sign in", `status` "Your session ended. Sign in again.", `pointsToken` null y `plot.managed.intent.v1.x==='pending'`; sin scroll horizontal; captura `test-results/issue/session-ended-360.png`. B vuelve a entrar → sin aviso. A toca otra vez → "No other devices were signed in.". Contexto nuevo sin token en `/app` → sin aviso. A toca "Log out" → "Sign in" sin aviso.
14. "an expired session returns to sign in with the notice": A entra, se envejece su fila a −721 h por la base del E2E, recarga → "Sign in" + aviso; pendiente sembrada intacta.

### 7.3 CA → test
| CA | Test | Tipo |
|---|---|---|
| CA-1 | `session-expiry.test.ts` #2 | unit (DB) |
| CA-2 | `session-expiry.test.ts` #3 | unit (DB) |
| CA-3 | `session-expiry.test.ts` #1, #4 | unit |
| CA-4 | `session-expiry.test.ts` #5; `session-query.test.ts` #9 | unit (DB) |
| CA-5 | `session-query.test.ts` #9 + los 3 tests existentes | unit (DB) |
| CA-6 | `session-expiry.test.ts` #6 | unit (DB) |
| CA-7 | `session-expiry.test.ts` #7 | unit (DB) |
| CA-8 | `session-close-others.e2e.ts` #13; `other-devices.test.ts` #12 | E2E 360/320 + unit |
| CA-9 | `session-close-others.e2e.ts` #13, #14; `session-end.test.ts` #10 | E2E + unit |
| CA-10 | `session-close-others.e2e.ts` #13; `session-end.test.ts` #10 | E2E + unit |
| CA-11 | `session-end.test.ts` #11 (llamada y best-effort); `session-close-others.e2e.ts` #13 (con proveedor deshabilitado la pantalla y las pendientes quedan) | unit + E2E |
| CA-12 | `session-expiry.test.ts` #8 | unit (DB) |
| CA-13 | `session-query.test.ts` (existentes), `managed-app.e2e.ts` "logging out…", `identity.test.ts` | unit + E2E existentes |

Límite conocido: el logout real del SDK de Crossmint no se ejerce en CI (necesita la clave staging, como `tests/managed-app.e2e.ts`); el cableado `PhoneApp → endProviderSession(managed.logout)` es un efecto de 6 líneas revisado en la PR.

### 7.4 Comandos
- `bash scripts/with-postgres.sh npm test`
- `bash scripts/with-postgres.sh npx playwright test tests/session-close-others.e2e.ts tests/managed-app.e2e.ts tests/auth.e2e.ts`
- `npm run typecheck && npm run lint`
