# Progreso #155 — bots de la casa

Tamaño: completo (complexity:high). Modelos: research sonnet, diseño/impl/review opus, tests sonnet.
Riesgo alto + pasos manuales de despliegue: la PR NO se encola; queda `agent:review` esperando a ram4-dev.

| Etapa | Estado | Notas |
|---|---|---|
| 0 Preparar | ok | autor ram4-dev, sin bloqueos, `npm ci` ok |
| 1 Research | ok | `02-research-house-bots.md`. Hallazgo: Byte no emite `bet_placed` hoy (solo PLOT cablea `operationReporter`) |
| 2 Diseño | ok | DQ1 → A (todos los LoL Byte, también de streamer). Specs 04/05/06 |
| 3 Implementación | en curso | grupos A (T2-T7), B (T1), C (T8-T9) |

Próximo paso: implementar grupos A, B, C.
