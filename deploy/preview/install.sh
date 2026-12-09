#!/usr/bin/env bash
# Installs the preview's root-run pieces from a checkout you reviewed. Run as root on the preview VPS.
# The timer never reads deploy/preview from the branch it builds: a push to coingecko changes the app in the images,
# while the compose file and the scripts that root runs only change when someone runs this again.
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd) root=${PLOT_PREVIEW_ROOT:-/opt/plot-preview}
[ "$(id -u)" = 0 ] || { echo "Run as root"; exit 1; }
install -d -o root -g root -m 755 "$root/kit"
install -o root -g root -m 644 "$here/compose.yml" "$here/Caddyfile" "$here/postgres-init.sql" "$here/market-receipt.ts" "$root/kit/"
install -o root -g root -m 755 "$here/preview-deploy.sh" /usr/local/bin/plot-preview-deploy.sh
install -o root -g root -m 755 "$here/receipt.sh" /usr/local/bin/plot-preview-receipt.sh
install -o root -g root -m 644 "$here/plot-preview-deploy.service" "$here/plot-preview-deploy.timer" /etc/systemd/system/
systemctl daemon-reload
echo "Installed the preview kit from $(git -C "$here" rev-parse --short HEAD 2>/dev/null || echo "$here")"
