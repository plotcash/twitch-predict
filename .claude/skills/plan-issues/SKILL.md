---
name: plan-issues
description: Dimensiona un problema o feature nueva y decide si se hace en esta sesión o se parte en issues de GitHub que los agentes de T3 Code resuelven solos en instabox. Decide cuántos issues según quién es dueño de cada estado, con el contrato compartido como código. Usar al identificar un bug o feature para implementar, o cuando el usuario dice "armá los issues", "planificá esto" o "mandalo a los agentes".
---

# Dimensionar y repartir

Requiere un repo con `docs/issue-workflow.md` (hoy, `plotcash/twitch-predict`). En otro repo, decilo y no crees issues.

Adaptado de pstack de poteto (`cursor/plugins/pstack`, MIT): el playbook Multi-phase plan y el checkpoint de paralelismo del playbook Feature.

## 1. Entender

Mirá el código lo justo para saber qué módulos toca y **quién es dueño de cada estado que cambia**: el módulo que lo escribe (CodeGraph primero). No diseñes la implementación: eso lo hace cada worker. Buscá duplicados con `gh issue list --state all --search "<palabras>"` y `gh pr list`.

Si una duda se resuelve corriendo algo en pocos minutos (si el bug ya pasa en `main`, qué devuelve una API), corrélo antes de partir. Al usuario preguntale solo decisiones de producto que ninguna prueba resuelve.

## 2. Decidir

**En esta sesión** si se cumple todo: un solo módulo, unos 5 archivos o menos, sin migración, sin tocar dinero, permisos ni contrato on-chain, y sin decisiones de diseño abiertas.

**Issues** en cualquier otro caso. Decí en una línea qué elegiste y por qué, y seguí. Preguntá solo si cambia el alcance de lo pedido. Si el usuario ya eligió, respetalo.

## 3. Partir

**Un cambio acoplado tiene un solo dueño.** Si dos partes escriben el mismo estado, o una no se puede probar sin la otra, van en el mismo issue aunque toquen muchos archivos. Partí solo por costuras: partes con dueños distintos que se mergean y se prueban solas, cada una con su propia evidencia.

Antes de crear, escribí estos cuatro puntos. Van en el informe. Si uno no aplica, dejalo con `n/a: <motivo>`:

1. **Lo que bloquea.** El contrato o la base que las demás partes necesitan.
2. **Trabajo independiente.** Qué partes no comparten archivos ni estado.
3. **Estado compartido.** Para cada estado que tocan dos partes, quién es el dueño. Un solo issue lo escribe; los demás usan su API o publican un hecho que el dueño procesa. Un mismo estado nunca se reparte entre issues.
4. **La partición más chica.** Si un solo issue es lo mejor, decí por qué. Es el caso normal.

### Contrato primero, como código

Si dos issues dependen de una interfaz común, el contrato es un issue previo que entrega **código**, no un documento: tipos, firmas y tests que fijan sus reglas. Los demás llevan `Depende de: #N` y arrancan cuando se mergea. Sus criterios de aceptación exigen:

- estados como uniones de tipos, nunca un `string` suelto ni booleanos combinados;
- los errores y los casos en que no hace nada, como parte del valor de retorno;
- un `requestId` en toda operación que se pueda reintentar;
- ningún `any` ni `TODO` en la interfaz.

Si el contrato es tan chico que separarlo cuesta más de lo que ahorra, todo va en un issue.

### Orden

- Lo más incierto primero: si un supuesto puede tirar abajo el plan, el issue que lo prueba va antes.
- Sacar antes de agregar: si borrar o simplificar destraba al resto, va en un issue previo.
- Una API nueva migra a quienes la llaman y borra la vieja en el mismo issue. No partas "agregar" y "quitar lo viejo": entre medio queda código de compatibilidad.

### Límites

- Dos issues que corren a la vez no editan los mismos archivos.
- Como máximo una migración entre los issues que corran en paralelo: los números chocan.
- Preferí pocos issues: cada uno paga su research, review y tests.

| Label | Cuándo | Modelo del coordinador |
|---|---|---|
| `complexity:low` | Un módulo, patrón existente, sin decisiones | Sonnet 5.5, medium |
| `complexity:medium` | Varios archivos o capas, alguna decisión | Sonnet 5.5, high |
| `complexity:high` | Dinero, concurrencia, seguridad, on-chain, migraciones delicadas o arquitectura nueva | Opus 5.5, high |

## 4. Crear

Creá primero los que no dependen de nadie, para tener sus números. El cuerpo va en un archivo temporal:

```markdown
## Problema
Qué pasa hoy y a quién le afecta. Con evidencia.

## Resultado esperado
Comportamiento observable. Sin dictar la implementación.

## Criterios de aceptación
- [ ] ...

## Módulos y estado
Rutas que le pertenecen a este issue y el estado del que es dueño. Lo que no debe tocar porque es de otro, y qué API o contrato usa para pedirle cambios.

## Contexto
Enlaces, archivo:línea, decisiones que el usuario ya tomó.

Depende de: #12, #13   (o "ninguno")
```

`gh issue create --title "..." --body-file <archivo> --label complexity:medium --label agent:ready`

**El repo es público:** nada de secretos, datos de usuarios, IPs ni detalles explotables de una vulnerabilidad abierta. Un problema de seguridad explotable se resuelve en la sesión, no en un issue.

`agent:ready` arranca el trabajo en uno o dos minutos. No lo pongas si el usuario solo quería ver el plan.

## 5. Informar

Tabla con número enlazado, complejidad y dependencias. Debajo, los cuatro puntos del paso 3 y, con más de dos issues, el grafo de dependencias. Aclarale al usuario que las preguntas de diseño le llegan al thread de cada issue en T3 Code.
