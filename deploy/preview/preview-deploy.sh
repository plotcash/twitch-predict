#!/usr/bin/env bash
# Runs on the preview VPS (never on the production VM) every two minutes from plot-preview-deploy.timer.
# Builds the head of origin/coingecko and restarts the preview with it, if it is newer than what runs now.
#   preview-deploy.sh            deploy if there is something new
#   preview-deploy.sh --check    say what it would do, without building or restarting
#   FORCE=1 preview-deploy.sh    rebuild and restart the current head
# Only the app comes from the branch, built into the images. This script and the compose file it starts run as root,
# so they come from the root-owned copy that install.sh put in /usr/local/bin and $root/kit, never from the checkout.
# A failed release is rolled back to the previous commit and not retried until the branch moves.
# Migrations run when the API starts and are never undone: they must work with the previous code too.
set -euo pipefail
check=; [ "${1:-}" = --check ] && check=1

root=${PLOT_PREVIEW_ROOT:-/opt/plot-preview} branch=${PLOT_PREVIEW_BRANCH:-coingecko}
src=$root/src kit=$root/kit state=/var/lib/plot-preview secrets=/etc/plot-preview
port=${PREVIEW_PORT:-8380} min_free_gb=${PREVIEW_MIN_FREE_GB:-5}
mkdir -p "$state"
exec 9>"$state/lock"; flock -n 9 || exit 0
log(){ echo "$*"; }

[ -f "$kit/compose.yml" ] || { log "Missing $kit/compose.yml: run deploy/preview/install.sh"; exit 1; }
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

compose(){ PREVIEW_SHA=$1 PREVIEW_PORT=$port docker compose -f "$kit/compose.yml" ${PREVIEW_DOMAIN:+--profile domain} up -d --remove-orphans --wait --wait-timeout 300; }
serving(){ # the web image says which commit it serves, and the API answers through it
  local sha
  sha=$(curl -fsS -m 10 "http://127.0.0.1:$port/release.json" | jq -r .sha) || return 1
  [ "$sha" = "$1" ] && curl -fsS -m 10 "http://127.0.0.1:$port/api/health" | jq -e '.ok == true' >/dev/null
}
prune(){ # commits whose images stay; every other preview image goes, and the build cache is capped
  local keep=() sha
  for sha in "$@"; do [ -n "$sha" ] && keep+=(-e ":$sha\$"); done
  docker images --format '{{.Repository}}:{{.Tag}}' | grep -E '^plot-preview(-web|-build)?:[0-9a-f]{40}$' \
    | { if [ ${#keep[@]} -gt 0 ]; then grep -v "${keep[@]}"; else cat; fi; } | xargs -r docker rmi -f >/dev/null || true
  docker builder prune -f --max-used-space 5gb >/dev/null || true
}
free_gb(){ df -BG --output=avail /var/lib/docker | tail -1 | tr -dc 0-9; }

# Building takes a few GB: make room first, and stop (to retry on the next run) if the disk still has too little.
if [ "$(free_gb)" -lt "$min_free_gb" ]; then
  prune "$current"
  [ "$(free_gb)" -ge "$min_free_gb" ] || { log "Only $(free_gb) GB free on /var/lib/docker (need $min_free_gb): not building ${new::7}"; exit 1; }
fi

git -C "$src" -c advice.detachedHead=false checkout -q --detach "$new"
if ! { docker build -q --target web --build-arg "RELEASE_SHA=$new" -t "plot-preview-web:$new" "$src" >/dev/null \
    && docker build -q --build-arg "RELEASE_SHA=$new" -t "plot-preview:$new" "$src" >/dev/null; }; then
  log "Build of ${new::7} failed; the preview keeps ${current:0:7}"
  echo "$new" > "$state/failed"
  if [ -n "$current" ]; then git -C "$src" checkout -q --detach "$current"; fi
  prune "$current" "$(cat "$state/previous" 2>/dev/null)"
  exit 1
fi

if compose "$new" && serving "$new"; then
  [ -n "$current" ] && echo "$current" > "$state/previous"
  echo "$new" > "$state/current"; rm -f "$state/failed"
  log "Preview now serves ${new::7}"
  # Keep the images of this release and the previous one, for a manual rollback.
  prune "$new" "$current"
  exit 0
fi

log "Release ${new::7} is not healthy; rolling back to ${current:0:7}"
echo "$new" > "$state/failed"
if [ -n "$current" ]; then
  git -C "$src" checkout -q --detach "$current"
  if compose "$current" && serving "$current"; then log "Rolled back to ${current::7}"; else log "Rollback to ${current::7} is not healthy either"; fi
fi
prune "$current" "$(cat "$state/previous" 2>/dev/null)"
exit 1
