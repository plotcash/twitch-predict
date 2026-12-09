#!/usr/bin/env bash
# Runs market-receipt.ts on the preview VPS against the running preview, with its env file and the admin key as funder.
# Installed by install.sh as /usr/local/bin/plot-preview-receipt.sh; the receipt script comes from the root-owned kit,
# the app code it imports from the build stage of the commit the preview serves. Prints JSON with no secrets.
# The build image is a few GB, so it is removed when the receipt ends.
set -euo pipefail
root=${PLOT_PREVIEW_ROOT:-/opt/plot-preview}
src=$root/src kit=$root/kit sha=$(cat /var/lib/plot-preview/current)
image=plot-preview-build:$sha
trap 'docker rmi -f "$image" >/dev/null 2>&1 || true' EXIT
docker build -q --target build -t "$image" "$src" >/dev/null
docker run --rm --network plot-preview_preview --env-file /etc/plot-preview/preview.env \
  -e PLOT_NAMESPACE=coingecko-preview -e PLOT_PREVIEW_FUNDER=/keys/admin.json \
  -v /etc/plot-preview/keys/admin.json:/keys/admin.json:ro -v "$kit/market-receipt.ts:/app/deploy/preview/market-receipt.ts:ro" \
  "$image" node --import tsx deploy/preview/market-receipt.ts
