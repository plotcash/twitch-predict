---
task: issue-129-feed-mercados-lento
type: spec-funcional
fuentes: ticket.md, 02-research-feed-mercados.md, 03-design-discussion-feed-mercados.md (Q1 = 2 h, Q2 = sin límite)
---

# Spec funcional: el feed de mercados sin RPC ni Byte en el request

## Glosario
- **Feed**: respuesta de `GET /api/plot/v1/markets` sin parámetros. La usan la app (pestañas "Active" y "My bets") y el overlay del streamer.
- **Foto**: el último dato de red que el servidor guardó de un mercado: estado de red, pozos, fees y venue de Byte. La escribe solo un proceso de fondo, el refresher.
- **Vivo**: mercado que el lifecycle todavía no liquidó (`chain_settled_at` vacío).
- **Liquidado**: mercado que el lifecycle ya liquidó (`chain_settled_at` con valor).
- **Final**: foto con estado de red `resolved` o `canceled`, o mercado que nunca se creó en la red y ya está liquidado. Una foto final no se vuelve a leer de la red.
- **Campos de red**: `options[].stake`, `options[].optionIndex`, `chainStatus`, `streamerBps`, `treasuryBps`, `streamerFee`, `treasuryFee`, `venue` y `incentives`.

## Criterios de aceptación

### Rendimiento y red
**CA-1 · Latencia con la caché fría.**
Dado plot.cash con al menos 100 mercados en la base,
cuando se piden 20 veces `GET /api/plot/v1/markets`, con más de 1 s entre pedidos para que la caché HTTP esté fría,
entonces el p95 del TTFB es menor a 300 ms (hoy es de 1,7 a 3,1 s).
En CI se usa como sustituto el mismo pedido contra el server local, con 100 mercados sembrados: p95 < 300 ms.

**CA-2 · Ningún request de un viewer espera a la red.**
Dado cualquier pedido a `GET /markets`, con o sin `?plotBroadcaster=` o `?ids=`,
cuando el servidor arma la respuesta,
entonces no llama al RPC de Solana, a la API de Byte ni a ningún `marketView` o `marketViews` de los providers. Arma la respuesta con una sola query a la base.

**CA-3 · Lo final no se relee.**
Dado un mercado con foto final,
cuando corren los siguientes ciclos del refresher,
entonces ese mercado no se vuelve a pedir a ningún provider. Esto vale también después de reiniciar el worker o desplegar.

**CA-4 · PLOT se lee por lote.**
Dados N mercados PLOT que el refresher tiene que leer en un ciclo,
cuando el ciclo los lee,
entonces hace una sola lectura por lote de cuentas por cada 100 mercados (`getMultipleAccountsInfo`), más la verificación de config, que se reusa por 60 s. No hace una lectura por mercado.

### Qué entra en el feed
**CA-5 · Ventana del feed.**
Dado un conjunto de mercados en la base,
cuando un viewer pide el feed,
entonces la respuesta trae:
- todos los mercados vivos, cualquiera sea su antigüedad;
- los liquidados con `closesAt` dentro de las últimas 2 h.

No trae los liquidados que cerraron hace más de 2 h. El orden es el de hoy (el más nuevo primero) y el tope sigue en 100.

**CA-6 · Feed vacío.**
Dado que no hay ningún mercado vivo ni liquidado en las últimas 2 h,
cuando un viewer pide el feed,
entonces recibe `200 {"markets":[]}` y la pestaña "Active" muestra "No markets available." (igual que hoy).

**CA-7 · "My bets" muestra el resultado de mercados que no vienen en el feed.**
Dado un viewer con sesión y una posición en un mercado liquidado hace más de 2 h,
cuando abre "My bets",
entonces ve la tarjeta de resolución de ese mercado. La tarjeta muestra:
- el resultado ganador y el perdedor, separados del resultado personal;
- la apuesta, el cobro total y la ganancia o pérdida neta, con unidades.

Mientras la sesión esté abierta, la app pide ese mercado una sola vez (con `?ids=`) si el mercado ya es final. Ese mercado no aparece en "Active".

**CA-8 · Falla al pedir los mercados de "My bets".**
Dado que el pedido con `?ids=` falla (red, 4xx o 5xx),
cuando la app refresca,
entonces el feed y las demás posiciones se muestran igual, y la posición cuyo mercado no se pudo leer queda sin tarjeta, como hoy. En el próximo refresco la app lo vuelve a pedir.

### Frescura y fuentes caídas
**CA-9 · Frescura.**
Dado que el servidor conoce un mercado nuevo o un cambio de fase en la base,
cuando un viewer pide el feed,
entonces lo ve en ≤ 1 s.

Dado que la red cambia el estado o los pozos de un mercado vivo (por ejemplo, un cierre o una resolución),
cuando el refresher corre,
entonces el feed lo muestra en ≤ 3 s desde que la red responde con el cambio.

**CA-10 · Fuente caída: último dato.**
Dado un mercado vivo con foto,
cuando el RPC o Byte no responden (timeout, error de transporte, 5xx o respuesta ambigua),
entonces el feed sigue respondiendo 200 con la última foto, sin límite de antigüedad.
Además, una lectura colgada no frena los ciclos siguientes de los demás providers, y no se acumulan lecturas en paralelo del mismo provider.

**CA-11 · Dato que no valida: sin red.**
Dado un mercado cuya lectura de red respondió algo que no valida, en cualquiera de estos casos:
- config distinta;
- layout o mapeo de opciones inválido;
- mercado Byte rechazado o pausado;
- opciones de la foto que no coinciden con las de la base;

cuando un viewer pide el feed,
entonces ese mercado sale con todos los campos de red en `null` y no se puede apostar en él (igual que hoy). Nunca se muestra un estado que la red no haya dado.

**CA-12 · Mercado sin foto todavía.**
Dado un mercado recién registrado, o un despliegue antes del primer ciclo del refresher, o un provider que ya no está en el registro,
cuando un viewer pide el feed,
entonces el mercado aparece con sus datos de base y los campos de red en `null`, y no se puede apostar en él hasta que haya foto.

### Contrato y consumidores
**CA-13 · Contrato HTTP.**
- Dado `GET /markets` o `GET /markets?plotBroadcaster=<id>`, la respuesta tiene la misma forma `{markets:PlotReadMarket[]}` que hoy, y `parsePlotMarkets` la acepta sin cambios.
- Dado `GET /markets?ids=<id>,<id>` con 1 a 100 ids de la forma `broadcaster:prediction`, la respuesta trae solo esos mercados que existan, con la misma forma y sin aplicar la ventana. Los ids que no existen se omiten.
- Dado `?ids=` vacío, con más de 100 ids, con un id mal formado o combinado con `plotBroadcaster`, la respuesta es `400 {"error":"Markets unavailable"}`.
- Dado un error de base, la respuesta es `503 {"error":"Markets unavailable"}` (igual que hoy).

**CA-14 · Worker de chat sin red.**
Dado un canal con mercados,
cuando el worker de chat arma la lista de mercados abiertos para anunciar,
entonces la lee de la base con la foto, sin llamar a la red, y mantiene el criterio de hoy: estado de red `open` y `closesAt` en el futuro.

**CA-15 · El lane de Byte se lee para descubrir apuestas viejas, sin costo extra en el polling.**
Dado un viewer con sesión y apuestas en Byte,
cuando el feed no trae ningún mercado Byte,
entonces la app igual lee la cuenta de Byte en el primer refresh de esa wallet, y sus posiciones aparecen en "My bets".
En los refreshes siguientes la cuenta de Byte se vuelve a leer solo si el feed trae mercados Byte o si la última lectura tenía posiciones; sin ninguna de las dos, el polling no la pide. Al cambiar de wallet vuelve a contar como primer refresh. Si la lectura falla, se reintenta recién cuando pasaron 60 s desde el fallo, salvo que el feed traiga mercados Byte o que la última lectura buena tuviera posiciones (en esos casos se lee en el refresh siguiente).

### Migración y UI
**CA-16 · Migración compatible.**
Dada la migración nueva aplicada,
cuando corre el código anterior (rollback),
entonces el feed, el lifecycle y el worker funcionan igual que antes de la migración. La migración se puede aplicar dos veces sin error.

**CA-17 · Mobile-first sin cambios visibles.**
Dado el feed y "My bets" a 360 px y a 320 px de ancho,
cuando cargan los datos,
entonces se ven las tarjetas sin scroll horizontal, con las mismas áreas táctiles (≥ 44 px) y el mismo texto que hoy. Este issue no agrega ni cambia ningún elemento visible.

## Errores y estados
| Situación | Lo que ve el viewer |
|---|---|
| Base caída | `503`, y la app muestra su error de carga actual con "Retry" |
| RPC o Byte caídos | Feed normal con la última foto (CA-10) |
| Worker caído | Feed normal con la última foto, la base actualizada y la red congelada (Q2: sin límite) |
| Dato inválido | Mercado sin campos de red, no apostable (CA-11) |
| Sin foto | Mercado sin campos de red, no apostable (CA-12) |
| `?ids=` falla | Posición sin tarjeta y reintento en el próximo refresco (CA-8) |

## Fuera de alcance
- El ciclo de vida de los mercados: crear, bloquear, cancelar, resolver y pagar (`reconcileTwitchMarket`, `advanceTwitchMarket`, `payFinishedMarkets`), y la `Connection` compartida.
- `/account` del servidor, `account()` de los providers y el middleware de `src/cloud/app.ts`.
- Paginación, pub/sub, SSE y WebSocket. El cliente sigue haciendo polling cada 10 s.
- Mostrar la antigüedad de la foto ("actualizado hace X"), o hacer que venza (Q2).
- El pool de conexiones, índices nuevos, `marketReadHandler` (`src/cloud/plot/router.ts`) y el `marketView` individual que usa la autorización del sponsor.
- El popup de la extensión de navegador.
- Cambios de copy o de layout.
