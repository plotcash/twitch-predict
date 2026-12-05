---
task: issue-111-byte-incentives
type: spec-funcional
fuente: 03-design-discussion-byte-incentives.md (resuelto 2026-12-05)
---

# Spec funcional · Incentivos de Byte en la UI (issue #111)

## Alcance

En un mercado Byte USDC, quien mira ve el incentivo ("bounty") de cada opción en USDC y puede sumar uno a la **opción respaldable** del mercado. El aporte es una transferencia USDC desde su wallet al escrow de Byte, que el servidor de Plot verifica on-chain y registra en Byte con la key de partner. Al resolver, la tarjeta muestra qué pasó con el incentivo, aparte del resultado personal. En mercados PLOT no aparece nada nuevo.

Términos:
- **Opción respaldable:** la única opción que acepta aportes desde Plot. La elige el streamer al crear el mercado. En los mercados automáticos de LoL es la del logro positivo del streamer. Puede no existir (mercados viejos, predicciones nativas de Twitch).
- **Aporte habilitado:** el operador puso `PLOT_BYTE_INCENTIVES=1` en API y worker. Por defecto está apagado.
- **Ventana:** mínimo, máximo y plazo que Byte informa para un aporte en una opción (`incentive-quote`).
- Montos: siempre `N USDC`, con cifras de Space Grotesk tabular, formateados con `formatAssetAmount` (6 decimales, sin ceros de más).

## Textos (UI en inglés)

| Clave | Texto exacto |
|---|---|
| T-bar-label | `☀ {option} bounty` (icono Sun + texto) |
| T-bar-amount | `{N} USDC` |
| T-bar-note | `Paid out by {payer} if {option} wins · refunded otherwise` |
| T-bar-note-empty | `Be the first · paid out by {payer} if {option} wins · refunded otherwise` |
| T-add | botón `Add`, `aria-label="Add USDC bounty to {option}"` |
| T-sheet-title | `Add bounty` |
| T-sheet-limits | `Min {min} USDC · Max {max} USDC` |
| T-sheet-win | `If {option} wins` → `{payer} pays out {total} USDC` (total = vigente + aporte) |
| T-sheet-else | `Otherwise` → `Refunded to your wallet` |
| T-sheet-notbet | `Not a bet: you don’t win anything.` |
| T-confirm | `Add {N} USDC` |
| T-min | `Minimum bounty is {min} USDC.` |
| T-max | `Maximum bounty is {max} USDC.` |
| T-balance | `You don’t have enough USDC.` |
| T-closed | `Bounties are closed for this market.` |
| T-unavailable | `Byte is unavailable. Nothing was charged.` |
| T-not-backable | `This option does not take bounties.` |
| T-paused | `Bounties are paused. Nothing was charged.` |
| T-progress | `Adding your bounty: {N} USDC on {option}…` |
| T-added | `Bounty added: {N} USDC on {option}.` |
| T-registering | `Registering your bounty with Byte…` |
| T-rejected | `Byte did not record this bounty. We're getting your {N} USDC back; no action needed.` |
| T-pending-op | `Your last bounty is still confirming. Try again in a moment.` |
| T-res-paid | `{N} USDC paid out by {payer}` |
| T-res-lost | `Not paid · {option} lost · {N} USDC refunded to backers` |
| T-res-void | `{N} USDC refunded to backers · market voided` |
| T-res-backers | fila `Backers` → `{n}` |
| T-composer-legend | `Bounty option` |
| T-composer-help | `Viewers can add a USDC bounty to this option. Pick the outcome you're playing for.` |

`{payer}` = `market.venue.by` (hoy `Byte`). `{option}` = etiqueta de la opción.

## Criterios de aceptación

### Opción respaldable

**CA-1 · El streamer elige la opción respaldable al crear un mercado.**
- Dado un streamer en el composer de mercados (`/app`, gestión del canal),
- Cuando completa pregunta y dos opciones,
- Entonces ve el grupo `Bounty option` con dos radios (texto de cada opción, o `Option 1`/`Option 2` si están vacías), la 1 preseleccionada, cada uno con área táctil ≥ 44 × 44 px, y la ayuda T-composer-help.
- Cuando elige la opción 2 y publica, entonces el mercado queda con la opción 2 como respaldable.
- Si publica sin tocar el grupo, queda la opción 1.

**CA-2 · Los mercados automáticos de LoL derivan la opción respaldable.**
- Dado que el worker LoL crea sus mercados,
- Entonces la respaldable es `Win` en "win their next game", `Over X` en kills y assists, y `Under X` en deaths.

**CA-3 · Un mercado sin opción respaldable no ofrece Add.**
- Dado un mercado Byte creado antes de este cambio, o una predicción nativa de Twitch, sin opción respaldable,
- Entonces la tarjeta muestra los montos que informe Byte (opciones con monto > 0) y ningún botón Add.
- Y si alguien llama a la API para preparar un aporte en ese mercado o en una opción que no es la respaldable, la API responde 422 con T-not-backable y no prepara nada.

**CA-4 · La migración convive con el código anterior.**
- Dado el código anterior corriendo contra la base migrada,
- Entonces crea, lista, resuelve y paga mercados igual que antes (la columna nueva queda `NULL` en lo que él crea).
- Y los mercados LoL abiertos que ya existían quedan con su opción respaldable según CA-2.

### Lectura

**CA-5 · Un mercado PLOT no muestra incentivos.**
- Dado un mercado PLOT en el feed,
- Entonces la tarjeta no tiene bloque de bounty ni Add, y el mercado llega a la UI con `incentives: null`.
- Y las rutas de incentivos sobre el proveedor PLOT responden 404 `incentives_unavailable`.

**CA-6 · Un mercado Byte muestra el incentivo real de cada opción.**
- Dado un mercado Byte abierto en el que Byte informa totales de incentivo por opción,
- Entonces la tarjeta muestra, debajo de la barra del pozo y antes de las opciones, un bloque por cada opción con monto > 0 y, si el aporte está habilitado, también para la opción respaldable aunque su monto sea 0.
- Cada bloque tiene T-bar-label, T-bar-amount y T-bar-note (o T-bar-note-empty con monto 0), sin barra de meta.
- Si Byte informa quiénes aportaron, el número de backers coincide con los aportes de esa opción. Si no, no se muestra una cantidad.

**CA-7 · Sin datos de Byte no se inventa un 0.**
- Dado que Byte no manda totales, o los manda con otra cantidad de opciones o mal formados,
- Entonces la tarjeta no muestra bloques de bounty y el mercado sigue visible y apostable como antes.

**CA-8 · Add solo aparece cuando se puede usar.**
- Dado un mercado Byte con opción respaldable,
- Entonces hay un único botón Add (T-add, ≥ 44 × 44 px, contorno de acento con texto, no solo color) en el bloque de la opción respaldable, y solo si: el aporte está habilitado, el mercado está abierto (no cerrado, no pasado de su cierre), el usuario tiene sesión con wallet que puede firmar y no hay otra operación suya en curso.
- Con el aporte apagado, el mercado cerrado o sin sesión, el bloque se ve igual pero sin Add.
- La vista de streamer (overlay) nunca muestra Add.

### Aporte

**CA-9 · El sheet muestra la ventana de Byte y el saldo.**
- Dado un mercado Byte abierto con Add,
- Cuando el usuario toca Add,
- Entonces se abre el sheet T-sheet-title con: pregunta del mercado, opción respaldada, T-sheet-limits, campo de monto en USDC con su saldo USDC, montos rápidos 5/10/25 que caen dentro de `[min, max]`, T-sheet-win, T-sheet-else, T-sheet-notbet y un único botón principal T-confirm abajo.
- Mientras la ventana carga, el botón está deshabilitado y dice que carga. El sheet no cobra nada al abrirse.

**CA-10 · El sheet valida el monto antes de firmar.**
- Cuando el monto está debajo del mínimo, arriba del máximo o arriba del saldo, el sheet muestra T-min, T-max o T-balance como alerta (`role="alert"`), y confirmar no prepara ni firma nada.
- Sin saldo suficiente no se ofrece recarga.

**CA-11 · Aportar con la wallet gestionada.**
- Dado un usuario con wallet gestionada (Crossmint) y saldo suficiente,
- Cuando confirma un monto válido,
- Entonces el sheet se cierra, la tarjeta muestra T-progress, la wallet firma una única transferencia USDC exacta al escrow de Byte, y al terminar la tarjeta muestra T-added (`role="status"`).
- Y en la próxima lectura del feed (≤ 10 s) el monto del bloque incluye el aporte, si Byte ya lo registró.

**CA-12 · Aportar con Phantom (wallet inyectada).**
- Dado un usuario logueado con Phantom en un navegador con la extensión o dentro de Phantom,
- Cuando confirma,
- Entonces Phantom firma la misma transferencia exacta y el servidor la difunde. El resultado se ve igual que en CA-11.
- En móvil sin wallet inyectada no hay Add con Phantom (igual que la apuesta Byte: el aviso existente lleva a abrir Plot dentro de Phantom).

**CA-13 · Una transferencia distinta de la pedida nunca se firma.**
- Dado que el servidor devuelve una instrucción que difiere del aporte pedido (otro programa, otra cuenta destino, otro mint, otro monto o decimales, o la cuenta origen de otra wallet),
- Entonces el cliente no la manda a firmar y muestra `Could not prepare your bounty. Nothing was charged.`

**CA-14 · El servidor valida sesión, wallet, mercado y ventana.**
- Preparar un aporte responde:
  - 401 sin sesión válida;
  - 403 `Wallet not verified` sin wallet, `Wallet no longer linked` si la wallet ya no es del usuario, `Wallet mismatch` si el cuerpo trae otra wallet;
  - 403 `Streamer accounts cannot add bounties` para cuentas de streamer;
  - 409 `market_closed` (`This market is closed.`) si el mercado no está abierto en Plot o en Byte, o cierra en ≤ 15 s;
  - 409 `incentives_closed` (T-closed) si Byte dice que la ventana está cerrada o el plazo de Byte vence en menos de 2 min 15 s;
  - 422 `not_backable` (T-not-backable) si la opción no es la respaldable;
  - 422 `below_min` (T-min) o `above_max` (T-max) fuera de la ventana;
  - 503 `incentives_paused` (T-paused) si Byte informa otro escrow que el fijado en Plot o el escrow no tiene cuenta USDC;
  - 503 `byte_unavailable` (T-unavailable) si Byte no responde.
- En todos esos casos no se crea ninguna intención ni se cobra nada.

**CA-15 · Doble toque y reintento no cobran dos veces.**
- Cuando el usuario toca Confirm dos veces seguidas, se prepara una sola intención y se firma una sola transferencia.
- Cuando el cliente repite el pedido con la misma `Idempotency-Key` y el mismo cuerpo, recibe la misma intención. Con la misma clave y otro cuerpo, 409 y nada nuevo.
- Cuando el cliente reenvía la misma firma (respuesta perdida, recarga de la página), el servidor no registra el aporte dos veces en Byte.
- Una firma ya usada por otra intención se rechaza.

**CA-16 · El servidor solo acepta la transferencia verificada on-chain.**
- Dado una firma enviada para una intención de aporte,
- Entonces el servidor la acepta solo si la transacción está confirmada, la firmó la wallet del usuario (directo o por CPI de Swig), corre exactamente un `transferChecked` del programa SPL Token con el mint USDC, origen = ATA USDC de la wallet, destino = ATA USDC del escrow de Byte, monto y 6 decimales exactos, y cayó dentro de la vida de la intención (2 min). Si no, responde error y no registra nada en Byte.

**CA-17 · Registro en Byte y sus fallas.**
- Dado un aporte verificado,
- Cuando Byte acepta el registro, el aporte queda registrado y la tarjeta muestra T-added.
- Cuando Byte no responde o responde 5xx, el aporte queda pendiente, la tarjeta muestra T-registering, y el worker reintenta con la misma firma hasta 10 veces, cada vez más espaciado.
- Cuando Byte rechaza (4xx) o se agotan los 10 intentos, el aporte queda rechazado, la tarjeta muestra T-rejected y el operador recibe una alerta (log `byte_incentive_rejected` con broadcaster, prediction, `pm_…` e id de intención; nunca la key ni el cuerpo de Byte). El usuario no tiene que hacer nada.

**CA-18 · Mercado que cierra durante el aporte.**
- Dado el sheet abierto,
- Cuando el mercado cierra o vence la ventana antes de confirmar, entonces confirmar muestra T-closed y no firma nada. El Add desaparece en la próxima lectura del feed.
- Cuando Byte no responde al abrir el sheet o al confirmar, muestra T-unavailable y no firma nada.

### Resultado

**CA-19 · Resultado del incentivo en un mercado resuelto.**
- Dado un mercado Byte resuelto con incentivo > 0 en alguna opción,
- Entonces la tarjeta de resolución (My bets) y la tarjeta de mercado (donde se liste resuelto, p. ej. el overlay) muestran, por cada opción con monto > 0, un bloque con T-bar-label y: T-res-paid si esa opción ganó, T-res-lost si perdió; más T-res-backers si Byte informa backers.
- El bloque usa icono + texto (no solo color) y está separado del bloque personal (`Your result`): sus montos nunca entran en la apuesta, el cobro total ni la ganancia o pérdida neta.

**CA-20 · Resultado del incentivo en un mercado anulado.**
- Dado un mercado Byte anulado con incentivo > 0,
- Entonces las mismas tarjetas muestran T-res-void por cada opción con monto > 0, aparte del reembolso personal de la apuesta.

### Móvil y accesibilidad

**CA-21 · 360 y 320 px.**
- Dado un ancho de 360 × 800 y de 320 × 740 con `prefers-reduced-motion: reduce`,
- Entonces la tarjeta con bounty, el sheet, los mensajes de estado y las tarjetas de resolución no tienen scroll horizontal, todo botón visible mide ≥ 44 px de alto, el botón principal del sheet queda abajo, dentro del área segura (`env(safe-area-inset-bottom)`), y el campo de monto sigue visible con el teclado abierto.
- Nada depende de hover: Add, radios y Confirm funcionan con toque y teclado.

### Autenticación, operador y evidencia

**CA-22 · Autenticación del aporte documentada.**
- `docs/deployment/byte-usdc.md` tiene una sección "Bounties" que dice: quién firma (la wallet del usuario: gestionada o Phantom), en qué moneda (USDC devnet, mint `4zMMC9…`), a dónde va (ATA USDC del escrow `BUKuDvwaLNjBSe9QhXEYvedBz9NBucvkFVwQ2GJX7cQQ`), cómo se registra (servidor, key de partner, `POST /api/partner/markets/{pm}/incentives {option, tx}`), la variable `PLOT_BYTE_INCENTIVES` (API y worker), cómo se habilita y se apaga, y qué hacer ante una alerta `byte_incentive_rejected`.
- `DESIGN.md` §6 describe el bloque real (sin `IncentiveGoal` ni "(optimistic)") y los textos neutrales.

**CA-23 · Evidencia devnet (paso del operador).**
- La sesión de desarrollo no tiene la key de partner ni fondos, así que este criterio lo cierra el operador.
- Dado el script `scripts/byte-devnet-evidence.ts --incentive` con `PLOT_BYTE_API_KEY`, RPC y wallet de prueba,
- Cuando el operador lo corre en devnet,
- Entonces escribe `.humanlayer/tasks/issue-111-byte-incentives/08-evidencia-devnet.md` con: mercado USDC creado, `incentiveTotals` y `incentive-quote` antes, firma del `transferChecked` al escrow, respuesta de la ruta partner (solo el status: no se guardan cuerpos de Byte, 05 §6), `incentiveTotals` después (incluye el aporte), el reenvío de la misma firma (no duplica), y el destino de los fondos al resolver o anular.
- El script nunca imprime ni escribe la key, y aborta si el génesis no es devnet.

## Estados vacíos y errores (resumen)

| Situación | Qué ve el usuario |
|---|---|
| Mercado PLOT | Nada nuevo |
| Byte sin totales / datos malos | Sin bloque de bounty; el mercado sigue normal |
| Opción respaldable con 0 y aporte habilitado | Bloque con `0 USDC` y T-bar-note-empty + Add |
| Opción respaldable con 0 y aporte apagado | Sin bloque |
| Sin opción respaldable | Bloques solo para montos > 0, sin Add |
| Byte caído al abrir el sheet o confirmar | T-unavailable; nada cobrado |
| Ventana cerrada | T-closed; nada cobrado |
| Aporte pendiente de registro | T-registering |
| Aporte rechazado por Byte | T-rejected |
| Otro aporte propio sin confirmar | T-pending-op al intentar uno nuevo |

## Fuera de alcance

- Interpretar `cutoff`/`ratio` de la config de Byte.
- Apuesta e incentivo en una sola transacción (`sponsor-bet` con `incentive`).
- Recarga con tarjeta para un aporte.
- Historial personal de aportes y seguimiento on-chain de la devolución desde el escrow; mostrar en Active mercados resueltos a quien solo aportó.
- Reenviar el incentivo al streamer o nombrar al destinatario.
- Elegir o cambiar la opción respaldable después de crear el mercado; respaldar la otra opción desde Plot.
- Metas (`goal`), la vista `management` del streamer con datos reales y la extensión de navegador.
- Firmar con Phantom por deep link.
- Cambiar variables de producción o habilitar el aporte (`PLOT_BYTE_INCENTIVES`): lo decide el usuario tras la evidencia.
- Cambiar la creación, apuesta o liquidación del adapter Byte.
