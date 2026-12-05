#!/usr/bin/env bash
# Creates or updates the labels of the issue workflow.
set -euo pipefail
label(){ gh label create "$1" --color "$2" --description "$3" --force; }
label complexity:low    c2e0c6 "Coordina Sonnet 5.5 con esfuerzo medio"
label complexity:medium fbca04 "Coordina Sonnet 5.5 con esfuerzo alto"
label complexity:high   d93f0b "Coordina Opus 5.5 con esfuerzo alto"
label agent:ready    0e8a16 "Un agente lo toma en cuanto haya lugar"
label agent:running  1d76db "Un agente está trabajando"
label agent:question d876e3 "El agente espera una respuesta de diseño"
label agent:review   5319e7 "PR lista para que la pruebe el dueño"
label agent:failed   b60205 "El agente no pudo terminar"
label merge:ok       0e8a16 "Aprobada por el dueño: entra a la cola de merge y se despliega"
label no-demo        bfdadc "Lo pone el dueño: la PR no necesita capturas ni E2E para pasar el check PR demo"
