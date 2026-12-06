---
task: issue-130-costo-fijo-request
type: spec-funcional
fuente: ticket.md, 02-research-costo-fijo-request.md, 03-design-discussion-costo-fijo-request.md (precedencia: 03 > 02 > ticket)
---

# Spec funcional: bajar el costo fijo de cada request de API (issue #130)

Cambio de backend, sin UI. No hay pantallas nuevas ni textos visibles nuevos, así que no aplican los anchos de 360/320 px. Los mensajes de error de la API conservan el texto de hoy.

## Comportamiento observable

- Un request a la API ya no espera a que la base anote el request en un contador compartido. El límite se cuenta en memoria del proceso de la API, con los mismos nombres y topes: `public` 1200/min, `auth` 120/min, `events` 1200/min, `waitlist` 120/min, `bot-auth` 60/min. La ventana es el minuto calendario.
- `lol-operator-password` (10/min) sigue contándose en la base, sin cambios.
- Todas las respuestas 429 dicen cuándo reintentar (`Retry-After`).
- Saber quién hizo el request cuesta una sola lectura de la base (sesión y perfil juntos). No hay caché de sesión.
- Seis endpoints de config se pueden reutilizar durante 5 minutos. El resto de la API sigue con `no-store`.
- Si la base no responde, los endpoints que no la usan siguen funcionando. Los que la usan devuelven 503, como hoy.

## Criterios de aceptación

### Límite de requests

**CA-1 · El límite no escribe en la base.**
Dado un namespace sin filas en `plot_private.request_limits`,
cuando llegan requests que pasan por los límites `public`, `auth`, `waitlist`, `events` y `bot-auth`,
entonces `request_limits` sigue sin filas para ese namespace, y el paso por el límite no hace ninguna query (ver CA-7).

**CA-2 · Mismos topes por nombre.**
Dado un minuto calendario sin requests,
cuando un nombre recibe exactamente su tope (`public` 1200, `auth` 120, `events` 1200, `waitlist` 120, `bot-auth` 60),
entonces todos pasan, y el siguiente request de ese nombre en el mismo minuto se rechaza.

**CA-3 · Ventana nueva.**
Dado un nombre que llegó a su tope en el minuto M,
cuando llega un request en el minuto M+1,
entonces pasa, y el conteo de M+1 empieza de cero.

**CA-4 · Todos los 429 llevan `Retry-After`.**
Dado un nombre lleno,
cuando llega otro request:
- `public` (cualquier `/api/*` limitado) o `auth` (`/api/auth/*`, `/auth/*`): 429, `{"error":"Too many requests. Try again in a minute."}`.
- `waitlist` (`POST /api/waitlist`, en JSON y en form nativo): 429, `{"error":"Too many sign-ups. Try again in a minute."}`. El form nativo sigue recibiendo JSON, no redirección (como hoy).
- `bot-auth` (`POST /api/twitch/bot/start` y `POST /api/twitch/bot/account/start`, con Origin permitido): 429, `{"error":"Too many pending connections"}`.

entonces la respuesta trae `Retry-After` igual a los segundos enteros que faltan para el próximo minuto (entre 1 y 60, redondeado hacia arriba). `lol-operator-password` sigue respondiendo `Retry-After: 60`. `events` nunca responde 429: descarta el evento y responde 204.

**CA-5 · Los nombres no se consumen entre sí.**
Dado `events` lleno,
cuando llega `POST /api/events` con analytics habilitado,
entonces responde 204, no envía el evento y no consume `public`.
Y dado `public` lleno, un request a `/api/auth/*` sigue pasando mientras `auth` tenga lugar.

**CA-6 · El error por instancia está acotado y documentado.**
Dado que el contador vive en memoria de cada proceso,
cuando se revisa el comentario del módulo `src/cloud/request-limits.ts` y `docs/deployment/plot-cash-20261129.md`,
entonces ambos dicen que hoy corre 1 instancia de `plot-api`, que con N réplicas el tope efectivo es como mucho N × tope, y que un reinicio abre una ventana nueva (como mucho un tope extra por reinicio).

### Sesión

**CA-7 · Presupuesto de queries.**
Dada una cuenta con wallet y sesión válida,
cuando se pide `GET /api/account/me` con su token,
entonces la API hace como mucho 1 query (contando `pool.query` y `pool.connect`) y responde 200 con el mismo perfil que hoy.
Y cuando se pide `GET /api/plot/v1/account`, hace como mucho 2 queries y responde 200.

**CA-8 · Revocaciones inmediatas.**
Dada una sesión válida,
cuando se cierra la sesión (`POST /api/account/logout`), se desvincula Twitch (`POST /api/twitch/disconnect`) o se le quita el rol de streamer por SQL (`identity_roles.is_streamer=false`),
entonces el request siguiente lo refleja: 401 tras el logout (las otras sesiones de la cuenta siguen en 200), `twitch: null` tras desvincular e `isStreamer: false` con `streamerChannels: []` tras perder el rol.

**CA-9 · Errores de sesión iguales a hoy.**
Cuando se pide `GET /api/account/me` sin token, responde 401 `{"error":"Sign in to continue."}`. Con un token que no existe, responde 401 `{"error":"Invalid session. Sign in again."}`.
Y `Accounts.profile(id)` (lo usa el worker) devuelve el mismo `AccountProfile` que `Accounts.me(token)` para esa cuenta.

### Caché de config

**CA-10 · Config pública reutilizable.**
Cuando `GET /api/plot/v1/config`, `GET /api/plot/v1/packages`, `GET /api/managed-wallet/config` o `GET /api/google/config` responden 200,
entonces traen `Cache-Control: public, max-age=300` y `Vary` incluye `Origin`, venga o no el header `Origin`.

**CA-11 · Config que depende del Origin o del Host, solo en el navegador.**
Cuando `GET /api/auth/config` o `GET /api/twitch/config` responden 200,
entonces traen `Cache-Control: private, max-age=300` y `Vary` incluye `Origin`.

**CA-12 · Los errores de config no se cachean.**
Dada una API sin provider de billetera (o con un provider cuyo `managedWalletConfig()` falla),
cuando se pide `GET /api/managed-wallet/config`,
entonces responde el error de hoy (503 `{"error":"Provider unavailable"}` sin provider) con `Cache-Control: no-store`.

**CA-13 · Todo lo demás conserva `no-store`.**
Cuando se pide `GET /api/account/me` (200 con sesión y 401 sin ella), `GET /api/health`, `GET /api/plot/v1/account` o `GET /api/plot/v1/markets`,
entonces la respuesta trae `Cache-Control: no-store`.

**CA-14 · La config no depende del usuario.**
Cuando se piden los seis endpoints de CA-10 y CA-11 con y sin `Authorization: Bearer <token válido>`,
entonces los cuerpos son idénticos y ninguna respuesta trae `Set-Cookie`.

### Salud y base caída

**CA-15 · `/api/health` mide lo mismo.**
Dado `public` lleno,
cuando se pide `GET /api/health`,
entonces responde 200 con los mismos campos que hoy (`ok`, `service`, `marketMode`, `network`, `protocol`, `worker`, `sourceError`, `sourceCheckedAt`), sin `Retry-After`, con `Cache-Control: no-store`, y sigue consultando el heartbeat del worker y `worker_status`.

**CA-16 · La base caída no corta el paso por el límite.**
Dada una base inalcanzable,
cuando se pide `GET /api/managed-wallet/blockhash` (no usa la base),
entonces responde 200 (hoy responde 503 `Database unavailable`).
Y cuando se pide `GET /api/account/me` con un token, responde 503 `{"error":"Could not complete the operation"}` desde su handler, no `Database unavailable` desde el middleware.

### Medición

**CA-17 · Latencia en producción (verificación post-merge, no es un test).**
Dado el deploy automático en plot.cash,
cuando se corre `measure.sh 20` desde ovh-agents,
entonces el exceso de la mediana de `/api/account/me` con token inválido sobre `/live` baja al menos a la mitad del exceso estimado de una sesión válida antes del cambio (≈ 150 ms → ≤ 75 ms), y la tabla antes/después queda como comentario en la PR. "Antes" está en `02-research-costo-fijo-request.md`.

## Qué queda afuera

- Borrar o migrar `plot_private.request_limits`: la usan `lol-operator-password` y el código anterior (rollback). Sin migraciones.
- Límite por IP o por usuario; `trust proxy` sigue en `false`.
- Caché de sesiones o perfiles, y vencimiento de sesiones (otro issue).
- Índices nuevos.
- Crear la Cache Rule de Cloudflare: queda documentada como paso opcional del dueño de la zona (03, Q1 → A). La parte "Cloudflare" del criterio se verifica cuando se aplique (`cf-cache-status: HIT`).
- Cambios en el front, en `express.static` y en `.github/workflows/`.
- Lectura de mercados y de cuenta on-chain.
