---
task: issue-63-qr-no-activa-seguimiento
type: design-discussion
repo: ram4-dev/twitch-predict
branch: agent/issue-63-qr-no-activa-seguimiento-automatico-yu8d
sha: a8af395802176dba89cfa8d367305b5cce272c53
---

# Design discussion: QR → app → seguimiento automático

## Summary of change request

Escanear el QR del overlay (o abrir el link del streamer) tiene que llevar a la app principal, seguir automáticamente a ese streamer y mostrar sus mercados. Si el usuario ya tiene sesión, pasa directo; si no, ve el login y, al terminarlo, el seguimiento se activa solo y aterriza en los mercados del canal.

## Current State

El research muestra que la mayor parte ya existe (introducida después de crear el issue):

- El QR y el link del streamer abren `/app?channel=<login>#markets`; los alias `/s/...` y `/join/...` redirigen ahí.
- Con sesión: la app sigue al canal en segundo plano y abre los mercados con el buscador prefiltrado por ese canal. Si no hay mercados abiertos, muestra "No open markets for “x”." con "See all markets".
- Sin sesión: aparece la pantalla de login genérica ("Your account, also on stream."), sin mencionar el canal. Después de iniciar sesión con Phantom de escritorio o con Google/email (Crossmint), sigue al canal y abre los mercados filtrados. Lo mismo al volver de Twitch/Google OAuth.

Brechas reales (verificadas en código):

1. **Volver de Phantom en el celular deja al usuario en el Perfil, no en los mercados.** El retorno se fuerza a `#profile` y se borra `?channel=` de la URL. El seguimiento depende de que `sessionStorage` sobreviva, pero el `redirect_link` de Phantom abre la app en el navegador del sistema, a menudo en otra pestaña, donde `sessionStorage` está vacío: en ese caso **se pierde el canal, no hay seguimiento y no hay filtro**. Es justo el camino principal de un espectador que escanea con el celular sin wallet inyectada.
2. **El login no dice para qué canal entra el usuario.** Nada en pantalla conecta el QR que escaneó con lo que ve.
3. **"Seguir" es global y no se ve.** `POST /api/channels` agrega el canal a una lista del despliegue (`followed_channels`, sin `account_id`) que alimenta qué canales mira el sistema. No hay lista de "mis canales", ni botón, ni confirmación: lo único que ve el usuario es el filtro por canal.
4. Si la cuenta es de streamer, la pestaña de mercados muestra su propio panel de gestión e ignora el canal del QR.
5. No hay ningún E2E del seguimiento automático ni de que el canal sobreviva al login.

## Desired End State

- Desde el QR, cualquier camino de login (Phantom escritorio, Phantom móvil por deep link, Google/email, Twitch/Google OAuth) termina en la pestaña de mercados filtrada por el canal, con el seguimiento ya hecho.
- El canal sobrevive al ida y vuelta con Phantom móvil aunque vuelva en una pestaña nueva.
- (Según Q2) la pantalla de login muestra el canal al que se está entrando.
- E2E que cubren: con sesión, sin sesión → login → seguimiento y mercados, y el retorno de Phantom móvil con canal, a 360 px.

## What we're not doing

- Seguimiento por usuario, lista de "canales seguidos" o botón de seguir/dejar de seguir (salvo que Q1 lo pida).
- Cambiar qué ve una cuenta de streamer en la pestaña de mercados (brecha 4). Un streamer no puede apostar (`canBet` falso) y el ticket habla del espectador.
- Mensaje de éxito "Following @x": el filtro por canal ya comunica el resultado y un mensaje nuevo pediría un componente nuevo de aviso no-error (hoy `message` se pinta como `ErrorState`).
- Cambiar los callbacks del servidor de Twitch/Google: ya funcionan vía `sessionStorage`, porque esos redirects vuelven a la misma pestaña.
- Cambiar el QR, los alias `/s/`/`/join/` o la extensión de navegador.

## Proposed End State Architecture

```mermaid
flowchart TD
  QR[QR / link] --> A["/app?channel=x#markets"]
  A --> S{¿sesión?}
  S -- sí --> F[POST /api/channels] --> M[Mercados filtrados por x]
  S -- no --> G["AuthGate (+ 'Sign in to follow @x' según Q2)"]
  G -- Phantom escritorio / Google-email --> F
  G -- Twitch/Google OAuth --> R1["/app?twitch_ticket… (misma pestaña, sessionStorage)"] --> F
  G -- Phantom móvil --> P["phantom.com deep link<br/>redirect_link=/app?phantom_state…&channel=x"]
  P --> R2["vuelve (quizás pestaña nueva)<br/>lee ?channel=, replaceState a ?channel=x#markets, page=bets"] --> F
```

Diff propuesto (mínimo, solo cliente):

- `src/ui/lib/phantom-mobile.ts`: `startPhantomMobile` incluye el canal compartido en `redirect_link` (`&channel=x`) cuando hay uno válido. Se agrega en ambas fases (`connect` y `sign`) para que el segundo salto también lo conserve.
- `src/ui/mobile-app.tsx`: el efecto de `phantom_state`, si `initialChannel` existe, hace `replaceState` a `?channel=x#markets` y `setPage('bets')`; si no, sigue yendo a `#profile` (conectar Phantom desde el Perfil no cambia).
- `src/ui/components/auth-gate.tsx` (si Q2 = A): prop opcional `channel?: string` y una línea de contexto.
- Tests E2E nuevos en `tests/` (ver "Decisiones tomadas").

Sin migraciones ni cambios de API.

## Design Questions

### Q1 · Qué significa "seguir" al streamer

El ticket dice "para ese perfil autoseguir". Hoy seguir es un registro global del despliegue (el sistema empieza a mirar ese canal) y lo que el usuario percibe es solo el filtro por canal. No queda guardado en su cuenta.

- **A. Mantener el significado actual (global) y no agregar nada de datos.** "Seguir" = el canal queda registrado y el usuario ve sus mercados filtrados. Trade-off: cero migraciones ni UI nueva; pero en la próxima visita sin QR el usuario ve todos los mercados, sin "sus" canales.
- **B. Agregar seguimiento por cuenta.** Tabla nueva `account_followed_channels(namespace, account_id, login)` (migración aditiva, compatible con el código anterior), `POST /api/channels` también registra para la cuenta del bearer, `GET /api/account/me` devuelve `followed`, y la pestaña de mercados ofrece chips de canales seguidos. Trade-off: cumple literalmente "para ese perfil" y habilita personalizar la app; suma migración, API, UI a 360 px y tests, y casi duplica el alcance.
- **C. Igual que A, pero recordar el último canal en `localStorage`** para prefiltrar en próximas visitas. Trade-off: barato y sin backend; queda atado al dispositivo y puede confundir (filtro que el usuario no pidió).

**Recommendation: A.** Cumple el objetivo visible del ticket ("que ya le muestre todos los mercados") con la solución más chica. B se puede abrir como issue aparte si se quiere una lista de canales seguidos.

### Q2 · Mostrar el canal en la pantalla de login

Al llegar sin sesión desde el QR, el login es genérico y no menciona al streamer.

- **A. Una línea de contexto en `AuthGate` cuando hay canal:** "Sign in to follow @x and see their markets." (texto secundario `#b6b1ad`, encima de los botones; el título y los botones no cambian). Trade-off: deja claro el vínculo QR → login con un cambio mínimo; agrega una variante de copy a validar a 360/320 px.
- **B. No cambiar el login.** Trade-off: cero UI; el espectador que escanea no sabe por qué le piden cuenta ni que va a seguir al canal.

**Recommendation: A.**

## Resolved Design Questions

- **Q1 · Qué significa "seguir"** - Mantener global (opción A, recomendada). Sin cambios de datos.
- **Q2 · Canal en el login** - Respuesta del dueño (texto libre, respondida en el thread): no se avanza. El QR no se va a poner/ampliar porque para el streamer sería ilegal por publicidad de apuestas; se responde eso en el issue. Decisión: no se implementa nada; no se tocó código.

## Decisiones tomadas

- **Canal en el `redirect_link` de Phantom móvil, no solo en `sessionStorage`.** Motivo: el retorno puede abrir otra pestaña y `sessionStorage` es por pestaña; el `Pending` de Phantom ya usa `localStorage` por la misma razón. Ponerlo en la URL reutiliza la lectura existente de `?channel=` (validada con `/^[a-z0-9_]{1,40}$/`), así que no hace falta otro almacenamiento.
- **El retorno de Phantom con canal va a mercados; sin canal sigue yendo a Perfil.** Motivo: el ticket pide terminar en los mercados del streamer. Conectar Phantom desde el Perfil no tiene que cambiar.
- **Sin mensaje de éxito; el error de seguimiento sigue como está** (`Could not follow @x: …`, no bloquea ver mercados). Motivo: patrón existente, y el filtro ya muestra el resultado.
- **No borrar `plotSharedChannel` si el seguimiento falla o el usuario abandona.** Motivo: comportamiento actual, limitado a la pestaña; permite reintentar al recargar.
- **Seguridad:** sin cambios. El canal ya se valida en cliente y servidor, y `POST /api/channels` exige bearer. Agregar `channel` al `redirect_link` no expone nada sensible (ya está en la URL del QR).
- **Tests:** E2E con Playwright a 360 px. (a) Con sesión simulada (`pointsToken` + mocks, patrón de `tests/managed-app.e2e.ts`): `/app?channel=x#markets` → se llama `POST /api/channels {channel:'x'}`, el buscador muestra `x`. (b) Sin sesión con el Phantom falso (`tests/fixtures/phantom.ts`): login → seguimiento → pestaña de mercados con `?channel=x#markets`. (c) Retorno de Phantom móvil: abrir `/app?phantom_state=…&channel=x` en un contexto nuevo (sin `sessionStorage`), con `finishPhantomMobile` resuelto por mocks de API, → página de mercados y follow de `x`. Más un unitario de la construcción del `redirect_link` con y sin canal.

## Patterns to follow

Lectura del canal compartido (actual, se reutiliza tal cual):

```tsx
const requestedChannel=normalize(new URLSearchParams(location.search).get('channel')??'');
const sharedChannel=validChannel(requestedChannel)?requestedChannel:sessionStorage.getItem('plotSharedChannel')??'';
```

Retorno de Twitch/Google, que ya conserva el canal (patrón a copiar en el retorno de Phantom):

```tsx
history.replaceState(null,'',`${location.pathname}${initialChannel?`?channel=${encodeURIComponent(initialChannel)}`:…}${initialChannel?'#markets':'#profile'}`);
setPage(initialChannel?'bets':'profile');
```

Retorno de Phantom, actual → propuesto:

```tsx
// actual
history.replaceState(null,'',`${location.pathname}#profile`);setPage('profile');
// propuesto
history.replaceState(null,'',`${location.pathname}${initialChannel?`?channel=${encodeURIComponent(initialChannel)}#markets`:'#profile'}`);
setPage(initialChannel?'bets':'profile');
```

Callback de Phantom, actual → propuesto:

```ts
// actual
const callback=(state,phase)=>`${location.origin}/app?phantom_state=${state}&phantom_phase=${phase}#profile`;
// propuesto: agrega &channel=<x> si hay canal compartido válido
```
