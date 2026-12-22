# Workflow por issues

Un problema se convierte en uno o más issues; cada issue lo resuelve un agente en la VPS de OVH (`ovh-agents`) hasta dejar una PR probada; el agente la encola y, si pasa todo el CI, se mergea y despliega sola.

```text
Claude (skill rstack:plan-issues) ── chico ──► se hace en la sesión
        │ grande
        ▼
Issues: agent:ready + complexity:*
        │  dispatcher en ovh-agents, cada minuto, sin límite de agentes
        ▼
Thread de T3 Code con su worktree (skill rstack:issue-worker)
  research → diseño → specs → implementación → review → tests ─┐
                 │ preguntas: agent:question        ▲── loop ───┘
                 ▼
PR + agent:review, y el agente la encola (gh pr merge --auto)
        ▼
Merge queue de GitHub: corre el CI sobre main + las PRs de adelante + esta, y mergea si pasa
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
| `agent:review` | agente | PR abierta y en la cola de merge (o esperándote, si tiene pasos manuales de despliegue) |
| `agent:failed` | agente o dispatcher | No pudo terminar. Para reintentar: sacalo y poné `agent:ready` |
| `no-demo` | solo vos | La PR no necesita demostración: el check PR demo pasa sin capturas ni E2E |

`github-actions` te menciona en el issue en `question`, `review` y `failed`, así te llega la notificación de GitHub. `issue-factory add` crea los labels de complejidad y de estado; `no-demo` es propio de este repo (`gh label create no-demo --color bfdadc`).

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

## Dispatcher (ovh-agents)

El dispatcher es `issue-factory` de rstack: sirve para cualquier repo y cualquier VM. Su README explica la instalación y la config. Corre en la VPS de OVH `ovh-agents`, como el usuario `agents` (`ssh ovh-agents`, después `sudo -iu agents`), junto con otros repos de la misma config:

```sh
set -a; . ~/.config/agents.env; set +a                 # token de Claude, lo pide install
git -C ~/pstack pull && node ~/pstack/rstack/factory/issue-factory.mjs install   # instalar o actualizar
node ~/.local/share/issue-factory/issue-factory.mjs add plotcash/twitch-predict --path /home/agents/projects/twitch-predict --owner ram4-dev
systemctl --user enable --now issue-factory.timer      # arrancar
systemctl --user disable --now issue-factory.timer     # pausar (todos los repos de la máquina)
journalctl --user -u issue-factory -f                  # ver qué hace
DRY_RUN=1 node ~/.local/share/issue-factory/issue-factory.mjs run
```

- Un solo dispatcher por repo: si se mueve de máquina, primero apagá el timer en la vieja y esperá a que no quede ningún issue en `agent:running` (la otra máquina no encuentra su thread y lo marca `agent:failed`). Antes corría en instabox, hoy apagado.
- `agents` no tiene sudo: `.rstack/machine-setup.sh` se corre a mano desde `ubuntu`.
- Solo toma issues escritos por `ram4-dev` (el `owner` del repo en la config). El repo es público, pero solo quien tiene escritura puede poner labels.
- Si un thread se corta, lo continúa hasta 3 veces y después marca `agent:failed`.
- Al cerrarse el issue borra el worktree, salvo que tenga cambios sin commitear.
- Los E2E usan el puerto fijo 1358: `scripts/with-postgres.sh` hace que dos agentes esperen su turno.

## Merge y despliegue

`main` tiene un ruleset con la merge queue nativa de GitHub. Los checks requeridos son los tres jobs de `ci.yml` y `PR demo`: ese CI es el que decide si algo entra, sin OK humano. Si no alcanza para confiar en un merge, se agrega al CI.

- El worker abre la PR en borrador y el Captain la encola cuando tiene el `PASS` del verifier, con `gh pr merge <PR> --merge --auto` (si los checks siguen corriendo, entra cuando pasan). Vos también podés encolarla con *Merge when ready*, o frenarla sacándola de la cola.
- Hay que encolar con una cuenta de persona (la tuya, que usan los agentes), no con el `GITHUB_TOKEN` de un workflow: GitHub no corre workflows para lo que hace ese token, y la PR quedaría esperando checks hasta el timeout de 60 minutos.
- La cola corre `ci.yml` y `pr-demo.yml` (evento `merge_group`) sobre el commit que va a quedar en `main`, mergea y `labels.yml` cierra los issues de su `Closes #N`.
- Si falla, GitHub la saca de la cola y `labels.yml` avisa por qué. Un commit nuevo también la saca; con el auto-merge prendido, vuelve a entrar cuando pasan los checks.

### Check PR demo

Una PR tiene que mostrar que funciona. El check `PR demo` (`pr-demo.yml`, reglas en `scripts/pr-demo.mjs`) pasa si se cumple al menos una de estas condiciones:

- el cuerpo tiene al menos una imagen embebida, `![…](…)` o `<img>` (no cuentan las que están en comentarios o bloques de código);
- la PR agrega o modifica algún `tests/**/*.e2e.ts`: el job `Playwright` de `ci.yml` es la prueba de que corrió.

Queda exenta si todos sus archivos están en `docs/`, `.humanlayer/`, `.claude/`, `.github/` o son `*.md`, o si tiene el label `no-demo`, que pone solo el dueño. Se re-evalúa al editar el cuerpo, cambiar labels o subir commits. Es un check requerido del ruleset y también corre en la cola: sin demo no se mergea. Si la pierde mientras espera para entrar, sale con un comentario.

Los admins pueden saltear el ruleset para una emergencia; ese merge también se despliega.

Todo lo que entra a `main` se publica, también un merge manual. La VM `apps-prod` corre `deploy/plot-deploy.sh` cada minuto:

1. Baja la versión `production` de `ghcr.io/plotcash/plot-web`, sin login: los paquetes `plot` y `plot-web` tienen que ser públicos. GitHub no tiene credenciales del servidor.
2. Solo avanza sobre `main`: si lo que corre no es un ancestro, no toca nada.
3. Si hay migraciones nuevas, hace un backup en `/data/backups/plot-cutover-<sha>`.
4. Actualiza API y worker, espera que estén sanos y después la web. Si algo falla, vuelve a la versión anterior y no reintenta ese commit.

Las migraciones no se deshacen: tienen que funcionar con el código anterior. Variables nuevas y cambios del programa on-chain siguen siendo manuales y el CI no los ve: una PR que los necesita no se encola hasta que estén hechos.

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
| verificar | `npm run typecheck && npm run lint && npm run build` · unitarios: `bash scripts/with-postgres.sh npm test` (un archivo: `bash scripts/with-postgres.sh npx tsx --test <archivo>`) · E2E: `bash scripts/with-postgres.sh npx playwright test`, en `tests/*.e2e.ts` |
| UI | Primero 360 px y también 320 px; leer `AGENTS.md`, `DESIGN.md` y `.agents/skills/responsive-design/SKILL.md`; capturas en `test-results/issue/` |
| probar la PR | `npm run try-pr -- <PR>` más los pasos en pantalla. La PR lista los **pasos manuales de despliegue** (variables nuevas, programa on-chain) o "ninguno". **Demostración obligatoria:** el cuerpo lleva capturas embebidas (`![…](…)` o `<img>`; antes y después si cambia la UI) o la PR agrega o modifica un `tests/**/*.e2e.ts`; si no, falla el check `PR demo` y la cola no la mergea (ver [Check PR demo](#check-pr-demo)). El label `no-demo` lo pone solo el dueño, nunca el agente |
| merge | Encola el Captain, sin esperar OK, con el `PASS` del verifier en el HEAD actual y la PR ya en lista: `gh pr merge <PR> --merge --auto`. La merge queue corre todo el CI requerido sobre `main`, mergea y despliega en plot.cash. Si sale de la cola, arreglar la causa, pushear y volver a encolar. Excepción: si la PR tiene **pasos manuales de despliegue** (variables nuevas, programa on-chain), no la encoles; dejá `agent:review` y esperá a `ram4-dev` |
| checks a ignorar | `Vercel`, si aparece (cuenta bloqueada) |
| checks solo en lista | `Gemini / review`: no corre en un borrador; arranca al pasar la PR a lista |
| prohibido | `npm run test:live` (gasta fondos de devnet) · pushear cambios en `.github/workflows/` (la máquina de los agentes no puede: es un bloqueo) · producción y secretos |
| riesgo alto | Dinero, permisos, seguridad, contrato on-chain y migraciones (tienen que funcionar con el código anterior) |

### Desbloqueo automático (`agent:ready`)

Las dependencias entre issues usan las nativas de GitHub (*Blocked by* / *Blocking*). Cuando un issue se cierra como **completado**, `.github/workflows/auto-ready.yml` (reglas en `scripts/auto-ready.mjs`, tests en `tests/auto-ready.test.ts`) revisa cada issue que bloqueaba y, si todos sus bloqueantes están cerrados, le pone `agent:ready` y comenta una sola vez: "Unblocked: all blockers closed (last: #N). Labeled agent:ready automatically."

- Cerrar como *not planned* no desbloquea nada (queda en el log del run).
- No toca PRs, issues cerrados ni issues que ya tienen `agent:ready`, `agent:running`, `agent:review`, `agent:question`, `agent:failed`, `stretch` o `no-auto-ready`. Para que un issue bloqueado no arranque solo, poné `stretch` o `no-auto-ready`.
- Es idempotente: re-correrlo no duplica label ni comentario. Re-corrida manual: *Actions → Auto ready → Run workflow* con el número del issue cerrado; vacío revisa todos los issues abiertos con bloqueantes cerrados.
- Solo usa `GITHUB_TOKEN` (`issues: write`, `contents: read`). El dispatcher lee los labels, así que no importa que ese token no dispare otros workflows.
- Los issues `hackathon:coingecko` siguen apuntando a la branch `coingecko`, no a `main`: el label no cambia la base de la PR.

El repo es público: los issues no llevan secretos, datos de usuarios, IPs ni detalles explotables de una vulnerabilidad abierta. Un problema de seguridad explotable se resuelve en la sesión, no en un issue.
