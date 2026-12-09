# Reviews de agentes en el CI

Cada PR que no es draft tiene dos reviews, cada una con su propio workflow y su propio check:

- `Codex review` (`.github/workflows/codex-review.yml`, check `Codex / review`): informativa, no bloquea el merge.
- `Gemini review` (`.github/workflows/gemini-review.yml`, check `Gemini / review`): usa Gemini a través de la CLI de Antigravity (`agy`). `Gemini / review` es un check requerido del ruleset de `main`, así que una PR solo se mergea con una review de Gemini sobre su commit head.

Los dos llaman a `.github/workflows/agent-review.yml`, que tiene el prompt, el control de credenciales y la publicación. Esas piezas viven en `.github/workflows/` porque los agentes de issue-factory pueden pushear cualquier ruta salvo esa. Cada review deja un comentario en la PR, que dice el modelo usado y se actualiza en cada push. Los hallazgos son orientativos.

## Review omitida por cuota

Si `agy` sale con código 3 y sin salida, y su stderr trae un error `RESOURCE_EXHAUSTED` con código 429, el job pasa y el comentario dice `Review de Gemini omitida: cuota agotada hasta <fecha>` (la fecha sale del "Resets in" del error, si viene). Ese comentario lleva las mismas líneas de marcador que una review, así que la merge queue lo acepta, pero no dice "Sin hallazgos": la PR se mergeó sin review de Gemini. Cualquier otro error de `agy`, o una salida vacía, sigue fallando el job.

Antes de publicar, el workflow exige que la salida de la review (Codex o Gemini) tenga la sección `### Veredicto`; si no, el paso falla y no publica nada.

## Merge queue

En la queue, `Gemini / review` no vuelve a revisar: pasa si la PR encolada tiene un comentario de Gemini cuya línea `<!-- ai-review-sha:<sha> -->` coincide con su head. Si la review de Gemini falló, volvé a correr el workflow `Gemini review` desde la PR. Las PRs desde forks no reciben review y el check falla: solo se mergean con bypass de un admin. Los admins del repo pueden saltear el ruleset en una emergencia.

## Dónde corren

En el runner self-hosted `oracle-agents-review` (label `ai-review`), que es un servicio systemd en `oracle-agents` con el usuario `reviewer`, en `~/actions-runner`. Ese usuario no tiene sudo ni acceso a `/home/agents`. El mismo usuario corre otro runner, de `ram4-dev/r4code`, en `~/actions-runner-r4code`. Las dos CLIs usan las sesiones de cuenta iniciadas ahí, no API keys:

- Codex: `~/.npm-global/bin/codex`, con la sesión de ChatGPT en `~/.codex/auth.json`.
- Gemini: `~/.local/bin/agy` (CLI de Antigravity), con la sesión de Google en `~/.gemini/antigravity-cli/`.

El repo es público. Por eso el job no corre en PRs desde forks y el repo pide aprobación antes de correr workflows de cualquier colaborador externo (`approval_policy: all_external_contributors`). No lo bajes: un fork podría apuntar su propio workflow a este runner.

## Mantenimiento

- Volver a iniciar sesión: `ssh -t oracle-agents sudo -u reviewer -i codex login --device-auth` y `ssh -t oracle-agents sudo -u reviewer -i agy`.
- Actualizar las CLIs: `sudo -u reviewer -i npm i -g @openai/codex` y `sudo -u reviewer -i agy update`.
- Estado del runner: `sudo systemctl status actions.runner.plotcash-twitch-predict.oracle-agents-review`.
- Modelos: Codex usa el de su CLI y Gemini usa `gemini-4-neon-high`; el título de cada comentario dice cuál se usó. Para cambiarlos, usá las variables del repo `CODEX_REVIEW_MODEL` y `GEMINI_REVIEW_MODEL`. `sudo -u reviewer -i agy models` lista los de Gemini.

## Aislamiento de agy

`agy` carga las personalizaciones de su workspace (el directorio actual, el repo git que lo contiene y cada `--add-dir`). Por eso el workflow lo corre desde un directorio vacío fuera del checkout, sin `--add-dir`, y el agente lee la PR por ruta absoluta. No muevas el directorio de trabajo de `agy` dentro del checkout. Codex no carga la configuración de un proyecto que no marcaste como confiable; no uses `--trust` en el workflow.

En modo headless, `agy` rechaza cualquier permiso que no esté permitido en `--settings` y termina con código 0 sin salida. El workflow solo le permite leer el checkout (`read_file` sobre su ruta), niega escribir, correr comandos, leer URLs y MCP, y falla si la respuesta llega vacía.

## Credenciales en la respuesta

Codex corre en su sandbox de solo lectura y agy no puede escribir archivos ni correr comandos, pero ninguno de los dos tiene prohibido leer `/home/reviewer`, donde están las sesiones y las credenciales de los runners. Una inyección de prompt en una PR podría pedirle a un agente que cite alguna. Por eso, antes de mostrar la salida de un agente en el log o de publicarla, el workflow busca en la respuesta cualquier token de esos archivos (los de cada `~/actions-runner*`), o cualquier fragmento de 16 caracteres de uno, también después de quitar espacios y puntuación. Las URLs de esos archivos, como el endpoint OAuth público del runner, no cuentan. Si encuentra uno, no publica la review y el job falla. Un token codificado (por ejemplo en base64) pasaría el control: reduce la fuga, no es un límite de seguridad.
