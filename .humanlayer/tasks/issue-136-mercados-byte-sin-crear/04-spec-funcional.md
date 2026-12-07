---
task: issue-136-mercados-byte-sin-crear
type: spec-funcional
fuente: ticket.md, 03-design-discussion-mercados-sin-crear.md (D1-D11)
---
# Spec funcional: mercados que nunca se crearon en su provider

## Glosario
- **Mercado sin vínculo**: fila de `plot_twitch_markets` sin datos guardados de su provider, es decir, sin `plot_market_views.view` no nula. En Byte es el caso sin `provider_market_id`: creación pendiente, `ambiguous:`, `rejected:` o falla repetida.
- **Vencido sin crear**: mercado sin vínculo cuyo `closesAt` + 60 s ya pasó.
- **Terminal "nunca creado"**: `phase='canceled'` (sale como `twitchStatus:"canceled"`), `chainStatus:null`, con `chain_settled_at` y `payouts_settled_at` fijados.
- **Feed público**: `GET /api/plot/v1/markets` sin query. **Scopes de detalle**: `?plotBroadcaster=<id>` (consola del streamer) e `?ids=b:p,…` (posiciones, operador).

## Criterios de aceptación

### Feed y visibilidad (ticket: criterio 1 y 3)
**CA-1. El feed público no lista mercados sin vínculo.**
Dado un mercado Byte sin vista guardada (recién creado, `ambiguous:`, `rejected:` o vencido), cuando alguien pide el feed público, entonces la respuesta no lo incluye, ni con `twitchStatus:"open"` ni con otro estado.

**CA-2. El feed conserva los mercados con vista y su ventana.**
Dado un mercado con vista guardada, vivo o liquidado hace menos de 2 h, cuando se pide el feed, entonces aparece igual que hoy (mismos campos, mismo orden). Los mercados sin vínculo no ocupan lugares del límite de 100: con 100 mercados con vista y N sin vista más nuevos, el feed devuelve los 100 con vista.

**CA-3. Los scopes de detalle muestran el estado real.**
Dado un mercado sin vínculo, cuando el streamer pide `?plotBroadcaster=<su id>` o alguien pide `?ids=<b>:<p>`, entonces aparece con `chainStatus:null`, `venue:null` y `twitchStatus` igual a su `phase`: `"open"` si todavía está pendiente y `"canceled"` si ya quedó en el terminal "nunca creado". El cliente actual (`parsePlotMarkets`) acepta la respuesta sin errores, porque no hay valores nuevos de `twitchStatus`.

### Consola del streamer (ticket: criterio 1; UI)
**CA-4. "Creating" solo mientras puede crearse.**
Dado un mercado con `chainStatus:null`, `twitchStatus:"open"` y `closesAt` en el futuro, cuando el streamer abre su consola, entonces la tarjeta muestra el badge `Creating` con la nota actual y la consola refresca cada 3 s.

**CA-5. "Not created" cuando ya no puede crearse.**
Dado un mercado con `chainStatus:null` y (`twitchStatus:"canceled"` o `closesAt` ya pasado), cuando el streamer abre su consola, entonces:
- la tarjeta muestra el badge de texto `Not created` (no solo color) y la nota `This market was never created. No bets were taken.`;
- no hay spinner (`BusyNote`) ni botones de acción (`Close bets`, `Confirm winner`, `Cancel and refund`);
- si en la consola no hay otro mercado pendiente, el refresco vuelve a 10 s;
- el `aria-label` del artículo es `<título>: Not created`;
- a 360 px y a 320 px de ancho, el badge y la nota se leen completos y no hay scroll horizontal. El botón `Create market` del encabezado sigue con al menos 44 × 44 px.

### Terminal sin intervención (ticket: criterio 2)
**CA-6. Vencido sin crear con provider disponible.**
Dado un mercado cuyo provider responde `exists()=false`, cuando un ciclo del reconciliador corre en o después de `closesAt + 60 s`, entonces en una sola actualización queda `phase='canceled'` (solo si estaba en `open` o `locked`; un `resolved` o `canceled` previo no se pisa), `chain_settled_at` y `payouts_settled_at` fijados, y se emite una sola vez `market_settled{result:"never_created"}`. Los ciclos siguientes del reconciliador y del pago no lo leen.

**CA-7. Vencido sin crear con provider no registrado.**
Dado un mercado cuyo `provider_id` no está registrado en el proceso (`providers.get` responde 503) y cuyo `provider_market_id` es nulo, cuando un ciclo de `reconcileTwitchMarkets` corre en o después de `closesAt + 60 s`, entonces queda en el mismo terminal que en CA-6, sin llamar a ningún provider, y el resto de los mercados del ciclo se procesa normalmente.
- Antes de `closesAt + 60 s` no cambia nada, y el ciclo sigue reportando el error como hoy.
- Si el mercado tiene `provider_market_id`, no cambia nada, y el ciclo sigue reportando el error como hoy.

**CA-8. Sin cambios antes del vencimiento.**
Dado un mercado sin vínculo antes de `closesAt + 60 s`, cuando corre el reconciliador, entonces se comporta igual que hoy: un create fallido sin firma se reintenta a los 120 s mientras la ventana lo permita.

### `ambiguous:` y `rejected:` (ticket: criterio 3)
**CA-9. No se reenvían.**
Dado un create que quedó `ambiguous:<id>` o `rejected:<pm>`, cuando pasan más de 120 s y corren más ciclos, entonces no se hace ningún POST de creación adicional. El operador puede seguir usando `scripts/byte-ambiguous.ts associate|absent` mientras el mercado no sea terminal. Cuando vence, el mercado pasa al terminal de CA-6 y deja de estar visible como abierto (CA-1).

### Señal al operador (ticket: criterio 4)
**CA-10. Log por cada create fallido.**
Dado un intento de creación en Byte que falla sin ambigüedad (rechazo 4xx de Byte, datos inválidos 409, ventana fuera de rango 422, configuración de Byte ilegible o pausada, error inesperado), cuando el intento termina, entonces se escribe en stderr una línea JSON:
`{"event":"byte_create_failed","broadcaster":"<id>","prediction":"<id>","reason":"<rejected|invalid|window|config|unavailable>","status":<entero>}`.
`status` aparece solo si hay un código HTTP. La línea no incluye la key, ni el cuerpo ni el mensaje de Byte, ni `error.message`. Un `ambiguous:` sigue escribiendo `byte_create_ambiguous` y no escribe `byte_create_failed`. El error sigue propagándose como hoy, así que el reintento a 120 s no cambia.

**CA-11. Contador en `/api/health`.**
Dado cualquier estado, cuando se pide `GET /api/health`, entonces la respuesta suma `unlinkedMarkets`: un entero ≥ 0 con la cantidad de mercados del namespace creados hace entre 24 h y 5 min que no tienen vista guardada. Si no hay ninguno, vale `0`. No incluye ids, títulos ni textos. `ok` y los demás campos no cambian, y health sigue haciendo exactamente 2 consultas a la base.

### Pruebas y despliegue (ticket: criterios 5 y 6)
**CA-12. Ciclo de vida completo probado.**
Dado un mercado Byte cuyo primer create recibe 409 de Byte, cuando corren los ciclos, entonces se ve en orden: log `byte_create_failed` con `reason:"rejected"` y `status:409`, ningún reenvío antes de 120 s, y al vencer, el terminal de CA-6.

**CA-13. Despliegue sin pasos manuales y rollback seguro.**
Dado el despliegue de este cambio, entonces no hay migraciones nuevas, variables nuevas ni pasos manuales. Si se vuelve al código anterior, un mercado `canceled` y liquidado no lo lee ni el reconciliador ni el pago, y el feed anterior lo deja de mostrar a las 2 h del cierre. La PR explica la causa de los 16 mercados con la consulta de D9 y qué les pasa al desplegar.

## Errores y estados vacíos
- Si la lectura del feed falla, responde 503 `Markets unavailable` (sin cambios).
- Feed vacío porque todos los mercados están sin vínculo: el viewer ve el estado vacío actual del catálogo (sin cambios de UI).
- La consola del streamer sin mercados muestra `No markets on this channel yet.` (sin cambios). Si solo tiene mercados "Not created", los lista, sin acciones.
- Si la consulta de health falla, el comportamiento es el actual: error 5xx del handler. No se agrega un fallback parcial.
- Un mercado PLOT en su primer segundo, antes de su primera vista, no sale en el feed público. Hoy la UI del viewer tampoco lo mostraba (D1).

## Anchos de pantalla
Solo cambia la tarjeta de la consola del streamer. Se valida primero a 360 px y después a 320 px (AGENTS.md). Tablet y desktop heredan el layout existente y no requieren cambios.

## Fuera de alcance
- Reintento automático o resolución de `rejected:` en `scripts/byte-ambiguous.ts`.
- Endpoint, pantalla o botón de operador para listar o anular mercados.
- Valor nuevo de `phase`/`twitchStatus`, evento de analytics nuevo, cambios en `ok` de health.
- Invalidar en Byte un mercado ambiguo que quizás exista allá.
- Cambios en `market-view-worker`, en `advanceTwitchMarket` (camino del streamer), y en el texto "Solana" del estado `Creating`.
- Migraciones.
