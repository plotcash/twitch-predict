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

Si la evidencia muestra que Byte rechaza Swig como bettor, se documenta en el issue y Byte no se habilita para wallets gestionadas.

## Rollback

- Volver a `PLOT_MARKET_PROVIDER=solana-devnet` en API y worker y reiniciar los dos.
- **Mantener la key** mientras haya mercados Byte sin liquidar: con ella siguen registrados y se resuelven, anulan y pagan. Sin la key quedan sin proveedor.
- No revertir el código por debajo de esta PR con mercados Byte vivos: el código anterior responde 503 en ellos.
- Las ambigüedades de creación pendientes se resuelven con `scripts/byte-ambiguous.ts` antes de retirar la key.

## Checklist de evidencia

Lo completa el operador en `08-evidencia-devnet.md`. La key no aparece en el reporte.

- [ ] Creación de un mercado USDC por API partner: request y response sin la key, `pm_…`, cuenta `market` y su ATA USDC.
- [ ] Recarga Crossmint staging (FIAT → USDC) a una wallet gestionada de prueba: saldos USDC y SOL antes y después.
- [ ] `PlaceBetToken` desde la wallet gestionada (Swig) y desde Phantom: firmas, comisiones y saldos.
- [ ] Resolución: si Byte paga solo o hace falta `ClaimToken`, firma del pago y saldo final en la misma wallet.
- [ ] Anulación de otro mercado con apuesta: devolución observada y quién la ejecuta.
- [ ] Reintento de creación con el mismo cuerpo y la misma `Idempotency-Key`: si Byte duplica el mercado.
- [ ] Errores 6015/6016 con montos por encima de los topes (pozo lleno: "no reproducible sin 500 USDC" si corresponde).
