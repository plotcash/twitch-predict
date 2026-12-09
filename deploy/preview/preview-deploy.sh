#!/usr/bin/env bash
# Runs on the preview VPS (never on the production VM) every two minutes from plot-preview-deploy.timer.
# Builds the head of origin/coingecko and restarts the preview with it, if it is newer than what runs now.
#   preview-deploy.sh            deploy if there is something new
#   preview-deploy.sh --check    say what it would do, without building or restarting
#   FORCE=1 preview-deploy.sh    rebuild and restart the current head
# A failed release is rolled back to the previous commit and not retried until the branch moves.
# Migrations run when the API starts and are never undone: they must work with the previous code too.
set -euo pipefail
check=; [ "${1:-}" = --check ] && check=1

root=${PLOT_PREVIEW_ROOT:-/opt/plot-preview} branch=${PLOT_PREVIEW_BRANCH:-coingecko}
src=$root/src state=/var/lib/plot-preview secrets=/etc/plot-preview
port=${PREVIEW_PORT:-8380}
mkdir -p "$state"
exec 9>"$state/lock"; flock -n 9 || exit 0
log(){ echo "$*"; }

for file in preview.env postgres.env; do
  [ -f "$secrets/$file" ] || { log "Missing $secrets/$file: see docs/hackathon/preview.md"; exit 1; }
  [ "$(stat -c %a "$secrets/$file")" = 600 ] || { log "$secrets/$file must be mode 600"; exit 1; }
done

git -C "$src" fetch -q origin "$branch"
new=$(git -C "$src" rev-parse "origin/$branch")
current=$(cat "$state/current" 2>/dev/null || true)
if [ -z "${FORCE:-}" ]; then
  [ "$new" = "$current" ] && exit 0
  [ "$(cat "$state/failed" 2>/dev/null)" = "$new" ] && exit 0
fi
log "Preview ${new::7}, running ${current:-nothing}"
[ -n "$check" ] && exit 0

compose(){ PREVIEW_SHA=$1 PREVIEW_PORT=$port docker compose -f "$src/deploy/preview/compose.yml" ${PREVIEW_DOMAIN:+--profile domain} up -d --remove-orphans --wait --wait-timeout 300; }
serving(){ # the web image says which commit it serves, and the API answers through it
  local sha
  sha=$(curl -fsS -m 10 "http://127.0.0.1:$port/release.json" | jq -r .sha) || return 1
  [ "$sha" = "$1" ] && curl -fsS -m 10 "http://127.0.0.1:$port/api/health" | jq -e '.ok == true' >/dev/null
}

git -C "$src" -c advice.detachedHead=false checkout -q --detach "$new"
if ! { docker build -q --target web --build-arg "RELEASE_SHA=$new" -t "plot-preview-web:$new" "$src" >/dev/null \
    && docker build -q --build-arg "RELEASE_SHA=$new" -t "plot-preview:$new" "$src" >/dev/null; }; then
  log "Build of ${new::7} failed; the preview keeps ${current:0:7}"
  echo "$new" > "$state/failed"
  [ -n "$current" ] && git -C "$src" checkout -q --detach "$current"
  exit 1
fi

if compose "$new" && serving "$new"; then
  echo "$new" > "$state/current"; rm -f "$state/failed"
  log "Preview now serves ${new::7}"
  # Keep the images of this release and the previous one, for a manual rollback.
  docker images --format '{{.Repository}}:{{.Tag}}' | grep -E '^plot-preview(-web)?:[0-9a-f]{40}$' \
    | grep -v -e ":$new\$" ${current:+-e ":$current\$"} | xargs -r docker rmi -f >/dev/null || true
  docker builder prune -f --filter until=72h >/dev/null || true
  exit 0
fi

log "Release ${new::7} is not healthy; rolling back to ${current:0:7}"
echo "$new" > "$state/failed"
if [ -n "$current" ]; then
  git -C "$src" checkout -q --detach "$current"
  compose "$current" && serving "$current" && log "Rolled back to ${current::7}" || log "Rollback to ${current::7} is not healthy either"
fi
exit 1
