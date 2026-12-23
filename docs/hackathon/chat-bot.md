# Bot de chat y overlay del streamer de trading (#185)

Todo esto existe solo con `PLOT_TRADING_ENABLED=true`. Con el flag apagado el bot no reconoce `!coin`, no anuncia mercados de trading de forma especial y el overlay no pide nada a `/api/trading`.

## `!coin`

- `!coin` sin argumentos: cualquiera. Responde el activo actual con precio, variación de 24 h y la fuente ("Watching: SOL $59.55 (−0.50% 24h) via CoinGecko"; `via GeckoTerminal` cuando el precio viene de un pool).
- `!coin <símbolo | nombre | id de CoinGecko | mint>`: solo el broadcaster (por su id o el badge `broadcaster`) o un mod (badges `moderator` o `lead_moderator` del evento `channel.chat.message`). A los demás el bot no les responde ni busca nada.
- Usa `TradingChannels.search` y escribe solo con `setTradingAsset(..., 'chat')` (#181).
- Elección ([src/cloud/trading-chat.ts](../../src/cloud/trading-chat.ts), `pickCoin`): si un solo candidato tiene precio, ese; si hay varios, el único que coincide exacto (símbolo, nombre, id o mint), o el líder por market cap entre los exactos cuando ningún otro rankeado está a menos de 5×. Si no, responde las opciones (`!coin <id>`) o el motivo, y no cambia nada.
- Responde después de devolver 204 al webhook (una búsqueda puede tardar varios llamados a CoinGecko). Límites por canal y minuto: 6 cambios y 4 consultas; los cambios además gastan el cupo `trading-search` del namespace que comparte con el panel.

## Anuncios

En el loop `twitch-chat-worker`, por cada canal conectado:

- **Apertura:** "New market: <título> SOL $59.55, −0.60% 24h via CoinGecko. Predict: <link>". El título se recorta con "…" para que el mensaje entero, crédito incluido, entre en los 500 caracteres de Twitch. Con el id `prediction:<canal>:<mercado>`. Es el mismo id del anuncio genérico, así que un mercado nunca sale dos veces.
- **Resolución:** "Result: <título> Winner: <opción>. SOL $59.52 at 15:20 UTC → $59.61 at 15:35 UTC (+0.15%). Data: CoinGecko." (o "Canceled: … every bet is refunded."), con id `trading-result:<canal>:<mercado>`, solo si se decidió hace menos de 30 min.
- El mensaje se arma solo si su id no está en la cola, así que un anuncio ya encolado no vuelve a llamar a CoinGecko. Usa la cola con rate limit de siempre (`bot_deliveries`).

## Overlay

`/overlay/twitch/:login` muestra arriba un ticker: símbolo, precio, variación de 24 h con flecha y texto ("Down 0.50% 24h"), el mercado de trading activo con su cuenta regresiva ("Bets close in 2:41" o "Bets closed · result after 15:35 UTC") y "Price data by CoinGecko". Lee `/api/trading/:login/context` cada 45 s; si el canal no tiene activo (404), deja de mostrarlo y espera cada vez más (hasta 10 min) antes de volver a preguntar, y si el flag está apagado no pide nada.
