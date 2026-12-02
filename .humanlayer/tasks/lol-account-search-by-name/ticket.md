# Ticket

Pedido del usuario (2026-12-02), tal cual:

> Bien pero ahora hay una limitanete que bsuquemos sipodemos sacar que es elnombre de usuario. Si o si necesitamos el nombre de usuario mas el # para Op GG no? No hay forma de buscar por el nombre que aparece en la pantalla? Por ejemplo para streamers que no conocemos

> Si implementemos eso pero hagamos un planpara implementarlo y un RD con skills de human layer antes. Por ejemplo como vamos a ver que campeon esta usando? (vamos a necesitar analizar el stream e vivo) como lo vamos a hacer? etc..

Propuesta previa del asistente que el usuario aceptó implementar:

1. Buscar por nombre sin tag (búsqueda de OP.GG `lol-api-summoner.op.gg/api/v3/{region}/summoners?riot_id=`), mostrar candidatas con tag, rango, nivel y actividad.
2. Confirmar con la partida en vivo: qué candidata está en partida ahora y si el campeón coincide con lo que se ve en el stream.
3. Sugerencia del MCP de pros (`lol_get_pro_player_riot_id`), marcada como "posible", nunca preseleccionada.
