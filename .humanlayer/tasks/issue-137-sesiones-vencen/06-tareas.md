---
task: issue-137-sesiones-vencen
type: tareas
issue: 137
functional: 04-spec-funcional.md
technical: 05-spec-tecnica.md
---
# Tareas: sesiones que vencen y se cierran desde otro dispositivo

Orden de ejecución: T-1 → T-2 → T-3 → T-4 → T-5 → T-8 → T-9, con T-6 → T-7 en paralelo (T-9 espera a T-7).
Antes de cada commit: `npm run typecheck && npm run lint`. Todas las referencias "§" son a `05-spec-tecnica.md`; los CA, a `04-spec-funcional.md`.

## Agrupación por implementador
| Grupo | Tareas | Por qué van juntas |
|---|---|---|
| **A · ciclo de vida de la sesión** | T-1, T-2, T-3, T-4, T-5, T-8, T-9 | T-1..T-5 escriben el mismo estado (`plot_private.account_sessions`) y la misma interfaz (`Accounts`, `SessionPolicy`). T-8 usa el endpoint `close-others` que crea T-5. T-9 verifica ese flujo de punta a punta. |
| **B · reacción de la web a la sesión terminada** | T-6, T-7 | T-7 usa `sessionEnded`/`endProviderSession`/`SESSION_ENDED_NOTICE` que crea T-6 y escribe el estado `ended` de `useSnapshot`. No usa interfaces nuevas del grupo A (reacciona al 401 que ya existe). |

A y B tocan `src/ui/mobile-app.tsx` y `public/mobile-app.css` en regiones distintas (B: `useSnapshot`, `PhoneApp`, `.auth-notice`; A: `Profile`, `.phone-sessions*`). Si corren en el mismo branch, B termina T-7 antes de que A empiece T-8; si corren en paralelo, A rebasea sobre B antes de T-8.

---

## T-1 · Migración aditiva de `account_sessions` (grupo A)
- **Archivos:** `migrations/024-account-session-expiry.sql` (nuevo); `tests/session-expiry.test.ts` (nuevo, caso migración).
- **Estado que escribe:** esquema de `plot_private.account_sessions` (columnas `last_used_at`, `counted_from`).
- **Qué hacer:** el SQL exacto de §2. Test #8 de §7.2 (tabla temporal + forma del código anterior en la tabla real; en este punto `me()` todavía no filtra, así que la parte "sirve con `me()`" ya pasa).
- **CA:** CA-12.
- **Verificación:** `bash scripts/with-postgres.sh npx tsx --test tests/session-expiry.test.ts tests/identity.test.ts tests/session-query.test.ts`
- **Depende de:** nada.

## T-2 · Política de sesión y documentación (grupo A)
- **Archivos:** `src/cloud/session-policy.ts` (nuevo); `.env.example`; `docs/account-sessions.md` (nuevo); `tests/session-expiry.test.ts` (caso política).
- **Estado que escribe:** ninguno persistido; crea la interfaz `SessionPolicy`/`sessionPolicy()` (§1.3).
- **Qué hacer:** §1.3 y §3.3 (`.env.example` y `docs/account-sessions.md`; la línea de `docs/crossmint-integration.md` es de T-7). Test #1 de §7.2.
- **CA:** CA-3 (validación, defaults, documentación).
- **Verificación:** `npx tsx --test tests/session-expiry.test.ts` (el caso #1 no necesita base) y `npm run typecheck`.
- **Depende de:** nada. **Acoplada con** T-3 (T-3 consume la interfaz).

## T-3 · `me()` valida vencimiento y renueva en una sentencia (grupo A)
- **Archivos:** `src/cloud/accounts.ts` (constructor con `policy`, `read(…, prefix)`, `me()`); `tests/session-expiry.test.ts` (casos #2–#5); `tests/session-query.test.ts` (caso #9).
- **Estado que escribe:** `account_sessions.last_used_at` (solo si pasó el intervalo de renovación).
- **Qué hacer:** §3.1 "constructor", "`read()`" y "`me(token)`". No cambiar ninguno de los `new Accounts(database)` ni los llamadores de `me()`. Mantener mensajes y tipos de error.
- **CA:** CA-1, CA-2, CA-3 (aplica a sesiones existentes), CA-4, CA-5, CA-13 (presupuesto y revocación existentes siguen verdes).
- **Verificación:** `bash scripts/with-postgres.sh npx tsx --test tests/session-expiry.test.ts tests/session-query.test.ts tests/identity.test.ts tests/cloud.test.ts`
- **Depende de:** T-1, T-2. **Acoplada con** T-4 y T-5 (mismo archivo, misma fila).

## T-4 · Barrido oportunista en el login (grupo A)
- **Archivos:** `src/cloud/accounts.ts` (`sweep()`, llamada después de la transacción de `login()`); `tests/session-expiry.test.ts` (caso #6).
- **Estado que escribe:** borra filas vencidas de `account_sessions` del namespace.
- **Qué hacer:** §3.1 "`login()`". El barrido nunca hace fallar el login (`.catch(()=>{})`).
- **CA:** CA-6.
- **Verificación:** `bash scripts/with-postgres.sh npx tsx --test tests/session-expiry.test.ts tests/identity.test.ts tests/auth-crossmint.test.ts tests/google-auth.test.ts`
- **Depende de:** T-3.

## T-5 · Cerrar las demás sesiones: `Accounts.logoutOthers` + endpoint (grupo A)
- **Archivos:** `src/cloud/accounts.ts` (`logoutOthers`); `src/cloud/app.ts` (ruta); `tests/session-expiry.test.ts` (caso #7).
- **Estado que escribe:** borra las otras filas de `account_sessions` de la cuenta.
- **Interfaz que crea:** `POST /api/account/sessions/close-others` → 200 `{closed:number}` / 401 `{error}` (§3.2).
- **Qué hacer:** §3.1 "`logoutOthers`" y §3.2.
- **CA:** CA-7.
- **Verificación:** `bash scripts/with-postgres.sh npx tsx --test tests/session-expiry.test.ts tests/session-query.test.ts`
- **Depende de:** T-3. **Acoplada con** T-8 (T-8 consume el endpoint).

## T-6 · Lógica "sesión terminada" sin React (grupo B)
- **Archivos:** `src/ui/lib/session-end.ts` (nuevo); `tests/session-end.test.ts` (nuevo).
- **Estado que escribe:** ninguno; crea `SESSION_ENDED_NOTICE`, `sessionEnded`, `endProviderSession` (§4.1).
- **Qué hacer:** §4.1. Tests #10 y #11 de §7.2.
- **CA:** CA-9, CA-10, CA-11 (lógica).
- **Verificación:** `npx tsx --test tests/session-end.test.ts` y `npm run typecheck`.
- **Depende de:** nada. **Acoplada con** T-7.

## T-7 · La web muestra el aviso y cierra Crossmint al recibir el 401 (grupo B)
- **Archivos:** `src/ui/mobile-app.tsx` (`useSnapshot` → `ended`; efecto en `PhoneApp`; `notice` a `AuthGate`); `src/ui/components/auth-gate.tsx` (prop `notice`); `public/mobile-app.css` (`.auth-notice`); `docs/crossmint-integration.md` (una línea, §3.3).
- **Estado que escribe:** `ended` de `useSnapshot` (memoria). No escribe `localStorage` (el borrado de `pointsToken` ya lo hace `client.me()`).
- **Qué hacer:** §4.3 (`useSnapshot` y `PhoneApp`), §4.4, §4.5 (solo `.auth-notice`). `endProviderSession(managed.logout)` una sola vez por sesión terminada y solo con `managed.status!=='loading'`.
- **CA:** CA-9, CA-10, CA-11.
- **Verificación:** `npm run typecheck && npm run lint && npm run build`; `bash scripts/with-postgres.sh npx playwright test tests/managed-app.e2e.ts tests/auth.e2e.ts tests/mobile-responsive.e2e.ts` (regresión). El E2E propio llega en T-9.
- **Depende de:** T-6.

## T-8 · Fila "Sign out other devices" en el perfil (grupo A)
- **Archivos:** `src/ui/lib/other-devices.ts` (nuevo, `closedMessage`); `src/ui/mobile-app.tsx` (`Profile`); `public/mobile-app.css` (`.phone-sessions*`); `tests/other-devices.test.ts` (nuevo).
- **Estado que escribe:** estado local de `Profile` (`closing`, `closedText`; error en `disconnectError`).
- **Qué hacer:** §4.2, §4.3 "`Profile`", §4.5 (`.phone-sessions*`). En 401 llama `onRefresh()` (eso dispara el aviso de T-7). Test #12.
- **CA:** CA-8.
- **Verificación:** `npx tsx --test tests/other-devices.test.ts`; `npm run typecheck && npm run lint && npm run build`.
- **Depende de:** T-5 (endpoint); T-7 mergeado en el branch (mismo archivo).

## T-9 · E2E a 360 px: cerrar otro dispositivo y sesión vencida (grupo A)
- **Archivos:** `tests/session-close-others.e2e.ts` (nuevo).
- **Estado que escribe:** ninguno de producción (envejece una fila en el namespace del E2E en el caso #14).
- **Qué hacer:** casos #13 y #14 de §7.2 con los patrones de §7.1.
- **CA:** CA-8, CA-9, CA-10, CA-11 (pantalla y pendientes con proveedor deshabilitado).
- **Verificación:** `bash scripts/with-postgres.sh npx playwright test tests/session-close-others.e2e.ts tests/managed-app.e2e.ts tests/auth.e2e.ts`; al final `bash scripts/with-postgres.sh npm test`.
- **Depende de:** T-5, T-7, T-8.

## Cobertura
| CA | Tareas |
|---|---|
| CA-1, CA-2, CA-4, CA-5 | T-3 |
| CA-3 | T-2, T-3 |
| CA-6 | T-4 |
| CA-7 | T-5 |
| CA-8 | T-8, T-9 |
| CA-9, CA-10, CA-11 | T-6, T-7, T-9 |
| CA-12 | T-1 |
| CA-13 | T-3 (regresión unit), T-7 (regresión E2E) |

Despliegue: sin pasos manuales (defaults en código, migración aditiva). La PR se encola con `gh pr merge <PR> --merge --auto`.
