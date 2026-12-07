# Progreso #135

Tamaño: completo (complexity:high). Modelos: research sonnet, diseño opus, impl opus, review opus, tests sonnet.

| Etapa | Estado |
|---|---|
| 0 Preparar | hecho: autor ram4-dev, sin bloqueos (#129, #132 cerrados), `npm ci` |
| 1 Research | hecho: 02 (síntesis), 02a server, 02b cliente, 02c tests |
| 2 Diseño | hecho: 03 (DQ1=A solo apuesta propia, DQ2=A solo gestionadas, respondidas por ram4-dev); 04, 05, 06 |
| 3 Implementación | en curso: grupo A (T1→T3→T5→T6) y en paralelo T2, T4, T7, T8; T9 al final |

## T1 · Línea de base (CA-1)

`tests/bet-reflection.e2e.ts` › `reflects a confirmed managed bet within 2 s`, sobre el código actual con `/reconcile` retenido: sin reflejo en 10 s con la finalización retenida. Tras la firma la card queda en `500 PLOT at stake`, `Yes 60%` y `Confirming your bet: 100 PLOT on Yes…`, sin `you bet 100 PLOT` ni `600 PLOT at stake`; `plotReflectedAt` nunca se fija. Marcado con `test.fail()` (pasa como fallo esperado).

Próximo: implementar según 06-tareas.md; commit por tarea.
