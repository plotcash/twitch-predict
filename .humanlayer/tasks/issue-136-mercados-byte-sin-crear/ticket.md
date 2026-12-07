# Mercados Byte que nunca se crearon quedan como abiertos en el feed

## Problema
En plot.cash hay 16 mercados Byte de LoL (canal `doublelift`) que el feed público devuelve como `twitchStatus: "open"` con `chainStatus: null` y `venue: null`, y cuyo cierre (`closesAt`) pasó hace más de 13 horas (medido el 2026-12-06 17:30 UTC; cierres entre 02:12 y 04:08 UTC). Nadie puede apostar en ellos y siguen apareciendo como abiertos.

`chainStatus: null` significa que `marketView` falló (`src/markets/read.ts:16`). Para Byte, eso pasa cuando el mercado no tiene `provider_market_id`, es decir, nunca quedó creado o vinculado en Byte (`src/markets/byte-provider.ts:221-223`, `src/markets/byte/lifecycle.ts:48-52`). El comando de creación puede haber quedado `ambiguous:` o `rejected:` (`lifecycle.ts:34-37`), que por diseño no se reintenta solo.

El efecto para el viewer: el feed se llena de mercados "abiertos" que no se pueden usar y que ya vencieron. No hay nada en la UI ni en `/api/health` que avise al operador que la creación automática viene fallando.

## Resultado esperado
Un mercado que no existe en su provider no se muestra como abierto, y uno que venció sin crearse termina cerrado sin intervención.

## Criterios de aceptación
- [ ] Un mercado sin vínculo con su provider (`pending_chain`, ambiguo o rechazado) no aparece en el feed del viewer como apostable ni como "open"; el streamer u operador sí lo ve, con su estado real.
- [ ] Un mercado que llegó a su `closesAt` sin haberse creado en el provider pasa solo a un estado terminal (anulado, sin apuestas posibles) y deja de leerse en cada ciclo.
- [ ] Los casos `ambiguous:` siguen sin reenviarse automáticamente: el operador los resuelve con `scripts/byte-ambiguous.ts`. Lo que cambia es que no quedan visibles como abiertos.
- [ ] El operador se entera cuando la creación automática falla de forma repetida (log estructurado y un campo en `/api/health` o un evento de analytics), sin exponer la key ni la respuesta de Byte.
- [ ] Se explica en la PR la causa de los 16 mercados de producción a partir de los logs o de `plot_chain_commands` (lo consulta el dueño si hace falta) y qué pasa con ellos al desplegar.
- [ ] Tests unitarios del ciclo de vida (creación fallida → vencimiento → terminal) y un E2E del feed con un mercado sin vincular.

## Módulos y estado
De este issue: la transición de mercados no creados en `src/cloud/plot/twitch.ts` (reconciliación), `src/markets/byte/lifecycle.ts` en lo que hace a creación, y el filtro de visibilidad del feed.

Si el issue del feed está en curso, coordinar: el filtro de visibilidad vive en `src/markets/read.ts`, que es suyo.

## Contexto
Auditoría del 2026-12-06. Relacionado con #124 (habilitar Byte de punta a punta), que no cubre este caso.

## Qué está medido y qué es hipótesis
- **Medido:** los 16 mercados con `twitchStatus: open`, `chainStatus: null`, `venue: null` y cierre vencido, en la respuesta pública del feed.
- **Hipótesis a confirmar:** que no tengan `provider_market_id` porque nunca se crearon en Byte. Es lo que indica el código, pero no se vieron los logs ni la base de producción.

Depende de: #129

