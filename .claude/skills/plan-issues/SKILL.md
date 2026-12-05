---
name: plan-issues
description: Dimensiona un problema o feature nueva y decide si se hace en esta sesión o se parte en issues de GitHub que los agentes de T3 Code resuelven solos en instabox. Usar al identificar un bug o feature para implementar, o cuando el usuario dice "armá los issues", "planificá esto" o "mandalo a los agentes".
---

# Dimensionar y repartir

Requiere un repo con `docs/issue-workflow.md` (hoy, `plotcash/twitch-predict`). En otro repo, decilo y no crees issues.

## 1. Entender

Mirá el código lo justo para saber qué módulos toca (CodeGraph primero). No diseñes la solución: eso lo hace cada worker. Buscá duplicados con `gh issue list --state all --search "<palabras>"` y `gh pr list`.

## 2. Decidir

**En esta sesión** si se cumple todo: un solo módulo, unos 5 archivos o menos, sin migración, sin tocar dinero, permisos ni contrato on-chain, y sin decisiones de diseño abiertas.

**Issues** en cualquier otro caso. Decí en una línea qué elegiste y por qué, y seguí. Preguntá solo si cambia el alcance de lo pedido. Si el usuario ya eligió, respetalo.

## 3. Partir

- Un issue es una entrega que se puede probar y mergear sola. Si algo grande no se puede partir bien, es un solo issue.
- **Dos issues que corren a la vez no editan los mismos archivos.** Si comparten un contrato (tipo, endpoint, migración), ese contrato va en un issue previo y los demás dependen de él.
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

## Módulos
Rutas que le pertenecen a este issue, y las que no debe tocar porque son de otro.

## Contexto
Enlaces, archivo:línea, decisiones que el usuario ya tomó.

Depende de: #12, #13   (o "ninguno")
```

`gh issue create --title "..." --body-file <archivo> --label complexity:medium --label agent:ready`

**El repo es público:** nada de secretos, datos de usuarios, IPs ni detalles explotables de una vulnerabilidad abierta. Un problema de seguridad explotable se resuelve en la sesión, no en un issue.

`agent:ready` arranca el trabajo en uno o dos minutos. No lo pongas si el usuario solo quería ver el plan.

## 5. Informar

Tabla con número enlazado, complejidad y dependencias. Aclarale al usuario que las preguntas de diseño le llegan al thread de cada issue en T3 Code.
