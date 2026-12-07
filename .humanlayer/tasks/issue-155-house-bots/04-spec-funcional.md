---
task: issue-155-house-bots
type: spec-funcional
fuentes: 03-design-discussion-house-bots.md (manda), 02-research-house-bots.md, ticket.md
---
# Spec funcional: dos bots de la casa que apuestan por API (#155)

## Qué cambia para quien mira
Un viewer que entra a un canal con creación automática de LoL ve, en cada tanda (win, kills, deaths, assists), mercados USDC con pozo en las dos opciones. Al cierre no se cancelan por vacíos ni por un solo lado: se resuelven con la partida real. Esto vale tanto para los mercados del operador como para los de un streamer con cuenta en Plot (DQ1 = A).

No hay UI nueva. No aplica el diseño mobile-first (360/320 px): el cambio es un proceso sin pantalla, más un filtro en analytics.

## Actores y términos
- **Bot `a` y bot `b`**: dos wallets Solana de la casa, cada una con su keypair en un archivo.
- **Proceso de bots**: `src/house-bots/main.ts`, corre aparte del API y del worker.
- **Mercado elegible**: ver CA-7.
- **Tick**: una vuelta de lectura del feed y apuestas.
- **Línea de log**: un objeto JSON por línea en stdout (formato en la spec técnica, §6).

## Criterios de aceptación

### Arranque y configuración
**CA-1 · Arranque con configuración válida.**
Dado `HOUSE_BOTS_API_URL` (https), `HOUSE_BOTS_RPC_URL` y dos archivos de keypair (`HOUSE_BOTS_KEYPAIR_A_FILE`, `HOUSE_BOTS_KEYPAIR_B_FILE`) en formato `solana-keygen`, con modo 600 y wallets distintas,
cuando arranca el proceso de bots,
entonces lee cada archivo una sola vez, escribe una línea `house_bots_started` con las dos wallets públicas, la URL del API y la configuración efectiva (monto, frecuencia, margen y SOL mínimo), y empieza a hacer ticks. No abre ningún puerto ni corre dentro del API ni del worker.

**CA-2 · Configuración inválida.**
Dado alguno de estos casos: falta una variable obligatoria, un archivo no existe o no parsea, un archivo tiene permisos de grupo u otros (`mode & 0o077`), las dos wallets son iguales, la URL del API no es `https://` (salvo `http://localhost` o `http://127.0.0.1`), o un número opcional no es un entero válido,
cuando arranca,
entonces escribe una sola línea `house_bots_config_error` que nombra la variable y el motivo, sin el contenido del archivo ni el error de parseo, no hace ninguna llamada de red y sale con código 78.

**CA-3 · Las claves nunca salen.**
Dado cualquier escenario de CA-1 a CA-19,
cuando el proceso escribe logs,
entonces ninguna línea contiene la clave secreta (ni en JSON ni en base58/base64), el token de sesión, el `message` firmado del login, la firma del login ni la transacción serializada. El proceso no escribe archivos.

### Sesión
**CA-4 · Login por wallet.**
Dado un bot sin sesión,
cuando necesita una llamada autenticada,
entonces pide `POST /api/auth/challenge` con su wallet, firma el `message` con ed25519 usando su keypair, lo manda en base64 a `POST /api/auth/verify` y usa el token recibido como `Authorization: Bearer`. El token vive solo en memoria.

**CA-4b · Solo firma el mensaje de login de Plot.**
Dado un challenge cuyo `message` no es exactamente el SIWS que emite el servidor (`<host> wants you to sign in with your Solana account:\n<wallet>\n\nIniciar sesion en Prediction Mirror.\n\nURI: <origen>\nVersion: 1\nNonce: <hex>\nIssued At: <ISO>\nExpiration Time: <ISO>`), con la wallet del bot, `<origen>` igual a `HOUSE_BOTS_AUTH_ORIGIN` (por defecto el origen de `HOUSE_BOTS_API_URL`), `<host>` igual al host de ese origen y la expiración en el futuro,
cuando el bot hace login,
entonces no firma nada, no llama a `/api/auth/verify` y la llamada termina como `api_unavailable` con `detail: unexpected challenge`, que se reintenta en el tick siguiente.

**CA-5 · Sesión vencida.**
Dado un bot con token,
cuando una llamada autenticada responde 401,
entonces vuelve a hacer login una vez y repite la llamada una vez. Si vuelve a fallar (401 o el login falla), la llamada termina con un error (`api_unavailable` si es red, 5xx o 429, `rejected` si es otro 4xx) y no se reintenta en ese tick.

### Feed y selección
**CA-6 · Frecuencia.**
Dado `HOUSE_BOTS_POLL_SECONDS` ausente, menor que 15 o válido,
cuando corre,
entonces el intervalo es 15 s, 15 s o el valor pedido, respectivamente. Cada tick empieza cuando termina el anterior más el intervalo, así que dos ticks nunca se superponen y el feed se lee como máximo una vez cada 15 s.

**CA-7 · Mercados elegidos.**
Dado un feed de `GET /api/plot/v1/markets`,
cuando el bot planifica,
entonces apuesta solo en los mercados que cumplen todo esto:
- `providerId === 'byte-usdc-devnet'` y `asset.id` es el mint USDC de devnet;
- `gameId === '21779'` (League of Legends);
- `twitchStatus === 'open'` y `chainStatus === 'open'`;
- `venue.by === 'Byte'`;
- exactamente 2 opciones, con `optionIndex` distintos y no nulos;
- `closesAt - ahora > margen` (CA-8).

Entran tanto los mercados con `operatorManaged: true` como los de `operatorManaged: false` (DQ1 = A). Todo lo demás se ignora en silencio: PLOT, otro juego, cerrado, sin vista (`chainStatus` o `venue` en `null`), con 1 o 3 opciones. Con un feed vacío no hace nada y no loguea.

**CA-8 · Margen de cierre.**
Dado `HOUSE_BOTS_CLOSE_MARGIN_SECONDS` (20 por defecto, mínimo 16; un valor menor se sube a 16),
cuando a un mercado le quedan el margen o menos,
entonces no se planifica. Si al planificarlo quedaba más, pero justo antes del prepare ya no, esa apuesta termina como `closing` sin llamar a la API.

### Apuesta
**CA-9 · Flujo de apuesta.**
Dado un mercado elegible y un bot con fondos,
cuando apuesta,
entonces:
1. llama `POST /api/plot/v1/providers/byte-usdc-devnet/managed-intents` con `Idempotency-Key` y `{wallet, operation:'place_prediction', parameters:{marketIdentity, option:<optionIndex>, amount, sequence:'0'}}`;
2. arma una transacción legacy con el bot como fee payer, un blockhash reciente del RPC y como única instrucción la que devolvió el prepare, y la firma con su keypair;
3. la manda a `/broadcast`;
4. espera la confirmación `confirmed` en el RPC (si no la puede leer, igual sigue al paso 5: el servidor verifica la cadena);
5. llama `/submit` con la firma.

Termina con una línea `house_bot_bet` de tipo `placed`, con la firma y el estado (`submitted` o `confirmed`). El bot nunca arma la instrucción de Byte por su cuenta.

**CA-10 · Instrucción inesperada.**
Dado un prepare que devuelve una instrucción que no tiene el layout exacto de `PlaceBetToken` (otro programa, `data` que no es base64 canónico de 33 bytes con el discriminador, una cantidad de cuentas distinta de 9, o alguna cuenta, mint, flag de firmante o de escritura distinta de las que corresponden), otra cuenta de mercado que la `venue.account` del feed, otro bettor que la wallet del bot, `option` o `amount` distintos de los pedidos, un nonce distinto de 0 o un `minWeight` distinto de 0,
cuando el bot la recibe,
entonces no firma, no llama a `/broadcast` y termina con `unexpected_instruction`.

**CA-11 · Opciones opuestas y alternancia.**
Dado un mercado elegible,
cuando se planifica,
entonces el bot `a` toma `options[flip]` y el `b` la otra, con las opciones ordenadas por `optionIndex` y `flip = sha256(marketIdentity)[0] & 1`. Resultado:
- los dos bots quedan siempre en opciones distintas;
- el mismo mercado da siempre el mismo reparto, aunque cambie el orden del feed o se reinicie el proceso;
- sobre muchos mercados, cada bot toma la opción de índice menor en algunos y la de índice mayor en otros.

**CA-12 · Monto y límites.**
Dado `HOUSE_BOTS_AMOUNT` ausente o un entero en unidades base,
cuando se planifica,
entonces el monto es `venue.minBet` o ese valor. Si el monto es menor que `minBet`, mayor que `maxBet`, o si el monto por la cantidad de bots que todavía no terminaron con ese mercado (CA-14; normalmente dos) supera lo que queda del pozo (`maxPool - Σ options[].stake`), el mercado no se apuesta y se loguea una vez `house_bot_skip` con `reason:'limit'`. Si los dos bots ya terminaron con el mercado, no se planifica ni se loguea nada. Nunca se recorta el monto. Si el servidor rechaza con `below_min`, `above_max` o `pool_full`, la apuesta termina como `limit`.

**CA-13 · Una apuesta por bot y mercado, también tras reiniciar.**
Dado que la clave de idempotencia es `house-bot:v1:<marketIdentity>:<wallet>`,
cuando el proceso se reinicia y vuelve a ver el mismo mercado,
entonces:
- si el prepare devuelve el intent en `submitted` o `confirmed`, la apuesta termina como `already_placed`, sin firmar ni hacer broadcast;
- si lo devuelve en `prepared`, primero llama `/reconcile`; si así queda `submitted` o `confirmed`, es `already_placed`, y si sigue `prepared` firma y sigue con CA-9. Si el reconcile falla por un error transitorio (409 sin `code`, 5xx o red; por ejemplo, la recuperación de Crossmint del servidor no conoce la wallet del bot), firma igual: la cuenta de la apuesta con nonce 0 es única on-chain y el preflight rechaza una segunda. Cualquier otro rechazo del reconcile termina según CA-14;
- si lo devuelve (o el reconcile lo deja) en `failed`, termina como `intent_failed` y no se reintenta mientras el mercado siga en el feed;
- si sigue `prepared` pero la cuenta de la apuesta con nonce 0 (`bet` de ese mercado y esa wallet) ya existe on-chain, la apuesta ya está hecha aunque nadie guardó su firma (por ejemplo, el `/submit` después del broadcast falló, o fallaron la confirmación y el submit tardío). El bot mira esa cuenta antes de los saldos, porque la apuesta pudo llevarse su último USDC o SOL: si existe, no chequea saldos (CA-15) ni mira el vencimiento del intent. El bot no firma: busca la firma más vieja sin error de esa cuenta, la manda a `/submit` para registrarla en Plot y termina como `already_placed`, con la firma y el resultado del submit en `detail`. Es definitivo para ese bot y mercado si el submit responde o lo rechaza con un 4xx; si el submit falla de forma transitoria (5xx, 429, red o 409 sin `code`) termina como `api_unavailable`, y si no encuentra la firma, como `rpc_unavailable`, y se reintenta en el próximo tick (el reintento es idempotente porque la cuenta sigue ahí). Lo mismo vale si el broadcast responde `preflight_rejected` y la cuenta ya existe.

En ningún caso hay más de un intent por bot y mercado.

### Errores
**CA-14 · Errores como valores, logueados una vez.**
Dado cualquier fallo de una apuesta,
cuando ocurre,
entonces la apuesta termina con un motivo de esta lista: `closing`, `insufficient_usdc`, `insufficient_sol`, `expired`, `preflight_rejected`, `market_closed`, `limit`, `option_conflict`, `idempotency_conflict`, `intent_failed`, `unexpected_instruction`, `landed_with_error`, `api_unavailable`, `rpc_unavailable` o `rejected` (mapeo en la spec técnica, §4). El proceso:
- escribe una línea `house_bot_bet` con `kind:'failed'` y el motivo, una sola vez por `(bot, mercado, motivo)`, aunque se repita en ticks siguientes;
- hace como máximo un intento por bot y mercado en cada tick;
- con motivos terminales (`market_closed`, `limit`, `option_conflict`, `idempotency_conflict`, `intent_failed`, `unexpected_instruction`, `landed_with_error`, `rejected`) no vuelve a intentar ese par mientras el mercado siga en el feed;
- con motivos transitorios (`closing`, `insufficient_usdc`, `insufficient_sol`, `expired`, `preflight_rejected`, `api_unavailable`, `rpc_unavailable`) vuelve a intentar en el tick siguiente, sin loguear de nuevo. Un 429 del API (límites `auth` 120/min y `public` 1200/min) en cualquier ruta, login incluido, es `api_unavailable`: espera al tick siguiente y no reintenta dentro del mismo.

Cuando un mercado sale del feed, se olvida su memoria de logs e intentos.

**CA-15 · Bot sin fondos.**
Dado un bot con USDC menor que el monto, o SOL menor que `HOUSE_BOTS_MIN_SOL_LAMPORTS` (0,01 SOL por defecto), y sin la cuenta de su apuesta con nonce 0 en ese mercado (si existe, sigue CA-13 sin mirar saldos),
cuando le toca apostar,
entonces no llama al prepare, loguea una vez `insufficient_usdc` o `insufficient_sol` con el saldo y el mínimo, el otro bot apuesta igual y el proceso sigue corriendo. Cuando se fondea, apuesta en el próximo tick en los mercados que sigan elegibles.

**CA-16 · API o RPC caídos.**
Dado que `/config` o `/markets` no responden o devuelven 5xx, o el RPC falla,
cuando corre un tick,
entonces el tick se salta, se loguea una vez `house_bots_unavailable` con el motivo (`api_unavailable` o `rpc_unavailable`) y el paso que falló, el proceso no sale y el siguiente tick vuelve a probar. Cuando se recupera, un nuevo corte vuelve a loguearse. Un fallo durante una apuesta termina como `api_unavailable` o `rpc_unavailable` (CA-14).

### Red
**CA-17 · Solo devnet.**
Dado `/config` con `network !== 'devnet'` o un RPC cuyo `getGenesisHash()` no es el de devnet,
cuando arranca o en cualquier tick,
entonces no llama a ningún endpoint autenticado ni hace login, escribe `house_bots_refused` con el motivo (`network` o `genesis`) y sale con código 78, que la unit de systemd no reinicia.

### Analytics
**CA-18 · Las wallets de los bots no cuentan como `bet_placed`.**
Dado `PLOT_HOUSE_BOT_WALLETS` en el API con una lista de wallets separadas por comas,
cuando `operationReporter` informa una apuesta de un actor cuya wallet está en la lista,
entonces no emite `bet_placed` y no consulta la base. Las wallets que no están siguen igual que hoy. Si la variable no está o trae entradas que no son `PublicKey`, esas entradas se ignoran y no se excluye nada por ellas.

Nota: hoy el provider Byte no emite `bet_placed` (research §6). La exclusión deja cubierto el día que se cablee, y la doc lo dice.

### Demostración y operación
**CA-19 · Punta a punta contra el API real.**
Dado `cloudApp` con el provider Byte real sobre el Byte y el RPC falsos de los tests, y un mercado LoL Byte creado por el lifecycle con su vista,
cuando corre un tick con dos keypairs reales,
entonces quedan dos intents `submitted` o `confirmed`, uno por bot, en opciones opuestas, y un segundo tick con sesiones nuevas (un reinicio) no crea más intents. Si a un bot se le pierde el `/submit` del primer tick, el tick siguiente lo registra como `already_placed` sin firmar de nuevo (CA-13).

**CA-20 · Doc y despliegue.**
Dado `docs/house-bots.md` y `deploy/house-bots/`,
cuando un operador los sigue,
entonces puede:
- crear los dos keypairs con `solana-keygen` y modo 600;
- fondearlos en devnet con SOL y con USDC devnet de Circle;
- correr el proceso a mano;
- instalarlo como servicio de usuario de `meeting` en PVE (no en OVH);
- ver los logs y actualizarlo;
- configurar `PLOT_HOUSE_BOT_WALLETS` en el API.

La doc explica que los bots apuestan también en mercados de streamers, que en esos mercados el streamer cobra comisión y puede resolverlos a mano (DQ1), y que la exclusión de analytics hoy no tiene efecto sobre Byte. La PR copia los pasos manuales de despliegue de la spec técnica, §9.

## Trazabilidad con el ticket
| Criterio del ticket | CA |
|---|---|
| Proceso independiente, 2 keypairs de archivo, claves nunca logueadas ni escritas | CA-1, CA-2, CA-3 |
| Login de wallet y re-login si vence | CA-4, CA-5 |
| Feed cada 15 s como máximo, selección y margen (ajustado por DQ1: sin filtro `operatorManaged`) | CA-6, CA-7, CA-8 |
| Flujo `managed-intents` sin armar instrucciones | CA-9, CA-10 |
| Opciones opuestas y alternancia determinista | CA-11 |
| Monto `minBet` configurable sin pasar límites | CA-12 |
| Una apuesta por bot y mercado tras reinicio | CA-13 |
| Errores como valores, log una vez, sin bucles, bot sin fondos sigue | CA-14, CA-15, CA-16 |
| Negativa fuera de devnet | CA-17 |
| Exclusión en analytics | CA-18 |
| Tests unitarios con API y RPC falsos, sin CI contra devnet | todos (tabla de tests en la spec técnica, §8) y CA-19 |
| Doc y pasos manuales de despliegue en PVE | CA-20 |

## Fuera de alcance
- No se tocan `src/cloud/lol-creation.ts`, `src/cloud/lol-resolution.ts`, `src/cloud/plot/twitch.ts`, `src/markets/byte-provider.ts` ni `src/markets/solana-provider.ts`.
- No se cablea `operationReporter` en el provider Byte.
- Sin estrategia de apuesta, montos por mercado ni más de dos bots.
- Sin lista de canales excluidos (DQ1, opción C descartada).
- Sin marca de "apuesta de la casa" en la UI. Sin claims (Byte paga solo). Sin recarga automática de fondos.
- Sin despliegue en OVH, sin CI contra devnet, sin cambios en `.github/workflows/` y sin migraciones.
