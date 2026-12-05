# Project instructions

## Mobile-first UI

Cuando diseñemos UI, pensar y validar primero en el navegador móvil, a 360 px de ancho (revisar también 320 px), y recién después expandir a tablet y desktop. La extensión de navegador está en retiro: no diseñar para su popup.

- Priorizar lectura inmediata, jerarquía clara y una acción principal por pantalla, al alcance del pulgar (zona inferior).
- Áreas táctiles de al menos 44 × 44 px; no depender de hover ni de gestos ocultos.
- Respetar safe areas (`env(safe-area-inset-*)`) y que el teclado no tape campos ni botones (OTP, montos).
- Asumir que no hay wallet inyectada en móvil: Phantom entra por deep link y los flujos gestionados no deben requerirla.
- No depender de animaciones para comunicar información; respetar `prefers-reduced-motion`.

En una resolución, distinguir siempre el resultado ganador y el perdedor del resultado personal. Mostrar la apuesta, el cobro total (incluye la apuesta recuperada) y la ganancia o pérdida neta con unidades explícitas. No usar solo color para indicar estados. Los showcases usan datos de ejemplo y no ejecutan transacciones.

## Workflow por issues

`docs/issue-workflow.md` describe el flujo completo. Para una feature o bug nuevo, dimensionalo con la skill `rstack:plan-issues`; un issue se resuelve con `rstack:issue-worker`. Las dos vienen del plugin rstack (`ram4-dev/pstack`) y leen la sección "Perfil rstack" de esa guía.

- Al abrir la PR, encolala con `gh pr merge <PR> --merge --auto`: la merge queue corre todo el CI requerido (tests, E2E, build y PR demo) y, si pasa, mergea y despliega en plot.cash. No hace falta el OK del usuario. Si tiene pasos manuales de despliegue, no la encoles: esperá al usuario.
- Todo merge a `main` puede llegar solo a producción: las migraciones tienen que funcionar con el código anterior.
- Tests con base de datos: `bash scripts/with-postgres.sh npm test`. E2E: `bash scripts/with-postgres.sh npx playwright test`.
