---
task: issue-132-account-read-scales-with-history
type: spec-funcional
issue: 132
design: 03-design-discussion-account-read.md
---
# Spec funcional: la lectura de cuenta deja de crecer con el historial de mercados

## Objetivo
Leer la cuenta de un viewer (`GET /api/plot/v1/account`: saldo y posiciones) cuesta en proporción a sus posiciones, no a todos los mercados que existieron. Preparar una apuesta encuentra su mercado sin recorrer la tabla. Las apuestas Byte que quedaron `submitted` se confirman aunque el viewer no vuelva. La lane Byte del cliente no espera al feed cuando no hace falta. El viewer ve exactamente los mismos montos, estados y resultados que hoy. La PR informa la latencia antes y después.

No cambia nada visible en la UI. La demo de la PR es un E2E que muestra en "My bets" posiciones ganadas y perdidas, leídas de la cadena por el servidor real (CA-14).

## Glosario
- **Posición PLOT**: cuenta `Position` del programa PLOT (92 bytes, una por wallet y mercado). No se cierra al cobrar ni al perder: queda con `claimed=1`.
- **Mercado terminal**: fase `resolved` o `canceled`.
- **Historial**: todas las filas de `plot_private.plot_twitch_markets` del provider en el namespace.
- **Intent Byte `submitted`**: fila de `plot_managed_intents` (`operation='place_prediction'`) enviada y verificada con commitment `confirmed`, todavía sin `finalized`.
- **Lane extra**: la lectura de cuenta de un provider que no es el de la cuenta por defecto (hoy, Byte).
- **Pedido de cuenta**: un `GET /api/plot/v1/account`, con o sin `?providerId=`.

## Criterios de aceptación

### Lectura de cuenta PLOT
**CA-1 · Solo se leen los mercados donde el viewer tiene posición, y lo ya cobrado sigue apareciendo.**
Dado un viewer con posiciones en un mercado resuelto que ganó y cobró, uno resuelto que perdió, uno cancelado y uno abierto, y otros mercados terminales sin posiciones suyas,
cuando pide su cuenta,
entonces la respuesta trae esas cuatro posiciones con su `chainStatus`, `stake`, `payout` y `claimed`,
y el servidor no lee de la red ninguna cuenta `Market` ni `Position` de los mercados donde el viewer no tiene posición.
Dado que el viewer tiene una posición en un mercado que no está en la tabla de este namespace y provider,
entonces esa posición no aparece (igual que hoy) y el pedido responde 200.

**CA-2 · El costo queda fijo con el historial (200 mercados, 2 posiciones).**
Dado 200 mercados PLOT en la base y un viewer con 2 posiciones,
cuando pide su cuenta,
entonces el servidor hace 1 consulta de posiciones a la red (`getProgramAccounts`), 1 lectura por lotes de 3 cuentas (saldo y los 2 mercados), ninguna lectura de `Position` por dirección, y 1 consulta SQL de mercados.
Y con 20 mercados en la base la cantidad de consultas SQL y de llamadas a la red por pedido es la misma.

**CA-3 · Byte acotado igual.**
Dado 200 mercados Byte, 198 de ellos cerrados antes de que el viewer apostara, y 2 apuestas confirmadas del viewer,
cuando pide su cuenta con `?providerId=byte-usdc-devnet`,
entonces se hace 1 consulta de apuestas a la base de intents, la consulta de mercados solo devuelve los mercados abiertos cuando se prepararon esas apuestas, se hacen como mucho 2 lecturas HTTP de mercado a Byte y ninguna `getTransaction`,
y la respuesta es la misma que daba con el historial completo.

**CA-4 · Viewer sin posiciones.**
Dado un viewer con saldo y sin posiciones PLOT,
cuando pide su cuenta,
entonces recibe su saldo y `positions: []` con `readStatus: 'finalized'`, con 1 consulta de posiciones y 1 lectura de 1 cuenta a la red, y sin consulta SQL de mercados.
Dado un viewer sin cuenta de token,
entonces el saldo es `'0'` (igual que hoy).

**CA-5 · Errores: el pedido falla cerrado.**
Dado que la consulta de posiciones o la lectura por lotes falla (timeout, 429, red),
o que una posición devuelta no corresponde a la dirección que le toca (otro dueño, otro mercado o una PDA distinta),
o que el servidor no tiene configurado el descubrimiento de posiciones,
cuando el viewer pide su cuenta,
entonces responde 503 `{"error":"Account unavailable"}` y no vuelve a leer el historial completo como alternativa.
Sin sesión responde 401 y con una sesión sin wallet verificada, 403, ambos con `{"error":"Account unavailable"}` (igual que hoy).

### Preparar una apuesta
**CA-6 · El mercado se busca por índice.**
Dado 200 mercados en la base,
cuando un viewer prepara una apuesta o un cobro PLOT sobre uno de ellos,
entonces la autorización del mercado hace 1 consulta SQL que devuelve como mucho 1 fila, usando un índice, y sigue verificando el mercado en la cadena como hoy.
Dado una identidad de mercado que no está en la base,
entonces la preparación responde "Market not authorized", igual que hoy.

### Intents e índices
**CA-7 · Las búsquedas de intents por wallet usan un índice.**
Dado las tablas `plot_managed_intents` (base de la app y base del sponsor) y `plot_sponsor_intents` (base del sponsor),
cuando se buscan intents por `wallet` (cuenta Byte, `recoverIntentOwner`, armado de apuesta Byte) o los intents `submitted` pendientes,
entonces el plan de Postgres usa un índice, no recorre la tabla.

**CA-8 · Las migraciones conviven con el código anterior.**
Dado el esquema después de las migraciones nuevas,
cuando el código anterior (durante el despliegue o tras un rollback de imagen) inserta un mercado con su lista de columnas, lo actualiza con `ON CONFLICT`, lista los mercados del provider, busca el `binding` de un mercado, recorre los mercados en `authorizeMarket`, o lee y escribe intents,
entonces todo funciona sin errores y la columna nueva queda calculada sola.
Las migraciones corren dentro de la transacción del runner, se pueden aplicar dos veces sin error y no requieren pasos manuales.

### Reconciliación Byte
**CA-9 · El pedido de cuenta no espera reconciliaciones sin tope.**
Dado un viewer con 5 apuestas Byte `submitted` cuya transacción ya está finalizada,
cuando pide su cuenta,
entonces el pedido reconcilia como mucho las 3 más nuevas, que quedan `confirmed`, y la cuenta sale `readStatus: 'confirming'` por las 2 restantes.
Dado que el RPC tarda más de 1,5 s en responder,
entonces el pedido responde en menos de 2 s con esas apuestas como `submitted` y `readStatus: 'confirming'`, y una respuesta tardía no cambia esta respuesta.
Dado una sola apuesta `submitted` finalizada (caso de hoy),
entonces el pedido la deja `confirmed`.

**CA-10 · Un intent que nadie vuelve a reconciliar igual termina `confirmed`.**
Dado apuestas Byte `submitted` con transacción finalizada cuyo viewer no vuelve a abrir la app,
cuando corre el worker,
entonces el job `byte-intent-worker` las pasa a `confirmed` dentro de un ciclo (5 s) por cada 100 pendientes.
Dado que el worker pierde el lease a mitad de ciclo,
entonces deja de procesar el resto del ciclo.
Dado que una transacción todavía no está finalizada,
entonces el intent sigue `submitted` y se reintenta en el ciclo siguiente.

### Cliente
**CA-11 · La lane extra no espera al feed cuando ya sabe que lo necesita.**
Dado un viewer cuya lane Byte no tiene posiciones y cuyo feed anterior ya tenía mercados Byte,
cuando la app refresca,
entonces la cuenta Byte se pide al mismo tiempo que el feed, no después.
Dado que el feed anterior no tenía mercados Byte,
entonces la app espera al feed nuevo para decidir, como hoy.
En ningún caso la app pide la lane menos veces que hoy.

### Dinero y medición
**CA-12 · Los montos dan exactamente lo mismo.**
Dado los casos de hoy de `tests/plot-solana.test.ts` y `tests/byte-provider-account.test.ts`,
entonces pasan sin cambiar ninguna expectativa.
Dado cualquier wallet,
entonces las posiciones que devuelve el camino nuevo (sin lista) son iguales, campo por campo, a las del camino de hoy (lista completa del historial), comparadas por `marketId`.

**CA-13 · La PR informa la latencia antes y después.**
Dado el script de medición corrido sobre el código anterior y otra vez al final,
entonces la PR trae dos tablas (antes / después) con, por cantidad de mercados (100 y 200) y latencia simulada de red (0 y 100 ms): p50, p95 y máximo de `GET /api/plot/v1/account` en ms, consultas SQL y ms SQL por pedido, llamadas a la red por método y cuentas leídas por pedido.
Y trae el comando para medir en plot.cash, que corre el dueño si quiere (no es parte de la verificación).

### Demo
**CA-14 · "My bets" muestra lo ganado y lo perdido leído por el servidor real (360 px y 320 px).**
Dado 200 mercados PLOT en la base, un viewer con sesión real y posiciones en la cadena (simulada) en un mercado resuelto que ganó y cobró, uno resuelto que perdió y uno abierto,
cuando abre la app a 360 px y a 320 px de ancho y toca "My bets",
entonces ve la tarjeta del mercado ganado con el resultado oficial, la opción ganadora y la perdedora con texto ("Won"/"Lost", no solo color), la apuesta, el cobro total y la ganancia neta con unidades ("Net +60 PLOT"),
y la tarjeta del mercado perdido con "Your net loss" y "Net −100 PLOT",
sin scroll horizontal, y la cuenta llega del servidor (no de un stub).

## Estados y anchos
No hay pantallas nuevas ni textos nuevos. La demo valida "My bets" a 360 px y 320 px (sin scroll horizontal) con los textos actuales de `plot-resolution-card.tsx`.

| Estado | Respuesta de `/account` |
|---|---|
| Con posiciones | 200, `positions` con las del viewer, `readStatus` `finalized` (PLOT) o `finalized`/`confirming` (Byte) |
| Sin posiciones | 200, `positions: []`, saldo |
| Red caída / posición inválida / descubrimiento sin configurar | 503 `{"error":"Account unavailable"}` |
| Sin sesión / sin wallet | 401 / 403 `{"error":"Account unavailable"}` |

## Correspondencia con el ticket
| Criterio del ticket | CA |
|---|---|
| 1. No lee mercados terminales sin nada que mostrar; cobradas/perdidas siguen | CA-1, CA-14 |
| 2. Queries y cuentas acotadas; test con 200 mercados y 2 posiciones | CA-2, CA-3, CA-4 |
| 3. Preparar una apuesta sin traer la tabla | CA-6 |
| 4. Índice por wallet; migración compatible | CA-7, CA-8 |
| 5. Reconciliación acotada; un intent abandonado termina `confirmed` | CA-9, CA-10 |
| 6. Cliente: la cuenta no espera a mercados sin necesidad | CA-11 |
| 7. Montos idénticos; tests de hoy sin cambiar expectativas | CA-12 |
| 8. Latencia antes y después en la PR | CA-13 |
| (errores y demo) | CA-5, CA-14 |

## Fuera de alcance
- `marketView`, el feed, `plot_market_views` y el middleware de sesión.
- Guardar posiciones o participación por wallet en la base.
- Cambiar el formato de `PlotAccount`, el cálculo de cobro y neto del cliente, el intervalo de polling o `readExtraMarkets`.
- Marcar como `failed` intents `submitted` que nunca finalizan (el job los reintenta, como hoy el pedido de cuenta).
- Índice para `byte/payout.ts:27` (busca por mercado, corre en el worker).
- Medir en producción: queda para el dueño con el comando de CA-13.
- La extensión de navegador (en retiro).
