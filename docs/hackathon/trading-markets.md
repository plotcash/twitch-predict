# Mercados de trading automáticos (#182)

Con `PLOT_TRADING_ENABLED=true`, el worker abre y resuelve mercados binarios sobre el activo que mira un canal de trading (#181). Con el flag apagado no se crea ningún loop ni cliente de CoinGecko.

## Apertura (`trading-creation-worker`, [src/cloud/trading-creation.ts](../../src/cloud/trading-creation.ts))

- Solo canales con `autoOpen`, un activo y el stream en vivo (Twitch confirma el mismo id del canal).
- Como máximo un mercado de trading abierto (`open` o `locked`) por canal, y el siguiente recién una cadencia (`cadenceMinutes`) después de la última apertura.
- La apuesta queda abierta `betSeconds`. La observación empieza en el primer múltiplo de 5 min UTC que esté al menos un minuto después de `closes_at` y dura `windowMinutes`. Así ningún precio que decide el mercado se conoce con la apuesta abierta.
- Mercado de operador (`registerOperatorMarket`, wallet `PLOT_LOL_MARKET_WALLET` o `PLOT_SOL_RECIPIENT`) con el provider actual e `intentId` `trading:<canal>:<window_start>:<template>`: reintentar la misma ventana devuelve el mismo mercado.
- Plantillas, con títulos en español, hora UTC y unidades:
  - **Dirección:** "¿SOL termina arriba de su precio de las 15:20 UTC a las 15:35 UTC?". Sí = el precio final es estrictamente mayor.
  - **Movimiento:** "¿SOL se mueve 0,21% o más (para arriba o para abajo) entre las 15:20 y las 15:35 UTC?". El umbral es la mediana de |Δ%| de ventanas de la misma duración en las últimas 24 h (`moveStats`), redondeada a 2 decimales. Sí = |Δ| ≥ umbral.
  - **Momentum:** se dispara cuando el último |Δ5m|, o el volumen de 5 min de un pool, supera `PLOT_TRADING_MOMENTUM_MULTIPLE` (3 por defecto) veces su media de 24 h. "SOL subió 2,90% en 5 min. ¿Termina arriba de su precio de las …?" (o "bajó … ¿Termina abajo …?").
  - Dirección y movimiento se turnan; momentum va primero cuando se dispara.

## Precio de referencia

- **Coin de CoinGecko:** `/coins/{id}/market_chart/range`, puntos cada 5 min alineados a múltiplos de 300 s (precio agregado).
- **Token Solana que CoinGecko no lista:** velas de 1 minuto del pool de referencia, en el precio del mint (`token=<mint>`). El close de la vela que termina en un timestamp es el precio en ese timestamp. El pool se acepta solo si otro pool activo (30 trades, 10 traders y USD 10K en la última hora), en otro DEX o contra otro token, coincide dentro del 1%; se vuelve a comprobar antes de cada mercado.
- **Un mint que CoinGecko lista** se ofrece y se resuelve como su coin, con el precio agregado. Si un canal tiene guardado un token que después se listó, no se abren mercados hasta que se vuelva a elegir.

## Resolución (`trading-resolution-worker`, [src/cloud/trading-resolution.ts](../../src/cloud/trading-resolution.ts))

- Nunca antes de `window_end` más el retraso del dato (6 min para CoinGecko, 2 min para velas). Lee la serie histórica y toma los puntos de `window_start` y `window_end` por timestamp exacto (`pointAt`): nunca un vecino, y una vela faltante no se rellena.
- Si un punto sigue faltando 30 min después de `window_end`, o la fuente no responde durante 2 h, cancela (las apuestas se reembolsan).
- Escribe `phase/winner/source='trading'` solo si el mercado sigue `open` o `locked`, sin liquidar y con la ventana terminada. La liquidación on-chain y el pago los hacen los workers de siempre.
- La evidencia queda en `plot_private.trading_market_resolution.evidence` y la expone `GET /api/plot/v1/markets` en `trading.evidence`: endpoint y parámetros (nunca la key), los dos puntos con su timestamp y fuente, `fetchedAt`, `decidedAt`, la regla, el umbral y el cambio en %.

Sin key, `COINGECKO_API_PLAN=public` alcanza para abrir y resolver mercados (ver [preview.md](preview.md#coingecko)).

## Verificar una resolución

Con `trading.evidence.request`, cualquiera repite la consulta y obtiene los mismos puntos. Para una coin, sin key: `https://api.coingecko.com/api/v3<endpoint>?<params>`. Para un token: `https://api.geckoterminal.com/api/v2/networks/solana/pools/<pool>/ohlcv/minute?<params>` (el endpoint guardado es el `/onchain/…` de CoinGecko, que sirve el mismo cuerpo).

Datos: [CoinGecko](https://www.coingecko.com) y [GeckoTerminal](https://www.geckoterminal.com).
