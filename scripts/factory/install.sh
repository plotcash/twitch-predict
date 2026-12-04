#!/usr/bin/env bash
# Installs or updates the issue dispatcher on the agents' machine (instabox), as a systemd user timer.
# Usage, there: bash scripts/factory/install.sh   Pause: systemctl --user disable --now issue-factory.timer
set -euo pipefail
cd "$(dirname "$0")"
target=$HOME/.local/share/issue-factory units=$HOME/.config/systemd/user
mkdir -p "$target" "$units"
install -m 644 plan.mjs dispatch.mjs "$target/"
# Playwright's server check and the tests resolve this name with the system resolver.
grep -q twitch-predict.localhost /etc/hosts || echo '127.0.0.1 twitch-predict.localhost' | sudo tee -a /etc/hosts >/dev/null
cat > "$units/issue-factory.service" <<UNIT
[Unit]
Description=Start T3 Code agents for GitHub issues
After=t3code.service
[Service]
Type=oneshot
Environment=PATH=$HOME/.local/bin:/usr/local/bin:/usr/bin:/bin
Environment=T3CODE_HOME=$HOME/.t3
ExecStart=/usr/local/bin/node $target/dispatch.mjs
TimeoutStartSec=15min
UNIT
cat > "$units/issue-factory.timer" <<'UNIT'
[Unit]
Description=Look for GitHub issues every minute
[Timer]
OnBootSec=2min
OnUnitInactiveSec=1min
[Install]
WantedBy=timers.target
UNIT
systemctl --user daemon-reload
echo "Installed. Try: DRY_RUN=1 node $target/dispatch.mjs"
echo "Start:     systemctl --user enable --now issue-factory.timer"
