# #129 El feed de mercados tarda 1,7–3 s: sacar el RPC y Byte del request

## Problema
`GET /api/plot/v1/markets` es el endpoint que alimenta el feed y es el más lento de la app. Medido contra plot.cash el 2026-12-06 (TTFB, 11 muestras): **1,65–3,09 s** cuando la caché está fría y ~170 ms cuando está caliente.

La caché casi nunca está caliente: dura 3 s (`src/cloud/provider-router.ts:17-18`) y cada cliente pregunta cada 10 s (`src/ui/plot-market-panel.tsx:133`). Con pocos viewers a la vez, **cada poll paga la lectura completa**, y el primer render del feed espera ese tiempo.

Por qué la lectura completa es lenta (`src/markets/read.ts`):
- Trae hasta 100 mercados sin distinguir estado. En producción, de 100 devueltos, **82 son `canceled` y terminales** (PLOT) y se vuelven a leer de la red en cada refresco.
- Por cada mercado PLOT hace una query a la base (`binding`, `src/cloud/plot/runtime.ts:82`) y un `getAccountInfo` individual con commitment `finalized` (`src/cloud/plot/solana.ts:78-80`, `:212`): 100 round trips al RPC en vez de una lectura por lote (`getMultipleAccountsInfo` ya existe en `:214`).
- Por cada mercado Byte, `marketView` lee la fila dos veces (`lifecycle.binding` y `lifecycle.read`, `src/markets/byte-provider.ts:221-226`, `src/markets/byte/lifecycle.ts:48-52,91-93`) y pide el mercado a la API de Byte (caché de 3 s por mercado).
- Todo eso compite por un pool de 5 conexiones (`src/cloud/database.ts:24`), que comparte con el resto de los requests.
- El worker de chat repite la misma lectura por canal (`src/cloud/worker.ts:43`).

El payload también crece con el historial: 10,5 KB comprimidos, la mayoría mercados cancelados que el viewer no puede usar.

## Resultado esperado
El feed responde rápido siempre, no solo cuando otro viewer lo pidió en los últimos 3 s, y su costo no crece con el historial de mercados terminados.

## Criterios de aceptación
- [ ] `GET /api/plot/v1/markets` responde en menos de 300 ms p95 medido contra plot.cash con la caché fría (hoy 1,7–3,1 s), con 100 mercados en la base.
- [ ] Ningún request de un viewer espera una lectura al RPC de Solana o a la API de Byte para ver el feed: los datos de la red se refrescan fuera del request, o el request devuelve el último dato conocido mientras se refresca.
- [ ] Un mercado en estado terminal y ya liquidado (`resolved` o `canceled` en la red) no se vuelve a leer de la red.
- [ ] Los mercados PLOT que sí se leen de la red van en lecturas por lote, no una por mercado.
- [ ] El feed no manda por defecto mercados terminales viejos: el criterio de qué entra (activos + terminados recientes, o paginado) queda explícito y la UI sigue mostrando el resultado de los mercados en los que el viewer participó.
- [ ] Un mercado nuevo, un cierre y una resolución aparecen en el feed en a lo sumo el mismo tiempo que hoy (≤ 3 s después de que el servidor los conoce).
- [ ] Si el RPC o Byte no responden, el feed sigue respondiendo con el último dato y nunca infiere estado de la red (se mantiene la regla actual de `read.ts`).
- [ ] La respuesta mantiene el contrato que parsea `src/plot/plot-read-client.ts`; si cambia, cambia en este mismo issue junto con sus consumidores (app, overlay `streamer-app.tsx`, worker de chat).
- [ ] Tests unitarios de la lectura (lote, terminales, fuente caída) y un E2E del feed.
- [ ] Si hace falta una migración, funciona con el código anterior.

## Módulos y estado
De este issue: `src/markets/read.ts`, la caché de mercados de `src/cloud/provider-router.ts`, `marketView` de los dos providers (`src/markets/solana-provider.ts`, `src/markets/byte-provider.ts`, `src/cloud/plot/solana.ts`, `src/markets/byte/lifecycle.ts` en lo que hace a lectura) y el uso de `readMarkets` en `src/cloud/worker.ts`. Es dueño de la vista pública de mercados.

No toca: el ciclo de vida de los mercados (crear, cerrar, resolver, pagar), la lectura de cuenta (`account`, otro issue) ni el middleware de `src/cloud/app.ts`.

## Contexto
Auditoría de rendimiento del 2026-12-06. Riesgo alto: lo que muestra el feed (pozos, estado) decide si un viewer apuesta.

## Qué está medido y qué es hipótesis
- **Medido:** la latencia del endpoint (1,7–3,1 s fría, ~170 ms caliente) y la composición de la respuesta (100 mercados, 82 cancelados).
- **Visto en el código, sin medir su costo:** una query y una lectura al RPC por mercado, la doble lectura de fila en Byte, el pool de 5 conexiones, la caché de 3 s contra el poll de 10 s.
- **Hipótesis a confirmar:** que esas lecturas por mercado sean la causa principal de los 2 s. No se perfiló el servidor: puede pesar más la API de Byte o la espera por conexiones. **El primer paso es perfilar la lectura (tiempo en base, RPC y Byte) y dejar los números en la PR antes de elegir el arreglo.**
- El objetivo de 300 ms es una meta propuesta, no un valor comprobado como alcanzable.

Depende de: ninguno

