#!/usr/bin/env bash
# Explores the app with Bombadil (property-based UI testing) against the E2E server.
# Needs PLOT_TEST_DATABASE_URL, so run it through with-postgres:
#   bash scripts/with-postgres.sh bash scripts/bombadil.sh            # 3 minutes
#   BOMBADIL_TIME_LIMIT=30m bash scripts/with-postgres.sh bash scripts/bombadil.sh
# Exit code: 0 ok, 2 a property was violated, anything else is an error.
# Then: npx bombadil browser inspect bombadil-output/run.trace
set -uo pipefail
origin=http://twitch-predict.localhost:1358
out=${BOMBADIL_OUTPUT:-bombadil-output/run.trace}
mkdir -p "$(dirname "$out")"

log="${out%.trace}.server.log"
rm -f .e2e-fixtures/server.pid
npx tsx scripts/e2e-server.ts >"$log" 2>&1 &
server=$!
# npx does not pass signals on to the server on Linux, so stop the process that wrote the pid file
# and wait until port 1358 is free for the next run.
stop(){
  local pid; pid=$(cat .e2e-fixtures/server.pid 2>/dev/null) && kill -TERM "$pid" 2>/dev/null
  for _ in $(seq 30); do curl -sf -m 1 "$origin/api/health" >/dev/null || break; sleep 0.5; done
  kill -TERM "$server" 2>/dev/null; wait "$server" 2>/dev/null
}
trap stop EXIT
for _ in $(seq 60); do curl -sf "$origin/api/health" >/dev/null && break; kill -0 "$server" 2>/dev/null || { cat "$log" >&2; exit 1; }; sleep 1; done
npx tsx scripts/bombadil-session.ts "$origin" || exit 1

npx bombadil browser test --headless \
  --time-limit="${BOMBADIL_TIME_LIMIT:-3m}" \
  --width=360 --height=800 \
  --allow-url "$origin/*" \
  --output-path "$out" --output-path-overwrite \
  ${BOMBADIL_ARGS:-} \
  "$origin${BOMBADIL_PATH:-/app}" bombadil/spec.ts
