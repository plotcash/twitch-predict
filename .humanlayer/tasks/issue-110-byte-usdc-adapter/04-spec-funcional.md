---
task: issue-110-byte-usdc-adapter
type: spec-funcional
inputs: ticket.md, 02-research-byte-usdc-adapter.md (incl. §9), 03-design-discussion-byte-usdc-adapter.md (Q1–Q6 resueltas)
---

# Spec funcional · Adapter Byte USDC (issue #110)

Precedencia: design discussion > research > ticket. La UI de la app está en inglés (DESIGN.md §9); los textos entre comillas son los literales a mostrar.

## 1. Alcance

Con `PLOT_MARKET_PROVIDER=byte-usdc-devnet` y una key de partner de Byte, todo mercado nuevo (manual del streamer, predicción de Twitch que el streamer registra, LoL automático) se crea en Byte en USDC (devnet) y se apuesta, resuelve, anula y paga sobre el programa de Byte. Sin esa variable todo sigue igual que hoy (PLOT). Los mercados PLOT existentes siguen con su proveedor.

Actores: espectador con wallet gestionada (Crossmint/Swig, Google o email), espectador con Phantom, streamer, operador (corre scripts con la key), worker.

## 2. Comportamiento observable

### 2.1 Selección del proveedor
- Sin `PLOT_MARKET_PROVIDER`, o con `solana-devnet`, los mercados nuevos son PLOT. Si además hay key de Byte, los mercados Byte ya creados se siguen leyendo, resolviendo y pagando.
- Con `byte-usdc-devnet`, el arranque exige la key (`PLOT_BYTE_API_KEY` o, si falta, `BYTE_API_KEY`) y red devnet. Si falta algo, el proceso no arranca y lo dice sin mostrar la key.
- Compra de puntos PLOT, `/config`, `/packages` y la cuenta por defecto siguen siendo PLOT.

### 2.2 Creación en Byte
- Después de registrarse en Plot, el worker o el avance inmediato crean el mercado en Byte con: el título del mercado, las 2 etiquetas en orden, la ventana hasta el cierre y la moneda `usdc`. El ID `pm_…` queda guardado en el mercado.
- Antes de asociar el `pm_…`, Plot comprueba que la moneda sea USDC, que las opciones sean las enviadas y que la cuenta del mercado pertenezca al programa de Byte con su cuenta de tokens en USDC. Si algo no coincide, no lo asocia, alerta al operador y no reintenta.
- Mientras no haya `pm_…`, el mercado se ve en el feed sin botones de apuesta (igual que hoy un mercado PLOT sin confirmar).
- Si la respuesta es ambigua (timeout, 5xx, conexión cortada), no se reenvía nunca sola. Queda marcada, se alerta al operador y, si nadie la resuelve, el mercado termina como "nunca creado" al pasar su cierre más 60 s.
- Un rechazo definitivo de Byte (4xx) no es ambiguo: se reintenta a los 120 s mientras el mercado siga abierto.
- El operador resuelve una ambigüedad con un script: asocia un `pm_…` que verificó (Plot valida USDC, mismas opciones y que no esté asociado a otro mercado) o declara que no existe, lo que habilita un único reenvío.

### 2.3 Apuesta en USDC
- Una tarjeta de mercado Byte muestra montos en USDC (con 6 decimales como máximo, sin ceros finales). Los mercados PLOT siguen en PLOT, incluso en la misma lista.
- El sheet de apuesta de un mercado Byte muestra:
  - "USDC to bet" (campo de monto) y el saldo USDC.
  - "Limits": `Min {min} · max {max} USDC per bet`, con los valores que publica Byte.
  - "Closes": hora local de cierre.
  - "Network fee": `Paid in SOL · Plot adds the SOL if your wallet has none`.
  - Una nota en lugar del estimado: `Byte sets the payout from the final pool and when you bet. You see it after the result.`
  - No muestra cobro estimado ni porcentaje de comisión.
- Validaciones en el sheet: por debajo del mínimo (`Minimum bet is {min} USDC.`), por encima del máximo (`Maximum bet is {max} USDC.`), por encima de lo que le queda al pozo (`This market can take up to {left} USDC more.`). El botón queda deshabilitado y el mensaje se anuncia con `role="alert"`.
- Una vez confirmada la apuesta, la wallet firma una única instrucción de Byte que el servidor armó. Tanto el navegador (antes de firmar) como el servidor (al recibir la firma, ya en cadena) la comparan con lo pedido. Si no coincide, no se firma y se muestra `Could not prepare your bet. Nothing was charged.`
- Se muestra como apostado recién cuando el servidor verificó la transacción en cadena. Mientras tanto se ve `Confirming your bet: {amount} USDC on {option}…`.
- Un espectador apuesta a una sola opción por mercado; puede sumar apuestas a esa misma opción.
- Con wallet gestionada funciona en el navegador del móvil. Con Phantom funciona si la wallet está inyectada (escritorio o navegador interno de Phantom). En móvil sin wallet inyectada se muestra el aviso existente `To bet with this wallet, open Plot inside Phantom.` con "Open in Phantom". No hay firma de transacciones por deep link.
- Al pasar a `locked` (cierre en Twitch o pasado el cierre), Plot deja de ofrecer y de preparar apuestas, aunque la ventana en cadena de Byte siga abierta hasta su `closeMs`.
- Errores visibles: Byte no disponible (`Byte is not available right now. Nothing was charged.`), mercado cerrado (`This market is closed.`), apuesta pausada porque la config de Byte no coincide con la fijada (`Byte bets are paused.`), apuesta no aterrizada (mensaje existente `Your last bet was not placed and your balance was not charged. You can try again.`).

### 2.4 Recarga con Crossmint (FIAT → USDC)
- Solo con wallet gestionada. Si el monto supera el saldo USDC, el botón principal del sheet pasa a `Add {missing} USDC by card`, donde `{missing}` es una estimación que calcula el navegador. El servidor calcula el faltante real, con un mínimo de 1 USDC.
- Al tocarlo se prepara la apuesta y se pide la orden de recarga para esa intención. Se abre el sheet "Pay by card" con el checkout de Crossmint y el texto `You need {amountUsdc} more USDC for this bet. Crossmint charges your card (fees included) and sends the USDC to your Plot wallet on Solana Devnet.`
- Mientras espera se ve `Waiting for your USDC…`. Plot consulta el saldo cada 4 s durante 30 min como máximo. Cuando alcanza, el sheet muestra `Your USDC arrived.` y un botón `Confirm bet {amount} USDC`. La apuesta se vuelve a preparar y validar antes de firmar.
- Si el mercado cerró durante la recarga: `This market closed before your USDC arrived. The USDC stays in your wallet.` Ese mismo texto aparece si el pedido de recarga devuelve `market closed`.
- Si el saldo ya alcanzaba (el servidor responde `enough_usdc`), se pasa directo a confirmar.
- Un doble toque abre una sola orden: el servidor devuelve la misma por intención y el botón queda ocupado mientras pide.
- Si pasan 30 min sin acreditarse: `Your USDC has not arrived yet. When it does, place the bet again.`
- Phantom no ofrece recarga: muestra `Exceeds your balance of {balance} USDC.`

### 2.5 Resolución, anulación y entrega de fondos
- Resolución: cuando el streamer resuelve (o Twitch lo informa) y pasó el cierre, Plot registra el ganador en Byte. Anulación: cancelación del streamer o de Twitch, mercado vacío al cierre, apuestas de un solo lado o timeout.
- En "My bets" el resultado del mercado se distingue del resultado personal:
  - Resultado: cada opción con texto e icono (`Won` ✓ / `Lost` ✕ / `Voided` –) y `Official result: {winner}`.
  - Personal: "Your bet" `{stake} USDC`, "Total payout (includes stake)" o "Total payout (refund)" `{payout} USDC`, "Net" `+{x} USDC` / `−{x} USDC` (U+2212), con texto además del color.
  - Fila de comisiones: `Fees` = `Included by Byte in the payout` (no se calculan comisiones de Plot).
- Estados de entrega, con texto e icono, nunca solo color:

| Estado | Personal | Recibo | Línea de entrega |
|---|---|---|---|
| Ganó, sin pago observado | "Payout pending" + `Byte sends it to your wallet automatically.` | Total payout y Net: `Pending` | — |
| Ganó, pagado | Net con signo | montos observados en cadena | ✓ `Paid to your wallet` |
| Perdió | `Your net loss` | Total payout `0 USDC`, Net `−{stake} USDC` | — |
| Anulado, sin devolución observada | `Bet refunded · No gain or loss` | Total payout (refund) `{stake} USDC` | `Sending your refund to your wallet…` |
| Anulado, devuelto | ídem | ídem | ✓ `Refunded to your wallet` |

- Byte paga solo segundos después de resolver o anular. Si 10 min después de la liquidación quedan apuestas hechas desde Plot sin cobrar, el worker ejecuta el cobro con la wallet sponsor de Plot como pagador de la comisión. Los fondos van siempre a la wallet del apostador. No hay botón de cobro.

### 2.6 Escenario mixto
- Con una posición PLOT abierta, cambiar el proveedor por defecto a Byte no la afecta: se sigue leyendo, resolviendo y cobrando con PLOT y aparece en "My bets" en PLOT, junto a las posiciones USDC.

### 2.7 Evidencia devnet y producción
- Un script de operador corre el recorrido completo en devnet y genera `08-evidencia-devnet.md`. No corre en CI ni en esta máquina (no hay key). **La evidencia real queda pendiente del operador.**
- `BYTE_MARKETS.md` y `docs/deployment/byte-usdc.md` documentan variables, habilitación, rollback y checklist de evidencia. El valor por defecto queda en `solana-devnet`. El cambio en producción lo hace el operador con el OK explícito del usuario, después de revisar la evidencia.

## 3. Criterios de aceptación

**CA-1 · Default sin cambios.** Dado un entorno sin `PLOT_MARKET_PROVIDER`, cuando arranca la API o el worker, entonces el proveedor por defecto es `solana-devnet`, los mercados nuevos se registran con `provider_id='solana-devnet'` y `/api/plot/v1/config` devuelve la config PLOT.

**CA-2 · Selección de Byte por entorno.** Dado `PLOT_MARKET_PROVIDER=byte-usdc-devnet` con key y red devnet, cuando arranca, entonces el proveedor por defecto es `byte-usdc-devnet` y `solana-devnet` sigue registrado. Dado el mismo valor sin key, o con red distinta de devnet, entonces el arranque falla con un mensaje que no contiene la key. Dado un valor desconocido, entonces falla con `Unknown PLOT_MARKET_PROVIDER`. Dado el default PLOT con key, entonces Byte queda registrado como proveedor adicional.

**CA-3 · Mercado manual en Byte.** Dado Byte por defecto y un streamer que crea un mercado de 2 opciones, cuando el avance o el worker lo procesan, entonces se envía `POST /api/partner/markets` con `currency:"usdc"`, título, las 2 etiquetas en orden y `windowSecs` entre 60 y 604800, con `Authorization: Bearer <key>`, y el `pm_…` queda en `provider_market_id`.

**CA-4 · Mercado automático en Byte.** Dado Byte por defecto, cuando un streamer registra una predicción de Twitch (`POST /api/plot/v1/markets`) o el worker crea un mercado LoL, entonces el mercado se registra con `provider_id='byte-usdc-devnet'` y se crea en Byte como en CA-3.

**CA-5 · Verificación de la creación.** Dada una respuesta de creación cuya moneda no es USDC, cuyas opciones difieren o cuya cuenta de mercado no es del programa de Byte con cuenta de tokens USDC, cuando se procesa, entonces no se escribe `provider_market_id`, se emite una alerta sin la key, no se reenvía y el mercado no ofrece apuestas.

**CA-6 · Creación ambigua.** Dado un timeout, 5xx o corte de conexión al crear, cuando el reconciliador vuelve a pasar (también después de 120 s), entonces no se envía un segundo `POST`, se emite una alerta y el mercado no ofrece apuestas. Al superar su cierre más 60 s queda liquidado como `never_created`.

**CA-7 · Resolución de la ambigüedad por el operador.** Dada una creación ambigua, cuando el operador asocia un `pm_…`, entonces solo se acepta si es USDC, con las mismas opciones, y no está asociado a otro mercado. En ese caso queda guardado y el mercado sigue su ciclo; si no, se rechaza con el motivo. Cuando el operador declara que no existe, entonces el reconciliador hace un único reenvío.

**CA-8 · Rechazo definitivo.** Dado un 4xx de Byte al crear, cuando pasan 120 s y el mercado sigue abierto, entonces se reintenta la creación. Nunca hay dos `POST` dentro de esa ventana.

**CA-9 · Instrucción de apuesta exacta.** Dado un mercado Byte abierto con `pm_…`, cuando un espectador prepara una apuesta, entonces el servidor devuelve una única instrucción `PlaceBetToken` con:
- programa `24Vpfc…`, discriminador `9f8dd94084a55f84` y data de 33 B (opción, monto, nonce = `sequence`, minWeight);
- 9 cuentas en orden: market, mint `4zMMC9…`, ATA del market, ATA del apostador, PDA `["bet",market,bettor,nonce_le]`, bettor firmante, payer firmante (la misma wallet), Tokenkeg y System.

La intención queda persistida. Toda alteración se rechaza: otra opción ya elegida en el mercado, nonce ya usado, cuenta `bet` existente, mercado cerrado o a menos de 15 s del cierre, cuenta de streamer, wallet no vinculada.

**CA-10 · Topes desde la config de Byte.** Dada la config pública de Byte con `usdcMaxBet`/`usdcMaxPool`, cuando el monto es menor que 0,1 USDC, mayor que `usdcMaxBet` o supera lo que le queda al pozo, entonces la preparación se rechaza con el código correspondiente y el sheet muestra el mensaje antes de enviar. Dada una config ilegible, o con programa, mint, token program o decimales distintos de los fijados, entonces toda apuesta y toda creación se rechazan (`Byte bets are paused.`).

**CA-11 · Validación en el cliente antes de firmar.** Dada una instrucción preparada con cualquier diferencia (programa, mint, token program, orden de cuentas, PDA, ATA, cuenta de mercado distinta de la publicada, opción, monto, nonce, firmantes extra), cuando el navegador la recibe, entonces no la pasa a la wallet, la operación no queda pendiente y se muestra `Could not prepare your bet. Nothing was charged.`

**CA-12 · Verificación en cadena.** Dada una firma enviada, cuando el servidor la verifica, entonces exige una transacción sin error dentro de la ventana de la intención con exactamente esa instrucción (top-level o dentro de una ejecución Swig). Si no, la apuesta no cuenta y el saldo mostrado no cambia.

**CA-13 · Apuesta con wallet gestionada a 360 y 320 px.** Dada una sesión gestionada con saldo suficiente y un mercado Byte abierto, cuando el espectador elige una opción a 360 px (y a 320 px), entonces el sheet muestra USDC, límites, cierre, comisión de red y la nota sin estimado. Además:
- no hay scroll horizontal y los botones miden al menos 44 px;
- al confirmar, la wallet recibe una única instrucción validada;
- la tarjeta muestra la posición en USDC tras la verificación.

**CA-14 · Phantom inyectado.** Dada una sesión Phantom con wallet inyectada, cuando apuesta en un mercado Byte, entonces firma con Phantom una transacción con la instrucción validada y la wallet como pagadora. El servidor comprueba que los bytes firmados contengan solo esa instrucción, la difunde y la verifica como en CA-12.

**CA-15 · Phantom en móvil sin wallet inyectada.** Dada una sesión Phantom en el navegador del móvil sin wallet inyectada, cuando ve un mercado Byte, entonces no puede apostar y ve `To bet with this wallet, open Plot inside Phantom.` con "Open in Phantom" (44 px). La falta de firma por deep link está documentada en `BYTE_MARKETS.md`.

**CA-16 · Resolución.** Dado un mercado Byte resuelto en Plot y pasado su `closeMs`, cuando el reconciliador avanza, entonces envía `/resolve` con el índice ganador una sola vez. Cuando Byte informa `resolved`, el mercado queda liquidado y su resultado se muestra aparte de la entrega de fondos (CA-18). Si Byte devuelve 409 por otro ganador, se alerta y no se reintenta con otro valor.

**CA-17 · Anulación.** Dado un mercado Byte cancelado en Twitch o por el streamer, vacío al cierre, con apuestas de un solo lado al cerrar o pasado el timeout, cuando el reconciliador avanza, entonces envía `/invalidate` con un motivo una sola vez. Cuando Byte informa `invalid`, el mercado queda `canceled`.

**CA-18 · Estados de entrega en "My bets" a 360 y 320 px.** Dadas posiciones USDC ganada sin pago observado, ganada pagada, perdida, anulada sin devolución y anulada devuelta, cuando se abre "My bets", entonces cada tarjeta muestra lo que indica la tabla de §2.5:
- resultado del mercado con texto e icono;
- apuesta, cobro total y neto con `USDC`;
- el estado de entrega;
- sin scroll horizontal.

Pagado y devuelto se infieren de la cuenta `bet` cerrada y del monto recibido en la cuenta de tokens del apostador.

**CA-19 · Cobro de respaldo.** Dado un mercado Byte liquidado hace 10 min o más, con cuentas `bet` de apuestas de Plot todavía abiertas, cuando corre el worker de pagos, entonces envía `ClaimToken` (precedido por `CreateIdempotent` del ATA si falta) con la wallet sponsor de Plot como pagadora de la comisión y los fondos hacia el apostador, y devuelve cuántas quedan. Antes de los 10 min no envía nada y devuelve las pendientes. Sin pendientes devuelve 0.

**CA-20 · Bloqueo sin operación remota.** Dado un mercado Byte que pasa a `locked` en Plot, cuando el reconciliador avanza, entonces `lock` no llama a Byte. Además, el feed deja de ofrecer apuestas y el servidor rechaza preparar una (`This market is closed.`).

**CA-21 · Recarga por intención.** Dada una sesión gestionada con saldo USDC menor que el monto, cuando toca `Add {missing} USDC by card`, entonces:
- se prepara la intención y se pide `/markets/:b/:p/actions/:intentId/onramp`;
- se abre el checkout con el faltante que calculó el servidor;
- al acreditarse el saldo se ve `Your USDC arrived.`;
- `Confirm bet {amount} USDC` prepara de nuevo, valida y firma.

**CA-22 · Bordes de la recarga.** Dado un doble toque en la recarga, entonces hay una sola orden. Dado el cierre del mercado durante la espera, entonces no se prepara ni se firma la apuesta y se muestra el texto de §2.4. Dado `enough_usdc`, entonces pasa directo a confirmar. Dada una intención ajena, vencida, de otro mercado o de otro programa, entonces el servidor rechaza la recarga (404/409/422). Dada una sesión Phantom, entonces no se ofrece recarga.

**CA-23 · Escenario mixto.** Dada una posición PLOT abierta en un mercado `solana-devnet`, cuando el proveedor por defecto pasa a Byte, entonces los mercados nuevos son Byte y el mercado PLOT se sigue resolviendo y pagando con el lifecycle PLOT. Las dos posiciones se ven en "My bets", cada una con su unidad.

**CA-24 · Transporte Byte de prueba y suite.** Dado el transporte de prueba, cuando recibe una transacción con firma Ed25519 inválida, otro programa, PDA `bet` o ATA mal derivados, otro mint o token program, o un monto fuera de los topes, entonces la rechaza. Además pasan `npm run check` y `bash scripts/with-postgres.sh npx playwright test`.

**CA-25 · Evidencia devnet (script de operador).** Dado el script de evidencia con un transporte falso, cuando el génesis no es devnet o la config no coincide con la fijada, entonces aborta antes de cualquier `POST`. Si todo coincide, el reporte incluye firmas, saldos USDC y SOL antes y después y comisiones de dos recorridos: FIAT → USDC → apuesta → resolución → pago a la misma wallet, y anulación con devolución. También incluye el reintento de creación y los topes. La key no aparece en la salida. **La evidencia real queda pendiente del operador.**

**CA-26 · Configuración de producción.** Dado el repo, entonces:
- `.env.example` mantiene `PLOT_MARKET_PROVIDER=solana-devnet` y documenta `byte-usdc-devnet` y la key comentados, sin valores;
- `BYTE_MARKETS.md` describe la integración USDC (no la SOL retirada);
- `docs/deployment/byte-usdc.md` incluye variables, pasos de habilitación con OK del usuario, rollback y el checklist de evidencia.

**CA-27 · Secretos.** Dada cualquier respuesta HTTP de Plot, error, log o bundle web, entonces no contiene la key ni cuerpos de error de Byte. Los errores de Byte se traducen a mensajes propios.

**CA-28 · Fallo de Byte aislado.** Dado Byte caído o lento (timeout de 20 s), cuando se piden `/markets` o la cuenta, o corre el worker, entonces:
- los mercados PLOT funcionan;
- los mercados Byte se listan sin datos de cadena ni apuestas;
- las acciones sobre ellos responden 503;
- el worker sigue con los demás mercados.

Un mercado cuyo proveedor no está registrado se lista sin datos de cadena en lugar de romper `/markets`.

## 4. Trazabilidad ticket → CA

| Criterio del ticket | CA |
|---|---|
| Adapter registrado; `PLOT_MARKET_PROVIDER` lo selecciona; default configurable | CA-1, CA-2, CA-28 |
| Automático y manual llaman a la API partner con USDC; `pm_…` guardado | CA-3, CA-4, CA-5 |
| Creación idempotente; ambigua se concilia antes de reenviar | CA-6, CA-7, CA-8 |
| Validación previa a firmar; topes desde la config | CA-9, CA-10, CA-11, CA-12 |
| Wallet gestionada y Phantom por deep link (o documentado) | CA-13, CA-14, CA-15 |
| Resolución y anulación con evidencia; resultado vs entrega; pago automático o manual | CA-16, CA-17, CA-18, CA-19, CA-20 |
| Recarga Crossmint FIAT → USDC por intención | CA-21, CA-22 |
| Escenario mixto | CA-23 |
| Transporte de prueba, E2E 360/320, `npm run check` y Playwright | CA-24, CA-13, CA-18, CA-21 |
| Evidencia devnet | CA-25 (pendiente del operador) |
| Configuración de producción y docs; cambio con OK del usuario | CA-26, CA-27 |

## 5. Estados vacíos y errores

- Sin mercados Byte: el feed muestra el estado vacío existente.
- Sin posiciones: `No bets yet.` (existente).
- Mercado Byte sin `pm_…` o con Byte caído: tarjeta visible sin opciones apostables. Si hay posiciones, el recibo muestra `Pending` en los montos que no se pueden leer.
- Cuenta USDC ilegible: el sheet deshabilita confirmar (saldo `null`, comportamiento existente).

## 6. Fuera de alcance

- Cambiar la variable efectiva de producción.
- Firma de transacciones por deep link de Phantom (se abre otro issue).
- `sponsor-bet` de Byte.
- Leer posiciones parseando cuentas `bet` ajenas a Plot.
- Mostrar las cuotas (`odds`) de Byte.
- Cobro manual del usuario.
- Persistir la recarga de una apuesta entre recargas de página (si se recarga, el USDC llega igual y el usuario apuesta de nuevo).
- Interpretar errores del programa 6007/6015/6016 en cadena (se muestra el mensaje genérico de apuesta no aterrizada; los topes ya se validan antes).
- Mercados de más de 2 opciones.
- Migrar mercados PLOT.
- Tocar `src/ui/components/optimistic-incentive.tsx`, el cableado de incentivos o `.github/workflows/`.
- Mainnet.
