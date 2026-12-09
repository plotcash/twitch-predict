#!/usr/bin/env bash
# Runs market-receipt.ts on the preview VPS against the running preview, with its env file and the admin key as funder.
# Prints a JSON receipt with devnet explorer links and no secrets.
set -euo pipefail
src=${PLOT_PREVIEW_ROOT:-/opt/plot-preview}/src sha=$(cat /var/lib/plot-preview/current)
docker build -q --target build -t "plot-preview-build:$sha" "$src" >/dev/null
exec docker run --rm --network plot-preview_preview --env-file /etc/plot-preview/preview.env \
  -e PLOT_NAMESPACE=coingecko-preview -e PLOT_PREVIEW_FUNDER=/keys/admin.json \
  -v /etc/plot-preview/keys/admin.json:/keys/admin.json:ro -v "$src/deploy/preview:/app/deploy/preview:ro" \
  "plot-preview-build:$sha" node --import tsx deploy/preview/market-receipt.ts
