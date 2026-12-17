# Mercados de Byte en USDC (devnet)

El proveedor `byte-usdc-devnet` crea, apuesta, resuelve, anula y paga mercados en USDC (devnet) sobre el programa de Byte. Por defecto Plot sigue con `solana-devnet` (PLOT). La integración SOL anterior se retiró.

Habilitación, rollback y checklist de evidencia: [docs/deployment/byte-usdc.md](docs/deployment/byte-usdc.md). El cambio en producción requiere la evidencia devnet revisada y el OK explícito del usuario. **La evidencia devnet está pendiente del operador.**

## Proveedor y variables

| Variable | Uso |
| --- | --- |
| `PLOT_MARKET_PROVIDER` | `solana-devnet` (default) o `byte-usdc-devnet`. Otro valor hace fallar el arranque con `Unknown PLOT_MARKET_PROVIDER`. |
| `PLOT_BYTE_API_KEY` | Key de partner de Byte. Si falta, se usa `BYTE_API_KEY`. Solo en API y worker; nunca llega al navegador, a respuestas, logs ni errores. |
| `BYTE_BASE_URL` | API de Byte. Default `https://app.bytearena.fun`. Solo `https:` (`http:` solo para `localhost`), sin credenciales. |

- Con `byte-usdc-devnet`, el arranque exige la key y red devnet (génesis verificado). Si falta algo, no arranca y no muestra la key.
- Con el default PLOT y una key, Byte queda registrado como proveedor adicional para seguir leyendo, resolviendo y pagando los mercados Byte ya creados.
- Saldo, compra y etiquetas de la app siguen al proveedor activo. Cada adapter trae su propia compra: con PLOT se venden paquetes de puntos (FIAT → USDC → PLOT); con Byte el espectador compra USDC con tarjeta (Crossmint). `/config` responde la config de PLOT y agrega `current` (`id` y `asset` del proveedor activo); el encabezado lee `/account?providerId=<current.id>` y la pestaña Balance elige la compra según `current`.
- La cuenta por defecto (`/account` sin `providerId`), `/packages` y las rutas de intención sin proveedor siguen en PLOT, para que sus mercados se sigan resolviendo y pagando.
- Programa, mint USDC `4zMMC9…`, token program y 6 decimales están fijos en código. Si la config pública de Byte los contradice o no se puede leer, se rechazan toda creación y apuesta (`Byte bets are paused.`).

## Topes

- Mínimo 0,1 USDC por apuesta.
- Máximo por apuesta (`usdcMaxBet`) y por pozo (`usdcMaxPool`) leídos de `/api/bets/open`, con caché de 60 s.
- El sheet valida los tres antes de enviar y el servidor los vuelve a validar al preparar.

## Creación

- Todo mercado nuevo (manual, predicción de Twitch registrada o LoL) se crea con `POST /api/partner/markets`: título, 2 etiquetas en orden, `windowSecs` entre 60 y 604800 y `currency:"usdc"`. El `pm_…` queda en `provider_market_id`.
- Antes de asociarlo se verifica moneda USDC, mismas opciones y que la cuenta del mercado sea del programa de Byte con cuenta de tokens USDC. Si no coincide, no se asocia, se alerta y no se reintenta.
- Un 4xx se reintenta a los 120 s mientras el mercado siga abierto.
- **Cupo de Byte:** Byte responde 429 cuando la key de partner ya creó 50 mercados en las últimas 24 h. Es un límite inferido el 2026-12-08: coincide con los 16 rechazos y éxitos de ese día. Cuentan todos los mercados creados (manuales, LoL, scripts de evidencia), aunque ya estén cerrados; los intentos fallidos no cuentan. Un mercado rechazado solo entra si en sus reintentos sale del cupo un mercado de 24 h antes. Cada tanda LoL usa 4.
- Sin `pm_…` el mercado se lista sin botones de apuesta.

## Creación ambigua y CLI de operador

Ante un timeout, un 5xx o un corte de conexión, la creación se reenvía una vez, enseguida, con la misma `Idempotency-Key` y el mismo body: Byte devuelve el mercado si ya lo había creado. Si tampoco hay respuesta, no se reenvía más: queda marcado `ambiguous:…` y se alerta al operador. Si nadie lo resuelve, el mercado termina `never_created` cuando pasan 60 s de su cierre.

Un mercado vencido sin crear (sin `pm_…`: pendiente, `ambiguous:`, `rejected:` o con creación fallida) termina `canceled` y liquidado a los 60 s de su cierre, aun si su provider no está registrado en el proceso; el feed público no lo lista y la consola del streamer lo muestra como `Not created`. `scripts/byte-ambiguous.ts` sirve solo antes de ese momento.

Ese cierre no depende del ciclo que reconcilia el resto de los mercados: el worker `never-created-worker` revisa cada 5 s los mercados vencidos sin `pm_…` de Byte y de proveedores no registrados, y los cancela por su cuenta. No toca los de Solana: tienen una cuenta on-chain que lee el ciclo de reconciliación, así que el barrido no hace lecturas RPC por ellos. Por eso una lectura lenta o colgada de otro mercado no los deja `open`. Un mercado al que se le vincula un `pm_…` justo antes de cancelarlo no se cancela. Hasta #136 un mercado nunca creado se asentaba (`chain_settled_at`) sin cambiar su fase y quedaba `open`: la migración `030` y, para los proveedores que cubre, el mismo barrido los pasan a `canceled` sin tocar sus marcas de asentado ni de pago. La migración `034` termina los mercados Byte vencidos sin vínculo y los que tienen un `provider_market_id` que no es un `pm_…`; además sincroniza la fase con la vista final guardada cuando la cadena cerró el mercado, igual que el reconciliador. Un `provider_market_id` inválido cuenta como no vinculado. El listado por canal pone primero los mercados que aún aceptan apuestas, para que los vencidos pendientes no tapen los 100 que devuelve.

- `byte_create_ambiguous` lleva `status` cuando Byte respondió con un código (5xx); sin `status` fue un timeout o un corte.
- Cada create que falla sin ambigüedad escribe en stderr `{"event":"byte_create_failed","broadcaster","prediction","reason","status"}`, con `reason` en `rejected|invalid|window|config|unavailable` y `status` solo si hay código HTTP. Nunca lleva la key ni el texto de Byte.
- Si no se puede guardar ese motivo en la base, queda en stderr `{"event":"byte_failure_save_failed","broadcaster","prediction","reason","status"}`, con los mismos campos cerrados y sin la key ni el texto del error.
- El último intento fallido queda en `plot_chain_commands.failure` (`{reason,status}`); un reintento lo conserva mientras corre y lo reemplaza si vuelve a fallar.
- El panel `/operador/lol` muestra **Vinculación con Byte**: los mercados Byte de las últimas 24 h sin `pm_…`, con un alerta, el canal, el motivo del último intento y si todavía se reintenta, quedó `ambiguous:`, no coincide o se canceló. El contador de cuántos todavía pueden vincularse excluye los que no coinciden y los cancelados. Si el refresco falla, muestra el error y oculta la lista anterior en lugar de presentarla como actual. Se actualiza cada 30 s.
- `GET /api/health` suma `unlinkedMarkets`: mercados creados hace entre 5 min y 24 h sin datos del provider. Si es mayor que 0 y no baja, revisá el panel, esos logs y el lease de `twitch-worker`.
- `GET /api/health` suma `byteAccountAlert` (`{error, checkedAt}` o `null`): una cuenta de mercado Byte no decodificó en los últimos 10 minutos. El log usa `{"event":"byte_account_undecodable","broadcaster","prediction","pm"}`; revisá si Byte cambió su layout antes de tocar el decoder.

El operador revisa los mercados del partner en Byte y resuelve con:

```sh
npx tsx scripts/byte-ambiguous.ts associate <broadcaster> <prediction> <pm_…>
npx tsx scripts/byte-ambiguous.ts absent <broadcaster> <prediction>
```

- `associate` acepta el `pm_…` solo si es USDC, tiene las mismas opciones y no está asociado a otro mercado.
- `absent` declara que no existe y habilita un único reenvío.
- El script lee la key del entorno y no la imprime.

## Apuesta

- El servidor arma una única instrucción `PlaceBetToken` (bettor = payer = wallet del usuario). Plot cubre el SOL del rent con el sponsor existente.
- El navegador la valida antes de firmar y el servidor la verifica en cadena (directa o dentro de una ejecución Swig) antes de contarla.
- Al pasar a `locked`, Plot deja de ofrecer y preparar apuestas.
- Wallet gestionada (Crossmint/Swig): funciona en el navegador del móvil.
- Phantom: funciona con wallet inyectada (escritorio o navegador interno de Phantom).

## Pozo: el índice de Byte y la cuenta en cadena

Los pools de la API de Byte salen de su propio índice, no de la cadena. Byte cuenta una apuesta confirmada recién cuando su índice la ve: puede tardar minutos, o no pasar nunca mientras su RPC responde 429 (#175). La wallet no importa: pasa igual con una keypair que con Swig.

- El pozo que muestra Plot y el que usa para decidir al cierre (vacío o de una sola opción → anular) nunca es menor que el de la cuenta del mercado en cadena. Mientras Byte no la liquida, la vista la lee y la cachea 3 s, y toma el mayor por opción. Ya liquidada, la cuenta se barre y valen los pools de Byte. Byte no publica el layout. El de `decodeByteMarketAccount` se observó en devnet y coincide con los pools de Byte en 34 mercados: discriminador de 8 B, `pm_…` con prefijo de largo u32le (los campos siguientes se corren con el largo del id), estado, cantidad de opciones, pools u64le[6] y total. El decoder valida dueño, tamaño, discriminador, que el `pm` coincida con el binding, opciones y que los pools sumen el total.
- Si la cuenta del mercado no existe, no es un error de decodificación: se usan los pools de Byte sin alerta, porque la cuenta ya se barrió al liquidar o todavía no se ve en cadena, y deciden el índice de Byte y `timeout_at`.
- Si la cuenta existe pero no decodifica, se alerta en el log (`byte_account_undecodable`) y en `/api/health` (`byteAccountAlert`), y el cierre falla cerrado: no anula por vacío ni por una sola opción, y los pagos no mandan `ClaimToken` a ciegas. La vista sigue mostrando los pools de Byte. Los mercados que Byte ya liquidó o anuló, la cancelación en Twitch y la cancelación por `timeout_at` no dependen del pozo y avanzan aunque el RPC esté caído.
- Plot avisa a Byte de cada apuesta con `chain-sync` al registrarla. Si después el pool de Byte de una opción queda por debajo de lo que Plot confirmó ahí, el worker vuelve a llamar a `chain-sync` por cada wallet de ese mercado, como mucho cada 30 s y mientras siga abierto, con un tope de 10 llamadas por ciclo que respeta el lease y rota las wallets pendientes. Hasta que Byte la cuenta, no acepta bounties en esa opción.

## Recarga (FIAT → USDC)

- Solo con wallet gestionada.
- Desde Balance: el espectador elige 5, 10, 20 o 50 USDC y paga con tarjeta. `POST /api/onramp/usdc` (`{units, receiptEmail}`, USDC enteros de 1 a 500) crea una orden de Crossmint por exactamente ese monto, sin descontar el saldo actual. La app consulta el saldo cada 4 s hasta que llega.
- Si falta saldo, el sheet ofrece `Add {missing} USDC by card`: prepara la intención y pide `/api/plot/v1/markets/:b/:p/actions/:intentId/onramp`.
- Abre el checkout de Crossmint por el faltante que calcula el servidor.
- Al acreditarse, vuelve a preparar, validar y pedir confirmación.

## Resolución, anulación y entrega

- Resolver envía `/resolve` y anular envía `/invalidate`, una sola vez cada uno. `lock` no llama a Byte.
- Byte ejecuta `ClaimToken` solo, segundos después. Los fondos van siempre al ATA del apostador.
- "My bets" separa el resultado del mercado del resultado personal. Muestra apuesta, cobro total y neto en `USDC`, y el estado de entrega observado en cadena: pendiente, pagado o devuelto.
- Respaldo: si 10 min después de liquidar quedan cuentas `bet` de apuestas de Plot abiertas, el worker envía `ClaimToken` con el sponsor de Plot como pagador de la comisión. No hay botón de cobro.
- Si Byte responde `/resolve` o `/invalidate` pero su transacción en cadena falla (`chain.settled:false` con `chain.error`, como el 429 de su RPC), la cuenta del mercado sigue abierta y ningún `ClaimToken` puede pagar. El worker no lo envía: registra `{"event":"byte_settle_pending",…,"pm":"pm_…"}` una sola vez por mercado y estado (se repite si el mercado deja de estar abierto en cadena y vuelve a ese estado), y reintenta con la espera creciente de los pagos. Solo la autoridad de Byte puede liquidarlo en cadena: el operador tiene que pedírselo a Byte.

## Limitaciones

- **Phantom deep link:** el deep link de Phantom en móvil solo firma mensajes, no transacciones. Sin wallet inyectada se muestra `To bet with this wallet, open Plot inside Phantom.` con "Open in Phantom". La firma por deep link queda para otro issue.
- `sponsor-bet` de Byte no se usa.
- El programa no tiene `Lock`: tras `locked` en Plot, la ventana en cadena de Byte sigue abierta hasta `closeMs` y se puede apostar por fuera de Plot.
- Las posiciones salen de las intenciones verificadas de Plot. No se leen apuestas hechas fuera de Plot.
- No se muestra cobro estimado: Byte fija el pago según el pozo final y el momento de la apuesta.

## Bounties

Cada opción de un mercado Byte puede tener un incentivo en USDC que informa Byte. Los usuarios aportan desde su wallet con una transferencia al escrow que el servidor verifica y registra en Byte; solo la opción respaldable que eligió el streamer al crear el mercado acepta aportes, y solo con `PLOT_BYTE_INCENTIVES=1`. Byte paga los bounties ganadores a la wallet del streamer (`incentiveWallet`, fija al crear el mercado) y solo los acepta si ya hay algo apostado a esa opción. Ver `docs/deployment/byte-usdc.md`.

Byte solo acepta como `incentiveWallet` una dirección dentro de la curva y responde `400 invalid incentiveWallet` a una wallet de Crossmint (Swig), que está fuera de la curva. Para un streamer con wallet de Crossmint, Plot crea el mercado sin `incentiveWallet`: el mercado funciona, pero no toma bounties hasta que Byte acepte esas wallets.

## Verificación

```sh
npm run check
bash scripts/with-postgres.sh npx playwright test
```

Los tests usan un transporte Byte y RPC de prueba (`tests/fixtures/byte-transport.ts`) con firmas Ed25519 reales; no hay red externa. El recorrido real en devnet lo corre el operador con `npx tsx scripts/byte-devnet-evidence.ts` y la key habilitada.
