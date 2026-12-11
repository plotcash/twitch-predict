# Mercados de trading automáticos (#182)

Con `PLOT_TRADING_ENABLED=true`, el worker abre y resuelve mercados binarios sobre el activo que mira un canal de trading (#181). Con el flag apagado no se crea ningún loop ni cliente de CoinGecko.

## Apertura (`trading-creation-worker`, [src/cloud/trading-creation.ts](../../src/cloud/trading-creation.ts))

- Solo canales con `autoOpen`, un activo y el stream en vivo (Twitch confirma el mismo id del canal).
- Como máximo un mercado de trading abierto (`open` o `locked`) por canal, y el siguiente recién una cadencia (`cadenceMinutes`) después de la última apertura.
- La apuesta queda abierta `betSeconds`. La observación empieza en el primer múltiplo de 5 min UTC que esté al menos un minuto después de `closes_at` y dura `windowMinutes`. Así ningún precio que decide el mercado se conoce con la apuesta abierta.
- Mercado de operador (`registerOperatorMarket`, wallet `PLOT_LOL_MARKET_WALLET` o `PLOT_SOL_RECIPIENT`) con el provider actual e `intentId` `trading:<canal>:<window_start>:<template>`: reintentar la misma ventana devuelve el mismo mercado.
- Plantillas, con títulos y opciones en inglés, como el resto de la app (DESIGN.md, sección 9), con hora UTC, unidades y punto decimal:
  - **Dirección:** "Will SOL close above its 15:20 UTC price at 15:35 UTC?", con "Yes, higher" / "No, same or lower". Sí = el precio final es estrictamente mayor.
  - **Movimiento:** "Will SOL move 0.21% or more (up or down) between 15:20 and 15:35 UTC?", con "Yes, 0.21% or more" / "No, less than 0.21%". El umbral es la mediana de |Δ%| de ventanas de la misma duración en las últimas 24 h (`moveStats`), redondeada a 2 decimales. Sí = |Δ| ≥ umbral, con el Δ exacto (el redondeado de la evidencia es solo para leer).
  - **Momentum:** se dispara cuando el último |Δ5m|, o el volumen de 5 min de un pool, supera `PLOT_TRADING_MOMENTUM_MULTIPLE` (3 por defecto) veces su media de 24 h. "SOL rose 2.90% in 5 min. Will it close above its 15:20 UTC price at 15:35 UTC?" (o "fell … Will it close below …?", con "Yes, lower" / "No, same or higher").
  - Dirección y movimiento se turnan; momentum va primero cuando se dispara.

## Precio de referencia

- **Coin de CoinGecko:** `/coins/{id}/market_chart/range`, puntos cada 5 min alineados a múltiplos de 300 s (precio agregado).
- **Token Solana que CoinGecko no lista:** velas de 1 minuto del pool de referencia, en el precio del mint (`token=<mint>`). El close de la vela que termina en un timestamp es el precio en ese timestamp. El pool se acepta solo si otro pool activo (30 trades, 10 traders y USD 10K en la última hora), en otro DEX o contra otro token, coincide dentro del 1%; se vuelve a comprobar antes de cada mercado.
- **Un mint que CoinGecko lista** se ofrece y se resuelve como su coin, con el precio agregado. Si un canal tiene guardado un token que después se listó, no se abren mercados hasta que se vuelva a elegir.

## Reference price during the window (#202)

- **Un presupuesto de cuota por proceso de worker** (`src/cloud/trading-budget.ts`): una ventana móvil de un minuto del tamaño de `COINGECKO_RPM`, compartida por creación, contexto/chat y resolución. Cuenta todo intento que llega a CoinGecko, incluidos 429 y 5xx (así lo hace la cuota del proveedor); solo una denegación local —el límite del cliente, el minuto lleno o una espera— y sin envío libera su plaza. Cada llamada lleva su propia plaza: una respuesta no libera la de otra. La API web tiene su propio cliente y su propia cuota: no hay garantía entre procesos.
- **Tres niveles: `resolve` (resolución), `main` (creación y chat) y `optional` (la referencia).** La referencia nunca toma la última plaza del minuto y no se pide mientras se espera un 429 (`Retry-After`) o un backoff de 5xx. Resolución, creación y chat pueden usar todo el minuto.
- **Cada tick resuelve primero** (`resolvePending`) y recién después lee referencias.
- **Un request por request real.** La referencia pide exactamente lo que la resolución pide para esa ventana (`fetchWindowSeries(asset, window_start, window_end)`): la clave de deduplicación es activo + ambos extremos + fuente, y el `request` publicado es el de esa misma serie. Guarda solo el punto exacto de `window_start` (`pointAt`, nunca un vecino) y no decide nada; sus fallas no cuentan contra la fuente.
- **Cola persistente y paginada.** `reference_due_at` (migración 034) dice cuándo se puede volver a pedir la referencia de una ventana; una ventana sin punto espera 30 s, luego 1, 2, 4 y hasta 8 min, y su fila se va al final de la cola. La cola se recorre de a páginas de 50 y tope de 5 pedidos por pasada, así una ventana que queda más allá de la primera página igual recibe su punto. No hay nombres mutables en la clave.
- `GET /api/plot/v1/markets` lo devuelve en `trading.reference`: `at` (epoch ms, UTC), `price` (USD), `source`, `request` (endpoint y params de la ventana, sin la key) y `fetchedAt`, el mismo formato que `trading.evidence`; `null` antes del punto. Una vez decidido, sale del punto de inicio de la evidencia.
- **Límites de la fuente:** con el flag apagado la API devuelve `reference: null` aunque la fila tenga el dato guardado, y la evidencia histórica no cambia. Que CoinGecko devuelva el punto exacto cuando el `to` del request cae en el futuro (el caso de una ventana abierta) **no está demostrado**: la documentación de Demo/Pro no promete recortar un `to` futuro ni mantener la grilla de 5 min ahí, y la de OHLCV describe el corte histórico. Por eso el lector espera el delay del dato (6 min para CoinGecko, 2 para velas) antes de pedir, y si el punto todavía no está se reintenta con backoff; no se inventa un punto ni se cambia la resolución para mostrarlo.

## Resolución (`trading-resolution-worker`, [src/cloud/trading-resolution.ts](../../src/cloud/trading-resolution.ts))

- Nunca antes de `window_end` más el retraso del dato (6 min para CoinGecko, 2 min para velas). Lee la serie histórica y toma los puntos de `window_start` y `window_end` por timestamp exacto (`pointAt`): nunca un vecino, y una vela faltante no se rellena.
- Si un punto sigue faltando 30 min después de `window_end`, cancela (las apuestas se reembolsan).
- Si la fuente falla, cancela solo con al menos 5 fallas seguidas a lo largo de 2 h contadas desde la primera (`source_failures`, `first_source_failure_at`); una respuesta de la fuente reinicia la cuenta. Un 429 de CoinGecko, el límite local de llamadas por minuto y las llamadas retenidas tras un 429 o un 5xx nunca cuentan como falla.
- Escribe `phase/winner/source='trading'` solo si el mercado sigue `open` o `locked`, sin liquidar y con la ventana terminada. La liquidación on-chain y el pago los hacen los workers de siempre.
- La evidencia queda en `plot_private.trading_market_resolution.evidence` y la expone `GET /api/plot/v1/markets` en `trading.evidence`: endpoint y parámetros (nunca la key), los dos puntos con su timestamp y fuente, `fetchedAt`, `decidedAt`, la regla, el umbral y el cambio en %.

Sin key, `COINGECKO_API_PLAN=public` alcanza para abrir y resolver mercados (ver [preview.md](preview.md#coingecko)).

## Verificar una resolución

Con `trading.evidence.request`, cualquiera repite la consulta y obtiene los mismos puntos. Para una coin, sin key: `https://api.coingecko.com/api/v3<endpoint>?<params>`. Para un token: `https://api.geckoterminal.com/api/v2/networks/solana/pools/<pool>/ohlcv/minute?<params>` (el endpoint guardado es el `/onchain/…` de CoinGecko, que sirve el mismo cuerpo). Además, `request.url` guarda la URL que se pidió de verdad, sin la key, y `request.plan` el plan (`public` pide las velas a `api.geckoterminal.com`).

Datos: [CoinGecko](https://www.coingecko.com) y [GeckoTerminal](https://www.geckoterminal.com).
