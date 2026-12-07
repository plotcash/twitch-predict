---
task: issue-135-apuesta-confirmada
type: spec-funcional
fuentes: ticket.md, 03-design-discussion-reflejo-apuesta.md (DQ1 → A, DQ2 → A)
---

# Spec funcional · reflejar la apuesta y el pozo en `confirmed`

Comportamiento observable. Los textos entre backticks son los exactos de la UI (en inglés). `N` es el monto apostado y `SYM` el símbolo del activo (`PLOT` en PLOT, `USDC` en Byte). Cuando el texto dice "el pozo", se refiere a `{total} SYM at stake` y a los porcentajes de cada opción de la card.

## Alcance

- Wallets **gestionadas** (Crossmint/Swig, keypair gestionada; también las apuestas Byte, que pasan por el mismo submit gestionado). Phantom queda como hoy (DQ2 → A).
- Feed de mercados del viewer (`/app`, pestañas de mercados y My bets) y overlay del streamer (`/overlay/twitch/<canal>`).
- Sesión (`GET /api/account/me`) del viewer en `/app`.

## Criterios de aceptación

### Apuesta propia antes de `finalized`

**CA-1 · Reflejo en 2 s o menos.**
Dado un viewer con wallet gestionada, saldo finalizado suficiente y un mercado abierto cuyo pozo es `300` en Yes y `200` en No,
cuando confirma `100 PLOT` en Yes, la wallet devuelve la firma y el servidor responde al submit `submitted` (verificada en `confirmed`) mientras la transacción todavía no finalizó,
entonces en 2000 ms o menos desde que la wallet devolvió la firma la card muestra a la vez: en el botón de Yes `you bet 100 PLOT` y `Confirming`, el pozo `600 PLOT at stake`, y los porcentajes `66%` (Yes) y `33%` (No). El valor medido se registra en el reporte del test.

**CA-2 · Lo previo a `finalized` se distingue con texto.**
Dado el estado de CA-1,
cuando el viewer mira la card de mercado, la card muestra `Confirming` en su propia línea, debajo de `you bet 100 PLOT`, dentro del botón de la opción elegida; y cuando abre `My bets`, la tarjeta de esa apuesta muestra `Your choice` `Yes`, `Bet` `100 PLOT` y `Status` `Confirming your bet`.
Entonces el estado no depende solo del color: los textos están presentes. Cuando la operación pasa a `confirmed` (finalizada) y la cuenta finalizada ya incluye la apuesta, `Confirming` desaparece de la card y My bets vuelve al texto de hoy (`Open · awaiting close` o `Awaiting resolution`), con el mismo `you bet 100 PLOT` y el mismo pozo, sin saltos hacia arriba.

**CA-3 · Lo confirmado no habilita nada.**
Dado el estado de CA-1,
entonces: los botones de opción de todos los mercados siguen deshabilitados y sobre la card sigue la línea `Confirming your bet: 100 PLOT on Yes…` (como hoy); el saldo del header y el saldo que usa la hoja de apuesta siguen siendo el último saldo finalizado (no se descuenta la apuesta hasta que la cuenta finalizada la incluya); no aparece ningún botón de cobro ni texto de cobro para esa apuesta.

**CA-4 · Una confirmada que no finaliza vuelve al estado real y avisa.**
Dado el estado de CA-1,
cuando el servidor informa que la operación terminó en `failed` (o `expired_absent`),
entonces la card deja de mostrar `you bet 100 PLOT` y `Confirming`, el pozo vuelve al valor del feed (`500 PLOT at stake`, `60%` / `40%` en el ejemplo), la línea `Confirming your bet: …` desaparece, aparece el aviso `Your last bet was not placed and your balance was not charged. You can try again.` y los botones de opción se habilitan otra vez.

**CA-5 · El servidor declara `failed` solo cuando la transacción ya no puede entrar.**
Dada una operación gestionada en `submitted` (verificada en `confirmed`) cuya transacción no aparece en `finalized`,
cuando el cliente pide `reconcile`:
- si el blockhash de la transacción ya no es válido en `finalized` y la firma no figura en el historial de la red, la operación pasa a `failed` y la respuesta dice `failed`;
- si el blockhash todavía es válido, o la firma figura en la red, sigue `submitted`;
- si la operación se registró antes de este cambio (sin blockhash guardado), sigue `submitted` como hoy;
- si la transacción aparece en `finalized`, pasa a `confirmed`, o a `failed` si falló on-chain (como hoy).

**CA-6 · El submit consulta la red en paralelo y verifica lo mismo.**
Dado un submit gestionado con firma,
cuando el servidor consulta la transacción,
entonces pide la versión `finalized` y la `confirmed` a la vez, no una después de la otra; responde `confirmed` si existe la finalizada, `submitted` si solo existe la confirmada, y el mismo error que hoy si no existe ninguna o si la transacción no pasa la verificación (otra instrucción, otra wallet, fuera de la ventana de tiempo, error on-chain).

**CA-7 · Sin doble conteo.**
Dado el estado de CA-1,
cuando el feed o la cuenta ya incluyen la apuesta (lectura `confirmed` del pozo, o cuenta Byte en `confirming`, o cuenta finalizada),
entonces la card sigue mostrando `you bet 100 PLOT` y `600 PLOT at stake`, nunca `200 PLOT` ni `700 PLOT at stake`. Si otro viewer apuesta mientras tanto, el pozo nunca muestra más que la suma real de las apuestas.

**CA-8 · Recargar la página mantiene el estado.**
Dado el estado de CA-1,
cuando el viewer recarga la página, la card vuelve a mostrar `you bet 100 PLOT`, `Confirming` y el pozo con la apuesta.
Dada una operación pendiente guardada por la versión anterior de la app (sin los datos nuevos),
cuando se carga la app, se ve como hoy: la línea `Confirming your bet: …` y la card sin la apuesta hasta que finaliza.

**CA-9 · Phantom sigue igual.**
Dado un viewer con Phantom,
cuando apuesta y el servidor responde `submitted`,
entonces la card no muestra `you bet N SYM` ni `Confirming` hasta que la operación finaliza y la cuenta la incluye (como hoy), y la línea `Confirming your bet: …` se ve como hoy.

### Cambios de otros

**CA-10 · Los cambios de mercado llegan en 3 s o menos.**
Dado un viewer con `/app` abierta y visible,
cuando aparece un mercado nuevo, se cierra, se resuelve, o cambia su pozo por la apuesta de otro,
entonces la card refleja el cambio en 3000 ms o menos desde que la red lo confirma (en el test: desde que la fuente del worker de vistas devuelve el cambio), con una sola conexión abierta por pestaña y sin requests extra por cambio.

**CA-11 · Si el canal en vivo falla, la app sigue actualizándose sola.**
Dado un viewer con `/app` abierta,
cuando el canal en vivo no responde, lo rechaza el servidor por cupo (429) o no manda nada en 5 s,
entonces la app sigue mostrando los cambios con como mucho 10 s de atraso (el ritmo de hoy), sin mostrar ningún error.
Cuando la pestaña queda oculta, la app no mantiene el canal ni pregunta; al volver a la pestaña muestra el estado actual de inmediato.

**CA-12 · Los mercados liquidados se siguen mostrando con datos finalizados.**
Dado un mercado que la red ya liquidó (resuelto o cancelado),
entonces el feed lo muestra con datos leídos en `finalized`. Un estado leído antes de `finalized` nunca se guarda como definitivo: si la red lo revierte, el feed muestra la versión correcta en la siguiente lectura. El resultado personal de My bets sigue mostrando `Confirming settlement on-chain` hasta que la cuenta finalizada coincida con el mercado (como hoy).

**CA-13 · El overlay del streamer usa el mismo canal.**
Dado el overlay `/overlay/twitch/<canal>` abierto,
cuando cambia un mercado del canal, el overlay lo muestra en 3 s o menos si el canal en vivo funciona, o en 10 s si cae al polling; con la pestaña oculta no pregunta.

**CA-14 · Menos requests por viewer.**
Dado un viewer con sesión en `/app`,
entonces en los primeros 30 s (reloj virtual) hace menos requests a `/api/**` que hoy (15), y el presupuesto `appSessionApiFirst30s` baja al valor medido.

### Sesión

**CA-15 · La sesión se consulta cada 60 s y ante señales de cambio.**
Dado un viewer con sesión y la app visible,
entonces `GET /api/account/me` se pide al cargar, cada 60 s, al volver a la pestaña si la lectura de 60 s venció mientras estaba oculta (semántica de `poll`), y apenas cualquier request autenticado a `/api/plot/v1/**` responde 401.
Cuando la sesión se cerró en otro dispositivo o venció, el viewer ve `Your session ended. Sign in again.` en 60 s o menos con la app visible, o en su próxima acción si esa acción recibe 401. Un cambio de rol (pasar a streamer) se ve en el mismo plazo. La cota queda documentada en `docs/account-sessions.md`.

### Resolución y anchos

**CA-16 · La resolución sigue igual.**
Dado un mercado resuelto o cancelado con una apuesta del viewer,
entonces My bets sigue separando el resultado del mercado (`Official result: …`, `Won`/`Lost`/`Voided`) del resultado personal (`Your net profit` / `Your net loss` / `No gain or loss` / `Bet refunded · No gain or loss`), con `Your bet`, `Total payout (includes stake)` (o `Total payout (refund)`) y `Net` con unidades y signo (`+`, `−`). Una apuesta que ya finalizó no muestra `Confirming` en esa tarjeta.

**CA-17 · 360 y 320 px.**
Dado el estado de CA-1 a 360 px y a 320 px de ancho,
entonces la card no tiene scroll horizontal, `you bet 100 PLOT` y `Confirming` se leen completos (sin truncar el monto), cada botón de opción mide al menos 44 px de alto, y hay capturas en `test-results/issue/` de la card en `Confirming` y de My bets en `Status` `Confirming your bet`, a cada ancho.

### Medición en devnet

**CA-18 · Script de medición de finalidad.**
Dado el script `npx tsx scripts/measure-finality.ts --rpc <url> [--samples 20]`,
cuando el dueño lo corre,
entonces imprime cuántas firmas del programa PLOT midió y la mediana, p95 y máximo del tiempo entre verlas en `confirmed` y verlas en `finalized`, en ms. Solo lee: no envía transacciones ni usa claves. Sin `--rpc` termina con un mensaje de uso y código distinto de 0.

## Estados vacíos y errores

- Mercado que ya no está en el feed visible: no se agrega nada a ninguna card; la línea `Confirming your last transaction…` sigue como hoy.
- Feed vacío: `Loading markets…` y los estados de lista de hoy, sin cambios.
- Error del canal en vivo: nunca se muestra; la app cae al polling (CA-11).
- Error de lectura de la cuenta: igual que hoy.

## Qué queda afuera

- Phantom (DQ2 → A).
- Descontar o marcar el saldo del header antes de `finalized`, y marcar el pozo como `Confirming` (DQ1 → A).
- Leer la cuenta (posiciones y saldo) en `confirmed`; cambios en cobros, `payOut`, `unclaimed`, verificación de pagos y forma de la respuesta del feed.
- Push de la cuenta o de la sesión, WebSocket, worker de reconcile para PLOT gestionado.
- Poller de la cuenta del header (5/10 s), manager del streamer y polls de compras.
- Correr el script de devnet (lo corre el dueño).
- Tablet y desktop no cambian de layout: el texto nuevo usa el mismo componente.
