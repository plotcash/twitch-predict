---
task: issue-137-sesiones-vencen
type: spec-funcional
issue: 137
design: 03-design-discussion-sesiones-vencen.md
---
# Spec funcional: las sesiones vencen y se pueden cerrar desde otro dispositivo

## Objetivo
Una sesión de Plot deja de servir después de un tiempo sin uso y de una vida máxima. Usar la app la renueva sin escribir en la base en cada request. Las vencidas se borran solas. Desde el perfil se cierran las demás sesiones de la cuenta. El dispositivo cerrado o vencido vuelve al login con un aviso claro, cierra también la sesión de Crossmint del navegador y conserva las operaciones pendientes guardadas por wallet. Al desplegar, nadie pierde la sesión.

## Glosario
- **Sesión**: una fila de `plot_private.account_sessions`; el dispositivo guarda su token en `localStorage.pointsToken`.
- **Inactividad (idle)**: tiempo máximo sin uso. Default 720 h (30 días), variable `PLOT_SESSION_IDLE_HOURS`.
- **Vida máxima (max)**: tiempo máximo desde que la sesión empezó a contar, aunque se use. Default 2160 h (90 días), variable `PLOT_SESSION_MAX_HOURS`.
- **Intervalo de renovación (touch)**: `min(1 h, idle/2)`. Fijo.
- **Request autenticada**: cualquier request que manda `Authorization: Bearer <token>` y el servidor valida (`/api/account/me`, `/api/plot/v1/*`, `/api/events` con token, etc.).
- **Operaciones pendientes por wallet**: claves `plot.*.v1.<scope>`, `plot.usdc.topup.v1.*`, `market.purchase.v1.*` de `localStorage`.

## Criterios de aceptación

### Vencimiento
**CA-1 · Vence por inactividad.**
Dado una sesión cuyo último uso registrado fue hace más de `PLOT_SESSION_IDLE_HOURS`,
cuando el dispositivo hace una request autenticada,
entonces el servidor responde 401 con `{"error":"Invalid session. Sign in again."}` (el mismo cuerpo que un token desconocido) y no devuelve datos de la cuenta.

**CA-2 · Vence por vida máxima aunque se use.**
Dado una sesión que empezó a contar hace más de `PLOT_SESSION_MAX_HOURS` y se usó hace un minuto,
cuando el dispositivo hace una request autenticada,
entonces el servidor responde 401 `{"error":"Invalid session. Sign in again."}`.

**CA-3 · Límites configurables y documentados.**
Dado que `PLOT_SESSION_IDLE_HOURS` y `PLOT_SESSION_MAX_HOURS` no están definidas,
cuando arranca el API o el worker,
entonces usan 720 h y 2160 h.
Dado que valen enteros positivos con max ≥ idle,
entonces esos valores se aplican a todas las sesiones, incluidas las creadas antes del cambio.
Dado que alguna vale algo que no es un entero positivo, o max < idle,
entonces el arranque falla con `Invalid PLOT_SESSION_IDLE_HOURS` o `Invalid PLOT_SESSION_MAX_HOURS`.
Las dos variables, sus defaults y su efecto están en `.env.example` y en `docs/account-sessions.md`.

### Renovación
**CA-4 · Usar la app renueva la inactividad.**
Dado una sesión válida cuyo último uso registrado fue hace más que el intervalo de renovación,
cuando el dispositivo hace una request autenticada,
entonces la request responde normalmente y el último uso registrado pasa a ser ahora, de modo que la sesión sigue sirviendo hasta `idle` después de este uso.

**CA-5 · La renovación no escribe en cada request.**
Dado una sesión válida usada hace menos que el intervalo de renovación,
cuando el dispositivo hace varias requests autenticadas seguidas,
entonces ninguna escribe la fila de la sesión.
Y en todos los casos (con o sin renovación) `/api/account/me` hace como máximo 1 query y `/api/plot/v1/account` como máximo 2.

### Limpieza
**CA-6 · Las sesiones vencidas se borran solas.**
Dado sesiones vencidas (por inactividad o por vida máxima) de cualquier cuenta del namespace,
cuando alguien inicia sesión (wallet, Crossmint, Twitch o Google),
entonces esas filas desaparecen de la tabla y las sesiones vigentes siguen ahí.
Si el borrado falla, el inicio de sesión igual funciona.

### Cerrar las demás sesiones
**CA-7 · API para cerrar las demás.**
Dado una cuenta con la sesión actual y otras N sesiones, y otra cuenta con sus propias sesiones,
cuando el dispositivo actual llama `POST /api/account/sessions/close-others`,
entonces responde 200 `{"closed":N}`, las N sesiones de esa cuenta dejan de servir en su próxima request, la sesión actual sigue sirviendo y las sesiones de la otra cuenta no cambian.
Dado que no hay token, o la sesión está vencida o cerrada,
entonces responde 401 con el mensaje de sesión de siempre y no borra nada.

**CA-8 · Botón en el perfil (360 px, también 320 px).**
Dado un usuario con sesión en "My profile", a 360 px y a 320 px de ancho,
entonces ve un botón "Sign out other devices" arriba de "Log out", de al menos 44 px de alto, que no provoca scroll horizontal.
Cuando lo toca,
entonces el botón muestra "Signing out…" y queda deshabilitado hasta la respuesta, sin confirmación previa;
y al terminar aparece un texto con `role="status"`: "Signed out 1 other device.", "Signed out N other devices." o "No other devices were signed in.".
Dado que la request falla (red o servidor),
entonces aparece el error en texto (`ErrorState`) y el botón vuelve a estar disponible.
Dado que la respuesta es 401 (esta sesión ya no sirve),
entonces se comporta como CA-9.

**CA-9 · El dispositivo cerrado o vencido vuelve al login con un aviso.**
Dado un dispositivo con sesión que fue cerrada desde otro dispositivo o que venció, y que tiene operaciones pendientes guardadas por wallet,
cuando abre o recarga la app, o el refresco periódico de la pantalla visible consulta la cuenta,
entonces ve la pantalla "Sign in" con el texto "Your session ended. Sign in again." (`role="status"`, texto visible, no solo color) arriba de los botones de inicio de sesión;
y `pointsToken` ya no está en `localStorage`, pero las claves de operaciones pendientes por wallet siguen intactas.
Cuando vuelve a iniciar sesión,
entonces el aviso desaparece.

**CA-10 · Sin aviso cuando no había sesión.**
Dado un dispositivo sin `pointsToken` (primera visita) o que acaba de tocar "Log out",
cuando ve la pantalla "Sign in",
entonces no aparece "Your session ended. Sign in again.".

**CA-11 · También se cierra la sesión de Crossmint del navegador (Q2).**
Dado un dispositivo cuya sesión de Plot terminó (CA-9),
cuando la web detecta el 401,
entonces llama una sola vez a `managed.logout()` del proveedor gestionado (Crossmint), después de que el SDK terminó de cargar, para que volver a entrar con "Continue with Google or email" pida el OTP;
y si esa llamada falla o el proveedor está deshabilitado, la pantalla "Sign in" con el aviso se muestra igual y las operaciones pendientes siguen intactas.

### Migración
**CA-12 · Las sesiones existentes siguen sirviendo y cuentan desde el despliegue.**
Dado sesiones creadas antes del despliegue, incluso con `created_at` de hace más de 90 días,
cuando se aplica la migración,
entonces siguen sirviendo, su inactividad y su vida máxima cuentan desde el instante de la migración, y `created_at` no cambia.
Y el código anterior, corriendo contra el esquema nuevo durante el despliegue o tras un rollback de imagen, puede crear sesiones (INSERT de `namespace, token_hash, account_id`), leerlas y borrarlas sin errores.

### Regresión
**CA-13 · Lo que ya existía sigue igual.**
"Log out" cierra solo la sesión de ese dispositivo, conserva las operaciones pendientes y llama a `managed.logout()`; desvincular Twitch o perder el rol de streamer se aplica en la próxima request; sin token, `/api/account/me` responde 401 `{"error":"Sign in to continue."}`.

## Estados y anchos
| Estado | Dónde | Texto |
|---|---|---|
| Inicial | Perfil | botón "Sign out other devices" |
| Cargando | Perfil | "Signing out…" (deshabilitado) |
| Éxito con N≥2 / N=1 / N=0 | Perfil, `role="status"` | "Signed out N other devices." / "Signed out 1 other device." / "No other devices were signed in." |
| Error | Perfil, `ErrorState` | mensaje del servidor o "Could not sign out other devices." |
| Sesión terminada | Sign in, `role="status"` | "Your session ended. Sign in again." |

Anchos: validar primero 360 px y 320 px (móvil, zona inferior: la fila queda junto a "Log out" al final del perfil), después tablet y desktop sin cambios de layout. Áreas táctiles ≥ 44 × 44 px. Sin hover ni animaciones para comunicar estado.

## Fuera de alcance
- Lista de dispositivos con nombre, user-agent o IP, o elegir cuál cerrar.
- Rotar el token al renovar; pasar el token a cookie.
- Cerrar sesiones al desvincular una identidad o al perder el rol de streamer.
- Cambiar los 401 de `/api/plot/v1/*` o agregar códigos de error tipados; distinguir en el servidor "vencida", "cerrada" y "desconocida".
- Que los paneles que leen `pointsToken` directo reaccionen al 401 (el refresco de 10 s del perfil ya lo detecta).
- Un loop nuevo del worker para barrer sesiones.
- La sesión del operador LoL.
- Revocar desde el servidor la sesión de Crossmint (no hay API conocida); cerrarla en un dispositivo que no vuelve a abrir la app.
- Las sesiones de Twitch y Google OAuth y la conexión de Phantom: son del proveedor o de la wallet; cerrar Plot no las cierra.
- La extensión de navegador (en retiro).
