# Byte rechaza `incentiveWallet` fuera de la curva (2026-12-07)

Síntoma: con el live suite de Byte, el mercado `plot-e8f29b48…` ("Live byte 2026-12-07T01:32:05 resolve", con opción respaldada) quedó con `provider_market_id` vacío. Su comando `create` en `plot_chain_commands` quedó sin firma. El suite falló en `the market is linked to Byte`.

Reproducción contra Byte devnet, con la key de partner de prod:

| Body | Respuesta |
|---|---|
| `{"title":"Plot diag …","options":["Sí","No"],"windowSecs":172,"currency":"usdc"}` | 200, `pm_a9f0abe82e` |
| el mismo body + `"incentiveWallet":"9d23YXY6rSfL7kZuS5myuKwtKUWYYQBdjZ8mbGLvbDW7"` (la wallet de Crossmint del streamer) | **400 `{"error":"invalid incentiveWallet"}`** |

`9d23…` está fuera de la curva (`PublicKey.isOnCurve` da false), como todas las wallets Swig de Crossmint. En la evidencia de #141, la `incentiveWallet` era una keypair común (`AKtk…`), dentro de la curva, y por eso pasó.

Efecto en prod antes de este fix: ningún mercado con opción respaldada de un streamer con wallet de Crossmint se crea en Byte. El rechazo deja vacía la firma del comando `create`, el reconciliador lo reintenta cada 120 s con el mismo resultado y el mercado termina `never_created`.
