# #155 Dos bots de la casa que apuesten por API en los mercados automáticos de LoL

Autor: ram4-dev

## Problema
El worker de LoL (`src/cloud/lol-creation.ts`) abre tandas de 4 mercados Byte (win, kills, deaths, assists) entre partidas, con ventanas cortas (Jankos: ~5 min). Si nadie apuesta, la reconciliación los cancela al cierre por pozo vacío (`closedEmpty`, `src/cloud/plot/twitch.ts:113`) y le manda `Invalidate` a Byte. El 2026-12-07 las dos tandas de Jankos (cierres 13:55 y 14:36 UTC) se cancelaron 3–4 s después de cerrar, con 0 USDC. Un viewer que llega nunca ve un mercado abierto ni uno resuelto.

## Resultado esperado
Dos bots de la casa apuestan **por la API pública de Plot**, como cualquier cliente con wallet propia, en cada mercado que abre la creación automática de LoL. En cada mercado quedan en opciones opuestas, así que el mercado no cierra vacío ni de un solo lado (`oneSided`) y se resuelve con la partida real.

## Criterios de aceptación
- [ ] Un proceso independiente (no corre dentro del API ni del worker) maneja 2 bots, cada uno con su keypair Solana leído de un archivo. Las claves nunca se loguean ni se escriben.
- [ ] Cada bot entra con el login de wallet (`POST /api/auth/challenge` + `POST /api/auth/verify`, firma del mensaje con su keypair) y vuelve a entrar solo si la sesión vence.
- [ ] Lee el feed público (`GET /api/plot/v1/markets`) cada 15 s como máximo. Elige los mercados Byte (`providerId` del provider USDC) de LoL abiertos por el operador o el worker (`operatorManaged`, `gameName` League of Legends), con `chainStatus` y `twitchStatus` abiertos y un margen antes de `closesAt` (por ejemplo 20 s). Ignora todo lo demás.
- [ ] Apuesta por el flujo existente de Byte: `POST /api/plot/v1/providers/:providerId/managed-intents` → firma una transacción con el bot como fee payer y solo la instrucción preparada → `/broadcast` → `/submit`. No arma instrucciones por su cuenta.
- [ ] En cada mercado los dos bots quedan en opciones opuestas. Qué bot toma qué opción alterna de forma determinista entre mercados, para que los saldos no se vayan todos a uno.
- [ ] El monto es el `minBet` del venue por defecto y es configurable, sin superar nunca `maxBet` ni los límites que informe el mercado.
- [ ] Una sola apuesta por bot y mercado, también después de reiniciar el proceso: la clave de idempotencia sale del mercado y la wallet del bot.
- [ ] Los errores (apuesta vencida, preflight rechazado, saldo insuficiente de USDC o SOL, API caída) son valores con su motivo. Se loguean estructurados, una vez por causa y mercado, sin bucles de reintento. Un bot sin fondos sigue corriendo y avisa.
- [ ] Se niega a correr si `GET /api/plot/v1/config` no es devnet.
- [ ] Las apuestas de los bots no cuentan como `bet_placed` en analytics de producto (`src/cloud/plot/operation-analytics.ts`), por ejemplo con una lista de wallets de bots en una variable de entorno.
- [ ] Tests unitarios con API y RPC falsos: selección de mercados, opciones opuestas y alternancia, idempotencia al reiniciar, margen de cierre, errores y negativa fuera de devnet. Nada de CI contra devnet.
- [ ] Doc corta en `docs/`: crear los keypairs, fondearlos en devnet (SOL y USDC devnet de Circle), correrlo y desplegarlo como servicio en PVE (no en OVH). La PR lista estos **pasos manuales de despliegue**.

## Módulos y estado
- De este issue: el proceso nuevo de bots (código, tests, doc, unit o servicio de despliegue) y la exclusión de wallets de bots en `src/cloud/plot/operation-analytics.ts`.
- No toca: `src/cloud/lol-creation.ts`, `src/cloud/lol-resolution.ts`, `src/cloud/plot/twitch.ts` ni `src/markets/byte-provider.ts`. Si el flujo de intents no alcanza para un cliente con keypair, se reporta en el issue en vez de cambiar el provider.

## Contexto
- Flujo de apuesta con fee payer propio: `broadcast` en `src/markets/byte-provider.ts` (CA-14) y las rutas en `src/cloud/provider-router.ts:81-87`.
- Construcción de la apuesta y límites de Byte: `src/markets/byte/program.ts`; un ejemplo de firma con keypair en devnet es `scripts/byte-devnet-evidence.ts`.
- Decisión del dueño: los bots usan la API (no escriben en la base ni llaman a Byte directo) y son dos, uno a cada opción.
- Riesgo alto según el perfil (dinero on-chain, claves): aunque sea devnet, la PR no se encola sola.

