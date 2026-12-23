#!/usr/bin/env bash
# Runs on the production VM (apps-prod) every minute from plot-deploy.timer.
# Deploys the commit that ghcr.io/plotcash/plot-web:production points to, if it is newer than what runs now.
#   plot-deploy.sh            deploy if there is something new
#   plot-deploy.sh --check    say what it would do, without changing the running containers
# A failed release is rolled back and not retried; a newer commit (or removing $state/failed) unblocks it.
# Migrations run when the API starts and are never undone: they must work with the previous code too.
set -euo pipefail
check=; [ "${1:-}" = --check ] && check=1

repo=plotcash/twitch-predict image=ghcr.io/plotcash/plot
service=oiybnzoatqhhyw1396ambblj dir=/data/coolify/services/$service
state=/var/lib/plot-deploy override=$dir/plot-release-auto.yml
secure=/srv/secure/migration-20261128
mkdir -p "$state"
exec 9>"$state/lock"; flock -n 9 || exit 0
log(){ echo "$*"; }

docker pull -q "$image-web:production" >/dev/null
new=$(docker image inspect -f '{{index .Config.Labels "org.opencontainers.image.revision"}}' "$image-web:production")
[[ $new =~ ^[0-9a-f]{40}$ ]] || { log "No commit label on $image-web:production"; exit 1; }

running(){ docker inspect -f '{{.Config.Image}}' "plot-$1-$service"; }
old_api=$(running api) old_worker=$(running worker) old_web=$(running web)
[ "$old_api" = "$image:$new" ] && [ "$old_worker" = "$image:$new" ] && [ "$old_web" = "$image-web:$new" ] && exit 0
[ "$(cat "$state/failed" 2>/dev/null)" = "$new" ] && exit 0

# Someone may have deployed by hand: only ever move forward on main, for each container.
for current in "$old_api" "$old_worker" "$old_web"; do
  status=$(curl -fsS -m 20 "https://api.github.com/repos/$repo/compare/${current##*:}...$new" | jq -r .status) || status=unknown
  case $status in ahead|identical) ;; *) log "Not deploying ${new::7}: it is '$status' compared with the running $current"; exit 1;; esac
done

docker pull -q "$image:$new" >/dev/null
docker pull -q "$image-web:$new" >/dev/null

write(){ # api image, worker image, web image
  cat > "$override.tmp" <<YML
# Written by plot-deploy.sh; do not edit.
services:
  plot-api:
    image: $1
    env_file: [$secure/plot-onchain.env, $secure/plot-lol-api.env]
  plot-worker:
    image: $2
    env_file: [$secure/plot-onchain.env, $secure/plot-lol-worker.env]
  plot-web:
    image: $3
YML
  mv "$override.tmp" "$override"
}
compose(){ docker compose -p "$service" --project-directory "$dir" -f "$dir/docker-compose.yml" -f "$override" "$@"; }
healthy(){ # container; waits up to 3 minutes
  for _ in $(seq 90); do
    [ "$(docker inspect -f '{{.State.Health.Status}}' "plot-$1-$service" 2>/dev/null)" = healthy ] && return 0
    sleep 2
  done
  return 1
}
steady(){ # the worker must stay up for 20 s without restarting (its health check has a 90 s start period, so it cannot trigger a restart here)
  local id; id=$(docker inspect -f '{{.Id}}' "plot-worker-$service") || return 1
  sleep 20
  [ "$(docker inspect -f '{{.State.Running}} {{.RestartCount}}' "$id")" = 'true 0' ]
}
release(){ compose up -d --no-deps plot-api plot-worker && healthy api && steady && compose up -d --no-deps plot-web && healthy web; }

migrations(){ docker run --rm --network none --entrypoint sh "$1" -c 'cd /app/migrations && sha256sum *.sql'; }
if [ "$(migrations "$old_api")" = "$(migrations "$image:$new")" ]; then migrate=; else migrate=1; fi
log "Release ${new::7}: api ${old_api##*:}, worker ${old_worker##*:}, web ${old_web##*:} now${migrate:+; has new migrations}"
if [ -n "$check" ]; then exit 0; fi

if [ -n "$migrate" ]; then
  backup=/data/backups/plot-cutover-${new::7}; mkdir -p "$backup"; chmod 700 "$backup"
  # DATABASE_URL comes from the running container, and stays out of this host's process list.
  docker exec "plot-api-$service" printenv DATABASE_URL | docker run --rm -i --network host postgres:18 \
    sh -c 'read -r url; exec pg_dump "$url" -n plot_private -Fc' > "$backup/plot_private.dump"
  [ -s "$backup/plot_private.dump" ] || { log "Empty backup; not deploying"; exit 1; }
  chmod 600 "$backup/plot_private.dump"; log "Backup in $backup"
fi

write "$image:$new" "$image:$new" "$image-web:$new"
if release; then
  rm -f "$state/failed"; echo "$new" > "$state/deployed"; log "Deployed ${new::7}"
  # Keep the three newest releases for a manual rollback.
  for name in "$image" "$image-web"; do
    docker images "$name" --format '{{.Tag}}' | grep -E '^[0-9a-f]{40}$' | tail -n +4 | while read -r tag; do docker rmi "$name:$tag" >/dev/null 2>&1 || true; done
  done
else
  echo "$new" > "$state/failed"; log "Release ${new::7} failed; going back"
  docker logs --tail 40 "plot-api-$service" 2>&1 | sed 's/^/api: /' || true
  write "$old_api" "$old_worker" "$old_web"
  if release; then log "Rolled back"; else log "ROLLBACK FAILED: check the containers by hand"; fi
  exit 1
fi
