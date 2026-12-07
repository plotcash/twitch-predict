# Progreso #135

Tamaño: completo (complexity:high). Modelos: research sonnet, diseño opus, impl opus, review opus, tests sonnet.

| Etapa | Estado |
|---|---|
| 0 Preparar | hecho: autor ram4-dev, sin bloqueos (#129, #132 cerrados), `npm ci` |
| 1 Research | hecho: 02 (síntesis), 02a server, 02b cliente, 02c tests |
| 2 Diseño | hecho: 03 (DQ1=A solo apuesta propia, DQ2=A solo gestionadas, respondidas por ram4-dev); 04, 05, 06 |
| 3 Implementación | hecho: T1–T9 commiteadas; extra: cierre de streams en SIGTERM; `Confirming` en fila propia (no se corta a 320) |
| 4 Review | hecho: 1 bloqueante (claves del stream → solo `feed`) + 7 menores arreglados; 2.º review: poll en vuelo y `query`; 3.º review: sin bloqueantes |
| 5 Tests | hecho: typecheck/lint/build OK; unit 749 (747 pass, 2 skip); E2E 223 pass, 1 skip (Crossmint) tras merge de main |
| 6 Loop | deadlock de init por 028 → `DO` con chequeo de columna; test del stream ajustado a #136 |
| 7 PR | hecho: #158, encolada con auto-merge |

## T1 · Línea de base (CA-1)

`tests/bet-reflection.e2e.ts` › `reflects a confirmed managed bet within 2 s`, sobre el código actual con `/reconcile` retenido: sin reflejo en 10 s con la finalización retenida. Tras la firma la card queda en `500 PLOT at stake`, `Yes 60%` y `Confirming your bet: 100 PLOT on Yes…`, sin `you bet 100 PLOT` ni `600 PLOT at stake`; `plotReflectedAt` nunca se fija. Marcado con `test.fail()` (pasa como fallo esperado).

## Mediciones en el harness

- CA-1: firma → card con apuesta y pozo ≈ 407 ms (límite 2000 ms).
- CA-10: pozo 443 ms, mercado nuevo 302 ms, resuelto 589 ms por stream; con stream bloqueado, polling en 4,4 s.
- CA-14: `/api/**` en [0,30 s): 12 antes de T6 (con T7), 11 después; presupuesto 15 → 13 (regla ×1,10). `appSession.requests` 38 → 39 (+1 stream), presupuesto 41 sin cambio.

## Desvíos aceptados

- Phantom en mercados Byte usa `ManagedIntentClient`: el overlay se arma solo con wallet gestionada (`ActiveSession.managed`), por DQ2.
- CA-15: `me()` al volver a la pestaña solo si el poll de 60 s vencía mientras estaba oculta (semántica de `poll`).

Fuera de alcance: 023 (`ADD COLUMN IF NOT EXISTS`) y los `CREATE INDEX IF NOT EXISTS` de 007/026 siguen tomando locks en cada arranque (preexistente).

Próximo: mirar la PR hasta el merge.
