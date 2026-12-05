# Workflow por issues

Un problema se convierte en uno o más issues; cada issue lo resuelve un agente en instabox hasta dejar una PR probada; vos la probás, das el OK y se mergea y despliega sola.

```text
Claude (skill rstack:plan-issues) ── chico ──► se hace en la sesión
        │ grande
        ▼
Issues: agent:ready + complexity:*
        │  dispatcher en instabox, cada minuto, sin límite de agentes
        ▼
Thread de T3 Code con su worktree (skill rstack:issue-worker)
  research → diseño → specs → implementación → review → tests ─┐
                 │ preguntas: agent:question        ▲── loop ───┘
                 ▼
PR + agent:review ──► la probás: npm run try-pr -- <PR>
        │ OK en el thread, o label merge:ok en la PR
        ▼
Merge queue de GitHub: prueba main + las PRs de adelante + esta, y mergea
        ▼
Release (Actions): imágenes en GHCR ──► la VM las baja y despliega ──► plot.cash
```

## Labels

| Label | Quién lo pone | Qué significa |
|---|---|---|
| `complexity:low` / `medium` / `high` | quien crea el issue | Elige el modelo: Sonnet 5.5 medium, Sonnet 5.5 high u Opus 5.5 high |
| `agent:ready` | quien crea el issue | Puede empezar. Espera a los issues de la línea `Depende de: #N` |
| `agent:running` | dispatcher | Trabajando |
| `agent:question` | agente | Espera tu respuesta en su thread |
| `agent:review` | agente | PR lista para probar |
| `agent:failed` | agente o dispatcher | No pudo terminar. Para reintentar: sacalo y poné `agent:ready` |
| `merge:ok` | vos, o el agente después de tu OK | Entra a la cola de merge si pasa el check PR demo. Un commit nuevo lo saca |
| `no-demo` | solo vos | La PR no necesita demostración: el check PR demo pasa sin capturas ni E2E |

`github-actions` te menciona en el issue en `question`, `review` y `failed`, así te llega la notificación de GitHub. `issue-factory add` crea los labels de complejidad y de estado; `merge:ok` y `no-demo` son propios de este repo (`gh label create merge:ok --color 0e8a16` y `gh label create no-demo --color bfdadc`).

## Piezas

| Pieza | Dónde |
|---|---|
| Dimensionar y crear issues | `rstack:plan-issues` |
| Etapas y loop | `rstack:issue-worker`, subagentes `rstack:factory-*` |
| Research y diseño (HumanLayer) | `rstack:rpi-research-design` |
| Lo propio de este repo (comandos, modelos, merge) | [Perfil rstack](#perfil-rstack), abajo |
| Artefactos de cada issue | `.humanlayer/tasks/issue-<N>-<slug>/` |
| Dispatcher | `issue-factory`, en [`ram4-dev/pstack` → `rstack/factory`](https://github.com/ram4-dev/pstack/tree/main/rstack/factory) |
| Lo que el repo necesita de la máquina de los agentes | `.rstack/machine-setup.sh` |
| CI, cola, release y avisos | `.github/workflows/` |
| Check PR demo (capturas o E2E) | `scripts/pr-demo.mjs`, `.github/workflows/pr-demo.yml` |
| Despliegue en la VM | `deploy/` |

Las skills y los subagentes vienen del plugin rstack (`claude plugin install rstack@cursor-plugins`, del marketplace `ram4-dev/pstack`). Cada subagente arranca con contexto vacío y recibe rutas, no conversación. Las specs en archivos son la fuente de verdad, y con `07-progreso.md` un thread cortado se retoma.

## Dispatcher (instabox)

El dispatcher es `issue-factory` de rstack: sirve para cualquier repo y cualquier VM. Su README explica la instalación y la config. En instabox:

```sh
git -C ~/pstack pull && node ~/pstack/rstack/factory/issue-factory.mjs install   # instalar o actualizar
node ~/.local/share/issue-factory/issue-factory.mjs add plotcash/twitch-predict --path /data/home/projects/twitch-predict
systemctl --user enable --now issue-factory.timer      # arrancar
systemctl --user disable --now issue-factory.timer     # pausar
journalctl --user -u issue-factory -f                  # ver qué hace
DRY_RUN=1 node ~/.local/share/issue-factory/issue-factory.mjs run
```

- Solo toma issues escritos por `ram4-dev` (el `owner` del repo en la config). El repo es público, pero solo quien tiene escritura puede poner labels.
- Si un thread se corta, lo continúa hasta 3 veces y después marca `agent:failed`.
- Al cerrarse el issue borra el worktree, salvo que tenga cambios sin commitear.
- Los E2E usan el puerto fijo 1358: `scripts/with-postgres.sh` hace que dos agentes esperen su turno.

## Merge y despliegue

`main` tiene un ruleset con la merge queue nativa de GitHub y los tres jobs de `ci.yml` como checks requeridos. `labels.yml` hace de puente con el label:

- `merge:ok` encola la PR (`gh pr merge --auto`; si los checks siguen corriendo, entra cuando pasan), solo si pasa el check PR demo: si no, saca el label y comenta qué falta. También podés encolarla desde la PR con *Merge when ready*.
- La cola corre `ci.yml` (evento `merge_group`) sobre el commit que va a quedar en `main`, mergea y cierra los issues de su `Closes #N`.
- Si falla, GitHub la saca de la cola; el workflow saca `merge:ok` y avisa. Sacar `merge:ok` a mano o subir un commit también la saca.

### Check PR demo

Una PR tiene que mostrar que funciona. El check `PR demo` (`pr-demo.yml`, reglas en `scripts/pr-demo.mjs`) pasa si se cumple al menos una de estas condiciones:

- el cuerpo tiene al menos una imagen embebida, `![…](…)` o `<img>` (no cuentan las que están en comentarios o bloques de código);
- la PR agrega o modifica algún `tests/**/*.e2e.ts`: el job `Playwright` de `ci.yml` es la prueba de que corrió.

Queda exenta si todos sus archivos están en `docs/`, `.humanlayer/`, `.claude/`, `.github/` o son `*.md`, o si tiene el label `no-demo`, que pone solo el dueño. Se re-evalúa al editar el cuerpo, cambiar labels o subir commits. Sin demo, `merge:ok` no la encola, y si pierde la demo estando aprobada, sale de la cola con un comentario. El check no está entre los requeridos del ruleset: para sumarlo, agregá `PR demo`, que también corre en la cola.

Los admins pueden saltear el ruleset para una emergencia; ese merge también se despliega.

Todo lo que entra a `main` se publica, también un merge manual. La VM `apps-prod` corre `deploy/plot-deploy.sh` cada minuto:

1. Baja la versión `production` de `ghcr.io/plotcash/plot-web`, sin login: los paquetes `plot` y `plot-web` tienen que ser públicos. GitHub no tiene credenciales del servidor.
2. Solo avanza sobre `main`: si lo que corre no es un ancestro, no toca nada.
3. Si hay migraciones nuevas, hace un backup en `/data/backups/plot-cutover-<sha>`.
4. Actualiza API y worker, espera que estén sanos y después la web. Si algo falla, vuelve a la versión anterior y no reintenta ese commit.

Las migraciones no se deshacen: tienen que funcionar con el código anterior. Variables nuevas y cambios del programa on-chain siguen siendo manuales, **antes** de dar el OK.

Instalar en la VM (root): copiar `plot-deploy.sh` a `/usr/local/bin/` y las unidades a `/etc/systemd/system/`, probar con `plot-deploy.sh --check`, y después `systemctl enable --now plot-deploy.timer`. Por último, `gh variable set PLOT_AUTO_DEPLOY --body true` para que el release espere y avise en la PR.

Para volver atrás: revertí la PR. Si es urgente, pausá el timer y levantá la imagen anterior, que queda en la VM.

## Perfil rstack

Lo que las skills de rstack leen de este repo. Las claves están en `rstack/skills/issue-worker/perfil.md`.

| Clave | Valor |
|---|---|
| dueño | `ram4-dev` |
| labels | listo `agent:ready` · trabajando `agent:running` · pregunta `agent:question` · review `agent:review` · falló `agent:failed` |
| complejidad | `complexity:low` (un módulo, patrón existente, sin decisiones): Sonnet 5.5 medium · `complexity:medium` (varios archivos o capas, alguna decisión): Sonnet 5.5 high · `complexity:high` (dinero, concurrencia, seguridad, on-chain, migraciones delicadas o arquitectura nueva): Opus 5.5 high |
| modelos por etapa | Research: haiku / sonnet / sonnet · Diseño y specs: sonnet / opus / opus · Implementación: sonnet / sonnet / opus · Review: opus siempre · Tests: sonnet siempre (low / medium / high) |
| preparar | `npm ci` |
| verificar | `npm run typecheck && npm run lint && npm run build` · unitarios: `bash scripts/with-postgres.sh npm test` (un archivo: `bash scripts/with-postgres.sh npx tsx --test <archivo>`) · E2E: `INSTABOX_HEADLESS=1 bash scripts/with-postgres.sh npx playwright test`, en `tests/*.e2e.ts` |
| UI | Primero 360 px y también 320 px; leer `AGENTS.md`, `DESIGN.md` y `.agents/skills/responsive-design/SKILL.md`; capturas en `test-results/issue/` |
| probar la PR | `npm run try-pr -- <PR>` más los pasos en pantalla. La PR lista los **pasos manuales de despliegue** (variables nuevas, programa on-chain) o "ninguno". **Demostración obligatoria:** el cuerpo lleva capturas embebidas (`![…](…)` o `<img>`; antes y después si cambia la UI) o la PR agrega o modifica un `tests/**/*.e2e.ts`; si no, falla el check `PR demo` y `merge:ok` no la encola (ver [Check PR demo](#check-pr-demo)). El label `no-demo` lo pone solo el dueño, nunca el agente |
| merge | Solo con el OK de `ram4-dev` en el thread después de ver la PR: `gh pr edit <PR> --add-label merge:ok`. La merge queue la prueba sobre `main`, mergea y despliega en plot.cash. Si sale de la cola, arreglar la causa y pedir el OK de nuevo |
| checks a ignorar | `Vercel`, si aparece (cuenta bloqueada) |
| prohibido | `npm run test:live` (gasta fondos de devnet) · pushear cambios en `.github/workflows/` (la máquina de los agentes no puede: es un bloqueo) · producción y secretos |
| riesgo alto | Dinero, permisos, seguridad, contrato on-chain y migraciones (tienen que funcionar con el código anterior) |

El repo es público: los issues no llevan secretos, datos de usuarios, IPs ni detalles explotables de una vulnerabilidad abierta. Un problema de seguridad explotable se resuelve en la sesión, no en un issue.
