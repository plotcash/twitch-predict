# #175: causa con datos de producción

> Datos leídos el 2026-12-09 entre las 01:25 y las 01:45 UTC, en solo lectura: la base de la app y la de intenciones (con `default_transaction_read_only`), `GET /api/partner/markets` de Byte y el RPC público de devnet. No se escribió nada en producción ni en Byte. Sin claves, URLs internas ni wallets de usuarios. Los logs del momento se perdieron porque los contenedores se recrearon a las 01:15:57 UTC (deploy de 65889592); la secuencia sale de `plot_chain_commands`, de la cadena y de Byte.

## Qué pasó en las runs 5 y 6

| | Run 5 | Run 6 |
| --- | --- | --- |
| Mercado Byte | pm_50e897eead · CzBYpsSQ45R9cvLTSqvJ3CHpPUWYD84d7fZaEvTMcBoi | pm_eaf4c9554b · 7ZshsgfjigEDgts9W4oy2u8oRaD4cUtv6jEnUMHZto3 |
| Apuesta (1 USDC a Sí, Swig → PlaceBetToken por CPI) | 00:59:14, `3KZ4VXM4…AhQFJ3`, sin error | 01:02:35, `4iNV6VxX…dQ8yVLVYV`, sin error |
| Intención en Plot | `confirmed` | `confirmed` |
| Pozo en cadena (cuenta del mercado) | [1 000 000, 0] | [1 000 000, 0] |
| Pozo de Byte durante la ventana | 0 · 0 (consola del streamer, quote de bounty "Max 0") | 0 · 0 |
| Cierre (`closes_at`) | 01:03:46 | 01:07:04 |
| `cancel` de Plot (`plot_chain_commands`) | 01:04:16 | 01:07:22 |
| Byte | `invalid`, `invalidReason: plot_canceled` | igual |
| Pozo de Byte al leerlo (01:35) | [1 000 000, 0], 1 bettor | [1 000 000, 0], 1 bettor |
| Liquidación en cadena | **no**: `chain.settled:false`, `chain.error` "429 Too Many Requests", cuenta con status 0 (abierta) | `Invalidate` 01:16:25, `ClaimToken` de Byte 01:16:26 (+1 USDC al viewer), `SweepToken` 01:16:27 |
| Pagos en Plot | `payouts_settled_at` null, 7 intentos | `payouts_settled_at` 01:18:53 |

## Causa

1. **Byte sí cuenta las apuestas Swig, pero tarde.** Los pools de su API salen de su índice off-chain. A las 01:35 los dos mercados ya mostraban la apuesta. Mientras la ventana estaba abierta, en cambio, seguían en 0, y en ese mismo intervalo Byte registraba `429 Too Many Requests` de su RPC. Las 4 apuestas Swig anteriores de Rama (06/12 al 08/12) también figuran en sus pools.
2. **Plot decidía con ese índice.** `lifecycle.read` tomaba `pool` y `sides` de la API de Byte. Al cierre, con pool 0, `reconcileTwitchMarket` aplicó `closedEmpty` y mandó `/invalidate` 18 a 30 s después del cierre. La "cancelación de Byte" fue de Plot (`plot_canceled`). La consola y el feed mostraban el mismo 0, y Byte rechazó el bounty porque solo lo acepta con algo apostado en esa opción.
3. **Los fondos de la run 5 quedaron trabados porque falló la liquidación en cadena de Byte.** Byte marcó el mercado `invalid`, pero su transacción `Invalidate` falló por el 429 y no la reintentó. Con la cuenta abierta, ningún `ClaimToken` puede pagar: ni el de Byte ni el respaldo de Plot.

## Alcance (cruce de las 119 intenciones con los 82 mercados Byte de Plot)

- 57 mercados tienen apuestas confirmadas de Plot. En 52, Byte cuenta exactamente lo mismo que la cadena.
- En 5 Byte nunca indexó las apuestas: pools [0, 0] contra [100 000, 100 000] en cadena, con dos apuestas de 0,1 USDC de los house bots cada uno (keypairs, sin Swig). Son pm_60812a9e9e, pm_bcb4925431, pm_74fb77b641, pm_3a82bfd408 y pm_018a5f2048.
- **29 mercados tienen `chain.settled:false`** y su cuenta en cadena todavía tiene fondos:
  - **25 siguen abiertos en cadena** aunque Byte los da por liquidados, así que sus fondos no se pueden cobrar hasta que Byte los liquide. Son 24 mercados LoL de house bots del 08/12 (0,2 USDC cada uno) y la run 5 (1 USDC), 5,8 USDC devnet en total.
  - **4 están resueltos en cadena**, aunque Byte no completó sus cobros: pm_7bd165b7c7, pm_55f04f13e6, pm_1b4e4a1973 y pm_e6cf4ab48b. El respaldo de Plot pagó esas apuestas (`payouts_settled_at` 08/12 11:16) y sus cuentas `bet` ya están cerradas. El respaldo funciona cuando la cuenta del mercado está liquidada en cadena.

Los 25 abiertos en cadena son pm_a7463dabf4, pm_6056d653d4, pm_81a051f915, pm_cffcdc3f33, pm_3602c08395, pm_062386bcaf, pm_ef977efbc4, pm_60812a9e9e, pm_eab28bc7a7, pm_bcb4925431, pm_30f3795128, pm_74fb77b641, pm_54fe1ee45a, pm_fde1975557, pm_018a5f2048, pm_3a82bfd408, pm_8295ad0c5f, pm_1d90a66906, pm_9a22931d1f, pm_eb3ef43661, pm_16cd2c2717, pm_e5af68484c, pm_03f541b3d3, pm_265ee09901 y pm_50e897eead.

## Layout de la cuenta del mercado

Byte no lo publica. Lo deduje de la cuenta de la run 5 y lo comparé con los pools de Byte en los 34 mercados cuya cuenta sigue viva: coinciden los 29 que Byte indexó, y los 5 que no indexó muestran en cadena las apuestas de Plot.

- status u8 en el offset 91 (0 abierto, 1 resuelto);
- cantidad de opciones u8 en 92;
- pools u64le[6] en 118;
- total u64le en 214;
- tamaño de la cuenta: 321 B.
