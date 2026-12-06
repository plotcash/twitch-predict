# Tests después de mergear main (0466b4a)

Unitarios 562/564 (2 skip), E2E 154 pass / 1 fail.

**Falla real (se repite aislada):** `tests/perf.e2e.ts:79` "app con sesión: /api/** en los primeros 30 s": `16 > 15` (`appSessionApiFirst30s` en `tests/perf-budget.ts`, presupuesto de #128). Causa: CA-15 lee la cuenta del lane de Byte en cada refresh aunque el feed no tenga mercados Byte (`src/plot/client-controller.ts`, `lanes=` en `refresh`): +1 `GET /account?providerId=` por poll.

**Arreglo decidido por el coordinador** (no subir el presupuesto): un lane se lee en el primer refresh de la sesión/wallet (para descubrir apuestas viejas), y en los siguientes solo si el feed trae mercados de ese provider **o** la última lectura de ese lane tenía posiciones. Así "My bets" sigue mostrando las apuestas Byte viejas (se descubren en el primer refresh y se siguen leyendo mientras haya posiciones) y el polling no paga una lectura de más cuando no hay nada Byte. Al cambiar de wallet vuelve a contar como primer refresh. Si la lectura del lane falla, se reintenta en el próximo refresh (no cuenta como leído).

Ajuste: fallo → reintento a los 60 s, por el E2E server sin provider Byte.
