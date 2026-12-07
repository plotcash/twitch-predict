# Sesiones de cuenta

Una sesión de Plot es una fila de `plot_private.account_sessions`. Se crea en cada inicio de sesión (wallet, Crossmint, Twitch o Google) y el dispositivo guarda su token en `localStorage.pointsToken`. La base guarda solo el sha256 del token. `Accounts` (`src/cloud/accounts.ts`) es el único que crea, valida, renueva y borra sesiones.

## Cuánto dura

| Variable | Default | Efecto |
|---|---|---|
| `PLOT_SESSION_IDLE_HOURS` | 720 (30 días) | La sesión vence si pasa este tiempo sin usarse (`last_used_at`). |
| `PLOT_SESSION_MAX_HOURS` | 2160 (90 días) | La sesión vence a este tiempo de empezar a contar (`counted_from`), aunque se use. |

- Vacía o ausente: vale el default. Si no, tiene que ser un entero de 1 a 999999. Si `PLOT_SESSION_MAX_HOURS` es menor que `PLOT_SESSION_IDLE_HOURS`, o alguna tiene otro valor, el API y el worker no arrancan (`Invalid PLOT_SESSION_IDLE_HOURS` o `Invalid PLOT_SESSION_MAX_HOURS`).
- La base guarda instantes, no vencimientos: cambiar las variables aplica a todas las sesiones, incluidas las creadas antes.
- Una sesión vencida, cerrada o desconocida responde lo mismo: 401 `{"error":"Invalid session. Sign in again."}`.
- La migración `024-account-session-expiry.sql` es aditiva. Las sesiones que ya existían empiezan a contar desde el despliegue; `created_at` no cambia.

## Renovación

Cada request autenticada valida la sesión y, si el último uso registrado tiene más de `min(1 h, idle/2)`, lo pasa a ahora en la misma sentencia. Así, como mucho hay una escritura por hora y sesión, y `/api/account/me` sigue haciendo una sola query. La vida máxima no se renueva nunca.

## Limpieza

Cada inicio de sesión borra, después de crear la sesión nueva, las sesiones vencidas del namespace. Si ese borrado falla, el inicio de sesión igual funciona. No hay un loop del worker para esto.

## Cerrar las demás sesiones

"Sign out other devices", en "My profile", llama `POST /api/account/sessions/close-others`. Borra todas las demás sesiones de la cuenta y responde `{"closed":N}`, donde N cuenta solo las que seguían vigentes. La sesión actual sigue. Sin sesión válida responde 401 y no borra nada.

## Qué ve el dispositivo cerrado o vencido

En su próxima lectura de la cuenta recibe el 401: la web borra `pointsToken`, muestra "Sign in" con el aviso "Your session ended. Sign in again." y conserva las operaciones pendientes guardadas por wallet (`plot.*.v1.<scope>`, `plot.usdc.topup.v1.*`, `market.purchase.v1.*`). Después de que el SDK de Crossmint cargó, la web llama una vez a `managed.logout()` para cerrar también la sesión de Crossmint del navegador. Es del lado cliente y best-effort: si falla, el aviso se muestra igual. Sin `pointsToken` previo, o después de "Log out", no hay aviso.

## Cómo se entera el cliente

La web pide `GET /api/account/me` al cargar, cada 60 s con la app visible, al volver a la pestaña si la lectura de los 60 s tocaba mientras estaba oculta (`poll`, `src/ui/lib/poll.ts`), y apenas cualquier request autenticado a `/api/plot/v1/**` responde 401 (`plotTransport` avisa por `src/plot/unauthorized.ts`). Varios 401 seguidos se juntan en una sola relectura extra.

- Cota: una sesión vencida o cerrada en otro dispositivo, o un cambio de rol (pasar a streamer), se ve en 60 s o menos con la app visible, o en la próxima acción si esa acción recibe 401.
- Es una cota de UX, no de seguridad: el servidor valida el token en cada request (`src/cloud/provider-router.ts`), así que una sesión cerrada no puede hacer nada mientras la web todavía no lo muestra.

## Fuera de alcance

- Cerrar la sesión de Crossmint desde el servidor (no hay API conocida) o en un navegador que no vuelve a abrir la app: conserva su sesión de Crossmint, pero sin token de Plot.
- Las sesiones de Twitch y Google OAuth y la conexión de Phantom: son del proveedor o de la wallet; cerrar Plot no las cierra.
- La sesión del operador LoL.
