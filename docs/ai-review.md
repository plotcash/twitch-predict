# Reviews de agentes en el CI

`.github/workflows/ai-review.yml` corre dos reviews en cada PR que no es draft, cada una en su propio job: `Codex review` y `Gemini review`, que usa Gemini a través de la CLI de Antigravity (`agy`). Cada una deja un comentario en la PR y lo actualiza en cada push. Los hallazgos son orientativos, pero para mergear hace falta al menos una review, de Codex o de Gemini, sobre el commit head de la PR. El prompt y el control de credenciales están dentro del workflow, porque los agentes de issue-factory pueden pushear cualquier ruta salvo `.github/workflows/`.

## Gate requerido

El job `AI review` del mismo workflow es un check requerido del ruleset de `main`. Busca en la PR los comentarios de review de `github-actions[bot]` cuya línea `<!-- ai-review-sha:<sha> -->` coincide con el head actual, y falla si no hay ninguno. En la merge queue las reviews no se repiten: el gate mira las del head de la PR encolada. Si fallaron las dos (cuota, VM caída), volvé a correr el workflow desde la PR. Si siguen fallando, la PR no se mergea hasta que vuelva alguna de las dos.

## Dónde corren

En el runner self-hosted `oracle-agents-review` (label `ai-review`), que es un servicio systemd en `oracle-agents` con el usuario `reviewer`. Ese usuario no tiene sudo ni acceso a `/home/agents`. Las dos CLIs usan las sesiones de cuenta iniciadas ahí, no API keys:

- Codex: `~/.npm-global/bin/codex`, con la sesión de ChatGPT en `~/.codex/auth.json`.
- Gemini: `~/.local/bin/agy` (CLI de Antigravity), con la sesión de Google en `~/.gemini/antigravity-cli/`.

El repo es público. Por eso el job no corre en PRs desde forks y el repo pide aprobación antes de correr workflows de cualquier colaborador externo (`approval_policy: all_external_contributors`). No lo bajes: un fork podría apuntar su propio workflow a este runner.

## Mantenimiento

- Volver a iniciar sesión: `ssh -t oracle-agents sudo -u reviewer -i codex login --device-auth` y `ssh -t oracle-agents sudo -u reviewer -i agy`.
- Actualizar las CLIs: `sudo -u reviewer -i npm i -g @openai/codex` y `sudo -u reviewer -i agy update`.
- Estado del runner: `sudo systemctl status actions.runner.plotcash-twitch-predict.oracle-agents-review`.
- Modelos: Codex usa el de su CLI y Gemini usa `gemini-4-neon-xhigh`; el título de cada comentario dice cuál se usó. Para cambiarlos, usá las variables del repo `CODEX_REVIEW_MODEL` y `GEMINI_REVIEW_MODEL`. `sudo -u reviewer -i agy models` lista los de Gemini.

## Credenciales en la respuesta

Codex corre en su sandbox de solo lectura y agy no puede escribir archivos ni correr comandos, pero ninguno de los dos tiene prohibido leer `/home/reviewer`, donde están las sesiones y las credenciales del runner. Una inyección de prompt en una PR podría pedirle a un agente que cite alguna. Por eso, antes de mostrar la salida de un agente en el log o de publicarla, el workflow busca en la respuesta cualquier token de esos archivos, o cualquier fragmento de 16 caracteres de uno. Si encuentra uno, no publica la review y el job falla.
