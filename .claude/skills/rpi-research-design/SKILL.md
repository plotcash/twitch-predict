---
name: rpi-research-design
description: Flujo RPI de HumanLayer (research questions → research → design discussion) adaptado a Claude Code/T3 Code. Usar cuando el usuario pide "el flujo de investigación y design de HumanLayer", un plan de diseño con RPI, o resolver las preguntas de un design discussion en .humanlayer/tasks/.
---

# RPI: Research → Design Discussion (HumanLayer, adaptado)

Fuente: `humanlayer/humanlayer` → `apps/riptide-rpi-claude-plugin/skills/{create-research-questions,create-research,create-design-discussion}` (leer con `gh api repos/humanlayer/humanlayer/contents/<path> --jq .content | base64 -d` si hace falta el texto original).

## Artefactos

Directorio de tarea: `.humanlayer/tasks/<task-slug>/` (o `ENG-XXXX-slug`). Listar con `ls -La` (puede ser symlink; no usar Glob/Grep ahí). Prefijo `NN-` cronológico.

1. `ticket.md` — pedido del usuario, tal cual.
2. `01-research-questions-<slug>.md` — frontmatter `type: research-questions`; 2–8 preguntas **descriptivas** ("cómo funciona X", nunca "cómo deberíamos"), sin filtrar la tarea; sección **Key Context Pointers** (links, repos, libs, paths verbatim). Si hay UI, incluir preguntas del design system (colores hex, tipografía, espaciado, theming).
3. `02-research-<slug>.md` — sólo estado actual, sin recomendaciones. No leer el ticket. Frontmatter: `date, git_commit, branch, repository, topic, type: research, tags, status`. Secciones: Research Question, Research Methodology (verbatim), Summary, Detailed Findings (headers = takeaways, citas `file:line-range`, tablas/mermaid/call-trees, "Testing patterns" por sección), Code References, Architecture Documentation, Open Questions.
4. `03-design-discussion-<slug>.md` — frontmatter `task, type: design-discussion, repo, branch, sha`. Secciones: Summary of change request, Current State (UX, sin paths), Desired End State, What we're not doing, Proposed End State Architecture (diagramas/diff según show-me), Design Questions (opciones + Recommendation), Resolved Design Questions (vacío al inicio), Patterns to follow (snippets actual + propuesto).

## Subagentes

Roles RPI → agentes disponibles: codebase-locator/analyzer/pattern-finder → `general-purpose` (o `Explore` para localizar), web-search-researcher → `general-purpose` con instrucción de devolver links. 2–6 agentes en paralelo, agrupando preguntas por área. Seguir CLAUDE.md (CodeGraph primero). Esperar a todos antes de sintetizar.

## Reglas de design questions

- Escribir TODAS en estado abierto; nunca auto-resolver.
- **Preguntar las design questions con la UI de T3 Code: tool `AskUserQuestion`** (no listarlas sólo en texto):
  - Máx 4 preguntas por llamada → tandas en orden de dependencia (las que condicionan a otras, primero).
  - Cada pregunta autocontenida (el usuario puede ver sólo el diálogo): nombrar la Q (`Q1 · …`), el contexto clave en una frase.
  - 2–4 opciones; la recomendada primero con sufijo `(Recommended)`; `description` con el trade-off. `header` ≤ 12 chars.
  - Usar `preview` sólo si comparar snippets/diagramas ayuda.
- Si una respuesta es una pregunta o pedido de aclaración (no una opción), **no resolver**: explicar con `mcp__t3-code__send_to_user` (tabla/diagrama breve, citando fuentes y separando lo documentado de lo inferido), verificar el dato si hace falta, y volver a preguntar con `AskUserQuestion` ajustando opciones/recomendación a lo aprendido.
- Si la respuesta pide revisar contexto externo (p. ej. "bajate main"), hacerlo (`git fetch`, sin mergear ni tocar el working tree), reportar qué encontraste y re-preguntar con ese dato.
- Con cada respuesta: mover la pregunta a **Resolved Design Questions** con `opción elegida - rationale - patrón/pseudocódigo` y un resumen de opciones descartadas. Si la respuesta es "Other"/notas, registrar la decisión tal cual y, si cambia otras preguntas, actualizarlas.
- Al resolver todas: actualizar Proposed End State Architecture para reflejar decisiones y sugerir la siguiente fase (`create-structure-outline`).

## Precedencia

design discussion > research > ticket.

## Respuesta final

Status (documentos con link absoluto, cantidad de preguntas abiertas), Patterns to Follow, decisiones/preguntas pendientes, Next Steps. Sin resumen extra.
