# PLOT on-chain: integración de prueba

El modo PLOT usa una mint Token-2022 no transferible y mantiene sus saldos separados del ledger retirable y de Byte. Este documento conserva evidencia y comandos de distintas etapas. Además del proveedor mock de los harnesses, el código incluye proveedores de pago SOL y USDC en devnet; consultá [Crossmint](crossmint-integration.md) para el flujo actual de wallet gestionada. Hay evidencia de prueba en devnet por HTTP, detallada más abajo. El ID del IDL versionado es el del validador local; para una instancia devnet se debe fijar y verificar también el hash del binario desplegado.

## Validación local

Requisitos: Node.js, PostgreSQL 16, Portless, Agave `solana-test-validator` 4.1.2, Anchor 0.31.1, `cargo-build-sbf` 4.6.0 y platform-tools v1.58. Instalar las dependencias con `npm ci` y `npm --prefix programs/plot/tests ci`. Desde `programs/plot`, generar el IDL y el binario SBF según [el README del programa](../programs/plot/onchain/README.md). El harness necesita `programs/plot/onchain/target/deploy/plot.so` y el IDL generado en `programs/plot/target/idl/plot.json`. No modifica un validador existente: crea otro con ledger y claves temporales.

Para una base descartable en un socket privado, desde la raíz y con los binarios PostgreSQL 16 en PATH:

```sh
PLOT_PG_DIR=$(mktemp -d /tmp/plot-e2e-pg.XXXXXX)
mkdir -p "$PLOT_PG_DIR/socket"
initdb -D "$PLOT_PG_DIR/data" --auth=trust --no-locale
pg_ctl -D "$PLOT_PG_DIR/data" -l "$PLOT_PG_DIR/log" -o "-k $PLOT_PG_DIR/socket -p 55432 -c listen_addresses=''" start
createdb -h "$PLOT_PG_DIR/socket" -p 55432 plot_test
export PLOT_E2E_PG_URL="postgresql://$(whoami)@localhost/plot_test?host=$(node -p 'encodeURIComponent(process.argv[1])' "$PLOT_PG_DIR/socket")&port=55432"
portless plot-cloud-e2e node --import tsx scripts/plot-cloud-validator-e2e.mjs "$(pwd)/programs/plot"
pg_ctl -D "$PLOT_PG_DIR/data" stop -m fast
```

El usuario PostgreSQL debe poder crear y borrar la base temporal de sponsor. El ensayo automático firma un desafío SIWS, compra 600 PLOT simulados con una wallet sin SOL ni ATA, crea la ATA y acredita en una transacción, apuesta 400 mediante sponsor y verifica la cancelación y el claim. `scripts/plot-validator-e2e.mjs` prueba además los constructores contra el validador y el caso 600/400 con cobro 960 y comisiones 20/20. No usar estos resultados como prueba devnet.

La regresión ejecutada en la rama integrada incluyó `npm run check` (238 aprobadas, 27 omitidas sin las bases opcionales), ocho pruebas cloud con PostgreSQL y ocho pruebas HTTP/PostgreSQL de PLOT. El harness completo pasó en un validador local. También pasaron cuatro pruebas Rust de liquidación, `cargo fmt --check` y Clippy con advertencias como errores. Las pruebas omitidas no cuentan como aprobadas. `node scripts/check-plot-idl.mjs programs/plot/idl/plot.json` verifica los campos y cuentas que consume el adaptador; repetirlo con el IDL generado antes de habilitar la red.

## API

Con una sesión SIWS válida, la compra usa `POST /api/plot/v1/orders` con `{ "idempotencyKey": "...", "package": "small" }`, seguido por `POST /api/plot/v1/orders/<key>/confirm` y `POST /api/plot/v1/orders/<key>/reconcile`. `small` acredita 600 PLOT; `medium`, 400. La confirmación mock está habilitada únicamente por configuración de prueba.

`GET /api/plot/v1/markets` es público y devuelve identidad canónica, estado Twitch y datos de cadena sólo cuando fueron verificados. `treasuryBps` y `streamerBps` son enteros del snapshot de cadena o `null` cuando no está disponible. Un mercado que pasó su `timeout_at` sin quedar terminal (cancelado o resuelto) deja de aparecer en el feed público y en el overlay hasta que el worker lo cancela y liquida; `?ids=` sigue devolviéndolo para mostrar posiciones y resultados, y el listado del canal conserva los mercados sin vínculo como no creados. `GET /api/plot/v1/account` requiere `Authorization: Bearer <sesión>` y devuelve saldo, posiciones, secuencia e índices de la wallet vinculada. `POST /api/plot/v1/intents` y sus rutas de consulta, envío y conciliación requieren la misma sesión. Tras un envío ambiguo, consultar la misma intención; no crear una clave nueva. Las lecturas de cadena usan finalización, pero no forman una instantánea atómica entre cuentas.

## Resolución y cuentas PLOT

`resolve_market` paga las comisiones del streamer y de la tesorería a cuentas de token existentes. El resolver crea las dos cuentas asociadas PLOT de forma idempotente en la misma transacción que resuelve, así que un streamer de mercado de operador que nunca compró PLOT igual cobra su comisión. Si el envío falla (RPC, timeout, falta de SOL o rechazo del programa), el worker alerta una vez en el primer fallo (`plot_resolve_failed` en el log; un rechazo del programa incluye `code`) y sigue reintentando con esperas crecientes de 120 segundos hasta un máximo de 30 minutos, hasta que el mercado se resuelva o venza el timeout (que lo cancela y devuelve las apuestas). Un rechazo de programa puede depender del reloj de la cadena (por ejemplo `InvalidState` justo al cierre), por eso no se abandona el mercado. Para forzar un reintento inmediato sin esperar el backoff: `UPDATE plot_private.plot_twitch_markets SET resolve_failed_at=NULL, resolve_retry_at=NULL, resolve_attempts=0 WHERE namespace=… AND broadcaster=… AND prediction=…;` y borrar su fila `operation='resolve'` de `plot_private.plot_chain_commands`; el worker lo vuelve a intentar en el próximo ciclo.

## Pago automático

Cuando un mercado queda resuelto o cancelado en la cadena, el `payout-worker` busca sus posiciones sin pagar y envía `settle_position` por tandas, firmado y pagado por el resolver. El usuario no firma ni abre la app. Un mercado se da por pagado (`payouts_settled_at`) cuando una lectura finalizada posterior no encuentra nada pendiente; hasta entonces se reintenta con esperas crecientes, de 20 segundos a 6 horas. Reenviar no paga dos veces, porque el programa marca cada posición. Si el usuario cerró su cuenta PLOT, se le paga cuando vuelve a tenerla.

`PLOT_TEST_DATABASE_URL=… npx tsx scripts/plot-payout-validator-e2e.mjs` lo prueba contra el programa en un validador local.

Para activarlo en una red: primero actualizar el programa, que sigue aceptando `claim` de los clientes anteriores; después desplegar API y worker con el nuevo `PLOT_TEST_PROGRAM_BINARY_SHA256`. Entre ambos pasos un servidor que se reinicie con el hash anterior no arranca. Los mercados terminados antes del cambio también se pagan.

## Configuración y estado devnet

El servidor no habilita PLOT on-chain por defecto. `PLOT_ONCHAIN_ENABLED=true` exige `PLOT_TEST_NETWORK=localnet|devnet`, `PLOT_TEST_RPC_URL`, `PLOT_PROGRAM_ID`, `PLOT_MINT`, `PLOT_SPONSOR_DATABASE_URL` y límites explícitos `PLOT_SPONSOR_MAX_FEE`, `PLOT_SPONSOR_MAX_RENT`, `PLOT_SPONSOR_MAX_PER_USER`, `PLOT_SPONSOR_MAX_GLOBAL`, `PLOT_SPONSOR_MAX_NEW_ACCOUNTS`, `PLOT_SPONSOR_MAX_ACCOUNTS_PER_USER`, `PLOT_SPONSOR_MAX_ACCOUNTS_GLOBAL` y `PLOT_SPONSOR_MAX_REQUESTS_PER_HOUR`. Para localnet se exige además `PLOT_TEST_GENESIS`; si el programa difiere del IDL versionado, `PLOT_TEST_PROGRAM_BINARY_SHA256` debe coincidir con el binario upgradeable finalizado; la conexión comprueba genesis y sólo acepta loopback. La base de sponsor debe ser distinta de `DATABASE_URL`. El worker de cadena requiere también `PLOT_ONCHAIN_WORKER_ENABLED=true`.

Las claves de prueba se inyectan con `vault-env`; los nombres esperados son `PLOT_PAYMENT_KEYPAIR`, `PLOT_RESOLVER_KEYPAIR` y `PLOT_SPONSOR_KEYPAIR`. El despliegue y bootstrap necesitan además identidades de deploy/upgrade y admin de prueba, tesorería, una mint y SOL de devnet para rent y fees. El registro EventSub requiere `TWITCH_CLIENT_ID`, `TWITCH_CLIENT_SECRET`, `PLOT_TWITCH_USER_TOKEN` con `channel:read:predictions` o `channel:manage:predictions`, y `PLOT_TWITCH_EVENTSUB_SECRET`. El token del broadcaster configurado es único y su renovación todavía no está implementada. No imprimir valores ni copiar archivos de claves al repositorio.

El 27 de noviembre se verificaron el genesis devnet, el programa [`6sj6…3C`](https://explorer.solana.com/address/6sj6Mq8obPN8yBbsU2fd68aNoVpjjXF8UPhsT3QQxr3C?cluster=devnet), la mint [`BTvd…QE`](https://explorer.solana.com/address/BTvdvF5UUeL7Et8VDH9WfaWfrAcAVSoKkD6rfZNPpVQE?cluster=devnet), su extensión no transferible, cero decimales, la PDA de autoridad y las autoridades de configuración. El SHA-256 del binario descargado es `02b95ccf19756464cc727a81e57bf45a2531d850361fd0054c92d3eacb15fce5`.

El [recibo HTTP devnet](devnet/plot-devnet-http-20261127.json) registra 15 firmas finalizadas: compras simuladas 600/400, resolución con [20 PLOT para cada destinatario](https://explorer.solana.com/tx/65wQY4uswYUbqkw2BrMPtx9DZ2DKuhbEAe8LRQ4Sc8FAHKfa5ctqK4QbgStTBupnQR2QuKqv2zxqT9D9jJTSUktk?cluster=devnet), [cobro ganador de 960](https://explorer.solana.com/tx/24j4X756xxAzfxnVteb5kZee8MmqAZP7Q4BYKr2u4BLmYjTqh6TqNdiY1Nm7ryHGcdAYsUDbXzcvJK57ox2t9TRT?cluster=devnet) y un segundo mercado cancelado con devolución de 600/400. Las dos wallets de participantes conservaron cero SOL. Los IDs de Twitch fueron sintéticos y la compra fue mock.

El cliente Android se retiró del repositorio; su [recibo devnet](devnet/plot-devnet-android-20261127.json) se conserva sólo como registro histórico.

El vault lista `PLOT_DEVNET_TREASURY_KEYPAIR`; no se usó esa entrada. El RPC dedicado y las identidades efímeras autorizadas se consumieron mediante archivos locales fuera de Git, sin publicar sus valores. Siguen pendientes el flujo con EventSub real, un pago externo verificable y la revisión de seguridad.

Los envíos de crédito y comandos de mercado se registran antes de transmitir. Si el proceso cae después de reservar un comando sin alcanzar a escribir `sent_at`, el comando queda retenido solo mientras pasa la ventana de 120 segundos; pasado ese plazo el reconciliador lo vuelve a reclamar después de leer la cadena. Un comando transmitido no se reenvía mientras su firma ejecutó o su ventana siga vigente, y un `create` no se reclama solo. Cuando la cadena termina un mercado, `resolved` o `canceled` se escriben en la misma actualización que `chain_settled_at`, con el ganador y `source='chain'`. No usar este modo como producción sin revisar sus límites operativos.

La regresión Playwright de la rama integrada se ejecutó con `--max-failures=1` y un proxy Portless privado. Terminó con 26 aprobadas, 5 omitidas y un fallo en `tests/channels.e2e.ts:6`: la página mostró el inicio de sesión y no apareció el combobox `Buscar streamer` antes de los 60 segundos. Con `cc3c2d2`, dependencias y build preparados y otro proxy privado, se obtuvo el mismo fallo y los mismos conteos. En ambas ejecuciones quedaron 137 pruebas sin ejecutar y Playwright informó un error fuera de los tests sin más detalle en la salida; esto no demuestra que el resto de la suite pase.

Las compras SOL en Devnet requieren `PLOT_SOL_RECIPIENT`, `PLOT_SOL_PRICE_600_LAMPORTS` y `PLOT_SOL_PRICE_400_LAMPORTS` con precios enteros positivos en lamports. Las órdenes conservan el precio y destinatario vigentes al crearse. El servidor consulta la transacción finalizada antes de iniciar el crédito; localnet no habilita este proveedor. La confirmación simulada sólo está disponible para el harness inyectado explícitamente.

## Alerta de saldo SOL

El worker lee cada 10 minutos el saldo de las wallets resolver, payment y sponsor del runtime PLOT y guarda las muestras por namespace. Cuando un saldo queda por debajo de `PLOT_SOL_BALANCE_ALERT_LAMPORTS` (por defecto `1000000000`, 1 SOL), registra un log `sol_balance_low` con la wallet por rol, el saldo, el umbral y los días estimados. `GET /api/health` devuelve `solBalanceAlert` y `solBalances` con `lamports`, `thresholdLamports`, `low`, `burnLamportsPerDay`, `daysLeft` y `checkedAt` por rol; nunca incluye direcciones ni secretos. Los días restantes se estiman con la caída neta desde la muestra más antigua de las últimas 24 horas, y quedan en `null` mientras no haya historial o el saldo no baje. La variable es opcional y la migración `035` sólo agrega una tabla, así que el código anterior sigue funcionando.
