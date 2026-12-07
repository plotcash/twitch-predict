---
type: research-questions
task: issue-137-sesiones-vencen
---

# Research questions

## A. Sesiones en el backend
1. ¿Cómo se crea, se lee y se borra hoy una sesión de cuenta? Esquema completo de `plot_private.account_sessions` y tablas relacionadas (columnas, índices, FK, migraciones que las tocan), todas las funciones de `src/cloud/accounts.ts` y `src/cloud/database.ts` que leen o escriben sesiones, cómo se genera y hashea el token, cómo viaja (cookie, header, body, localStorage) y todos los llamadores de la lectura de sesión (incluido cualquier caché o lectura combinada en un solo round trip que exista por request).
2. ¿Qué devuelve la API cuando el token es inválido o no existe (status, cuerpo, códigos de error) en cada endpoint autenticado, y cómo maneja la web esa respuesta?
3. ¿Qué tareas periódicas o de limpieza existen (worker, timers, jobs, sweeps de otras tablas como `request_limits`), cómo se programan y cómo se testean? ¿Cómo se lee la configuración por variables de entorno (dónde se definen, se documentan y se validan; ejemplos de valores de duración/intervalo configurables)?
4. ¿Cómo se aplican las migraciones (runner, numeración, transacciones, despliegue con API y worker viejos corriendo) y qué patrones hay en migraciones previas que agregaron columnas a tablas existentes con datos?

## B. Web móvil
5. ¿Cómo maneja la web la sesión? Dónde se guarda el token, cómo se manda, qué pasa en logout, qué pasa hoy cuando una request devuelve no autenticado, y cómo es el flujo de login (pantallas, mensajes, rutas).
6. ¿Qué son las "operaciones pendientes guardadas por wallet" (dónde se guardan, con qué clave, cuándo se limpian) y qué pasa con ellas en logout o al perder la sesión?
7. ¿Cómo es la pantalla de perfil en `src/ui/mobile-app.tsx` (filas existentes, acciones como logout o desvincular, confirmaciones, componentes y estilos que usa)? Design system: tokens de color, tipografía, espaciado, botones destructivos, confirmaciones (`DESIGN.md`, `.agents/skills/responsive-design/SKILL.md`).

## C. Tests
8. ¿Cómo son los tests unitarios de identidad y sesiones (`tests/identity.test.ts`, helpers con base real, cómo se controla el tiempo/reloj en tests) y los E2E (`tests/*.e2e.ts`: cómo se crea una cuenta logueada, cómo se fija el viewport a 360 px, cómo se simulan dos dispositivos o dos sesiones)?

## Key Context Pointers
- Ticket: issue #137 (no leer para el research)
- `migrations/012-identity.sql`, `migrations/`
- `src/cloud/accounts.ts`, `src/cloud/database.ts`, `src/cloud/app.ts`, `src/cloud/worker.ts`, `src/cloud/server.ts`
- `src/ui/mobile-app.tsx`, `DESIGN.md`, `.agents/skills/responsive-design/SKILL.md`, `AGENTS.md`
- `tests/identity.test.ts`, `tests/*.e2e.ts`, `scripts/with-postgres.sh`, `playwright.config.*`
- Trabajo previo relacionado: `.humanlayer/tasks/issue-130-costo-fijo-request/` (lectura de sesión por request)
