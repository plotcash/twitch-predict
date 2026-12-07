# Progreso #155 — bots de la casa

Tamaño: completo (complexity:high). Modelos: research sonnet, diseño/impl/review opus, tests sonnet.
Riesgo alto + pasos manuales de despliegue: la PR NO se encola; queda `agent:review` esperando a ram4-dev.

| Etapa | Estado | Notas |
|---|---|---|
| 0 Preparar | ok | autor ram4-dev, sin bloqueos, `npm ci` ok |
| 1 Research | ok | `02-research-house-bots.md`. Hallazgo: Byte no emite `bet_placed` hoy (solo PLOT cablea `operationReporter`) |
| 2 Diseño | ok | DQ1 → A (todos los LoL Byte, también de streamer). Specs 04/05/06 |
| 3 Implementación | ok | T1-T9 commiteadas; unit 26/26 + analytics 11/11 + deploy 2/2, e2e 1/1, build ok |
| 4 Review | en curso | |

Próximo paso: review del diff completo (main...HEAD).
