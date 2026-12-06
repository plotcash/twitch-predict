# Despliegue de Byte USDC (`byte-usdc-devnet`)

Estado: el código queda con `PLOT_MARKET_PROVIDER=solana-devnet` por defecto y Byte es inerte en producción mientras no cambie la variable. **La evidencia devnet está pendiente del operador.** Cambiar la variable efectiva de producción requiere el OK explícito del usuario y no forma parte de la PR.

Funcionamiento: [BYTE_MARKETS.md](../../BYTE_MARKETS.md).

## Variables por servicio

| Variable | API | Worker | Web (bundle) |
| --- | --- | --- | --- |
| `PLOT_MARKET_PROVIDER` | sí | sí, mismo valor que la API | no |
| `PLOT_BYTE_API_KEY` (o `BYTE_API_KEY`) | sí | sí | **no** |
| `BYTE_BASE_URL` | opcional | opcional | no |

- La key vive solo en el entorno seguro del servidor. No se commitea, no se pega en issues ni PRs y no llega al bundle web.
- Con el default PLOT y la key cargada, la API y el worker siguen atendiendo los mercados Byte ya creados.
- Sin red devnet (génesis distinto), `byte-usdc-devnet` no arranca.

## Habilitación

1. **Evidencia devnet revisada.** El operador corre `npx tsx scripts/byte-devnet-evidence.ts` con la key habilitada y adjunta `.humanlayer/tasks/issue-110-byte-usdc-adapter/08-evidencia-devnet.md`. Se revisa el checklist de abajo.
2. **OK explícito del usuario** para cambiar el proveedor en producción. Sin ese OK no se sigue.
3. **Cambio por el operador:** en el entorno seguro de API y worker, carga `PLOT_BYTE_API_KEY`, cambia `PLOT_MARKET_PROVIDER=byte-usdc-devnet` y reinicia API y worker juntos.
4. **Verificación:** el arranque no falla y un mercado nuevo queda con `provider_id='byte-usdc-devnet'` y un `pm_…`. Los mercados PLOT abiertos se siguen resolviendo y pagando con PLOT.
5. **Live suite:** después de `PLOT_BYTE_INCENTIVES=1` en la API y en el worker (ver Bounties), el operador corre el flujo Byte del live suite (`npm run test:live -- byte-live`, ver [tests/live/README.md](../../tests/live/README.md)) y adjunta `test-results/plot-live.json` o capturas en el issue o la PR. Gasta USDC y SOL de devnet y nunca corre en CI.

Si la evidencia muestra que Byte rechaza Swig como bettor, se documenta en el issue y Byte no se habilita para wallets gestionadas.

**Qué evidencia sale de dónde.** Lo que pasa por una wallet de Plot (recarga Crossmint, `PlaceBetToken` y bounty desde la wallet gestionada Swig, pago y devolución a esa wallet) se prueba con el live suite, porque recorre el flujo real: mercados creados por Plot, cuentas de Plot y sus wallets gestionadas, sin wallets externas. El script `byte-devnet-evidence.ts` crea mercados directo en Byte, que no aparecen en `/app`, así que una wallet de Plot no puede apostar en ellos: queda para lo que no depende de la wallet (reintento de creación con la misma `Idempotency-Key`, topes 6015/6016) y para Phantom. Como el live suite necesita Byte habilitado, la evidencia Swig llega después del paso 3: si el live suite muestra que Byte rechaza Swig, se hace el rollback de abajo (volver la variable) antes de seguir.

## Rollback

- Volver a `PLOT_MARKET_PROVIDER=solana-devnet` en API y worker y reiniciar los dos.
- **Mantener la key** mientras haya mercados Byte sin liquidar: con ella siguen registrados y se resuelven, anulan y pagan. Sin la key quedan sin proveedor.
- No revertir el código por debajo de esta PR con mercados Byte vivos: el código anterior responde 503 en ellos.
- Las ambigüedades de creación pendientes se resuelven con `scripts/byte-ambiguous.ts` antes de retirar la key.

## Bounties

Un bounty es un aporte en USDC al incentivo de una opción de un mercado Byte. Si esa opción gana, Byte lo paga; si no, o si el mercado se anula, lo devuelve a quienes aportaron.

- **Quién firma:** la wallet del usuario (gestionada o Phantom). Una instrucción `transferChecked` de Tokenkeg; los streamers no pueden aportar.
- **Moneda y destino:** USDC devnet (mint `4zMMC9…`, 6 decimales) a la ATA USDC del escrow `BUKuDvwaLNjBSe9QhXEYvedBz9NBucvkFVwQ2GJX7cQQ`. Si `/api/bets/open` informa otro escrow, el aporte se pausa.
- **Cómo se registra:** el servidor verifica la transacción on-chain y la registra en Byte con la key de partner: `POST /api/partner/markets/{pm}/incentives {option, tx}` con `idempotency-key` = id de la intención. Reenviar la misma firma no duplica. Un error ambiguo queda `pending` y el worker reintenta; un 4xx queda `rejected`.
- **`PLOT_BYTE_INCENTIVES`:** va en la API y en el worker. Por defecto está apagada: el incentivo se ve pero no hay Add. Se habilita con `PLOT_BYTE_INCENTIVES=1` en ambos, después de la evidencia de abajo y con el OK del usuario.
- **Apagar:** quitar `PLOT_BYTE_INCENTIVES` (o ponerla en `0`) en la API y en el worker y reiniciar. Las apuestas Byte no se afectan; los aportes `pending` dejan de reintentarse.
- **Alerta `byte_incentive_rejected`:** el registro en Byte fue rechazado (el log trae `pm`, intención y motivo). Los fondos ya salieron de la wallet del usuario: verificar la firma en el explorador y la respuesta de Byte, y si la ruta partner no existe o cambió, apagar `PLOT_BYTE_INCENTIVES` y escalar a Byte. No reintentar a mano con otra firma.

## Checklist de evidencia

Lo completa el operador en `08-evidencia-devnet.md`. La key no aparece en el reporte.

- [ ] Creación de un mercado USDC por API partner: request y response sin la key, `pm_…`, cuenta `market` y su ATA USDC.
- [ ] Recarga Crossmint staging (FIAT → USDC) a una wallet gestionada de Plot: live suite (`top-up`), saldos USDC antes y después.
- [ ] `PlaceBetToken` desde la wallet gestionada (Swig) de dos cuentas de Plot (live suite, apuestas en Sí y No) y desde Phantom: firmas, comisiones y saldos.
- [ ] Resolución: si Byte paga solo o hace falta `ClaimToken`, firma del pago y saldo final en la misma wallet.
- [ ] Anulación de otro mercado con apuesta: devolución observada y quién la ejecuta.
- [ ] Reintento de creación con el mismo cuerpo y la misma `Idempotency-Key`: si Byte duplica el mercado.
- [ ] Errores 6015/6016 con montos por encima de los topes (pozo lleno: "no reproducible sin 500 USDC" si corresponde).

### Evidencia de incentivos

- [ ] Aporte desde la wallet gestionada de una cuenta de Plot (live suite) y otro desde Phantom en un mercado USDC: firma de la transferencia al escrow.
- [ ] `incentiveTotals` e `incentive-quote` antes y después del aporte.
- [ ] Respuesta de la ruta partner `/incentives` (solo el status, sin la key).
- [ ] Reenvío de la misma firma: no duplica el aporte.
- [ ] Destino de los fondos al resolver (paga Byte) y al anular (devuelve a quienes aportaron).
