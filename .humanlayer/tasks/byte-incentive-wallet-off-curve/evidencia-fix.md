# Byte acepta `incentiveWallet` fuera de la curva (2026-12-07)

Byte avisó que ya está en prod: las smart wallets de Crossmint (PDAs, fuera de la curva) se aceptan como `incentiveWallet` y como wallet al crear un mercado con `POST /api/partner/markets`, y los incentivos se pagan a esa dirección.

Reintento contra Byte devnet con la key de partner de prod, con la misma wallet que daba 400:

| Body | Respuesta |
|---|---|
| `{"title":"Plot diag off-curve …","options":["Sí","No"],"windowSecs":120,"currency":"usdc","incentiveWallet":"9d23YXY6rSfL7kZuS5myuKwtKUWYYQBdjZ8mbGLvbDW7"}` | 200, `pm_ed0cac195e`, `incentiveWallet` = `9d23…`, `status` `open` |

`PublicKey.isOnCurve` sigue dando false para `9d23…`.

Cambio: se saca `takesIncentives` (#146, #149). Un mercado de streamer con opción respaldada se crea con su wallet como `incentiveWallet` aunque sea de Crossmint, y `canAdd` vuelve a ser true para él. Los mercados de operador siguen sin bounties.
