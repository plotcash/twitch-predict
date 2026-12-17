#!/usr/bin/env bash
# Checks that the release images start under production's container restrictions.
# Usage: deploy/smoke.sh <api image> <web image>
set -euo pipefail
api=$1 web=$2
limits=(--cap-drop ALL --security-opt no-new-privileges:true --pids-limit 128)
# Caddy resolves plot-api only when it proxies, so the web image starts alone.
id=$(docker run -d "${limits[@]}" --memory 96m -p 127.0.0.1::8080 "$web")
trap 'docker rm -f "$id" >/dev/null' EXIT
url=http://$(docker port "$id" 8080/tcp | head -1)
curl -fsS --retry 20 --retry-delay 1 --retry-all-errors -o /dev/null "$url/" || { docker logs "$id"; exit 1; }
for path in / /app /privacy /release.json /mobile-app.js; do
  curl -fsS -o /dev/null "$url$path" || { echo "web: $path failed" >&2; exit 1; }
done
# The cache policy of src/cloud/static-cache.ts: the pages revalidate, and every file they name by hash is kept for a year.
revalidate='^cache-control: public, max-age=0, must-revalidate, s-maxage=60'
immutable='^cache-control: public, max-age=31536000, immutable'
hashed='^/(chunks/.+-[A-Z0-9]{8}\.js|.+\.[0-9a-f]{12}\.[a-z0-9]+)$'
for page in / /app; do
  headers=$(curl -fsS -D - -o /dev/null "$url$page" | tr -d '\r')
  grep -qi "$revalidate" <<<"$headers" || { echo "web: $page does not revalidate" >&2; exit 1; }
  assets=$(curl -fsS "$url$page" | grep -oE '(href|src)="/[^"]+"' | sed -E 's/^(href|src)="//; s/"$//' | grep -E "$hashed" | sort -u || true)
  [ -n "$assets" ] || { echo "web: $page references no hashed asset" >&2; exit 1; }
  for asset in $assets; do
    headers=$(curl -fsS -D - -o /dev/null "$url$asset" | tr -d '\r') || { echo "web: $asset (from $page) failed" >&2; exit 1; }
    grep -qi "$immutable" <<<"$headers" || { echo "web: $asset (from $page) is not immutable" >&2; exit 1; }
  done
done
# A hashed name that does not exist is a 404 that is never kept.
headers=$(curl -sS -D - -o /dev/null "$url/fonts/inter.000000000000.woff2" | tr -d '\r')
head -1 <<<"$headers" | grep -q ' 404' || { echo "web: a missing hashed font is not a 404" >&2; exit 1; }
! grep -qi 'max-age=31536000' <<<"$headers" || { echo "web: a missing hashed font would be kept for a year" >&2; exit 1; }
grep -qi '^cache-control: no-store' <<<"$headers" || { echo "web: a missing hashed font is not no-store" >&2; exit 1; }
docker run --rm "${limits[@]}" --memory 320m "$api" sh -c '
  set -e
  for bundle in server worker healthcheck; do node --check dist/cloud/$bundle.js; done
  test -n "$(ls migrations/*.sql)"
  ffmpeg -version >/dev/null
  # Every package the bundles leave external must be installed.
  node --input-type=module -e "
    import {readFileSync} from \"node:fs\";
    const names=new Set();
    for(const bundle of [\"server\",\"worker\",\"healthcheck\"])for(const [,name] of readFileSync(\"dist/cloud/\"+bundle+\".js\",\"utf8\").matchAll(/^(?:import|\\} from)\\b.*?\"([^\".][^\"]*)\";/gm))names.add(name);
    for(const name of names)import.meta.resolve(name);
    console.log(names.size+\" external imports resolve\");"'
echo "Images start correctly"
