#!/usr/bin/env bash
# Runs a pull request locally against devnet, in its own checkout: npm run try-pr -- 97
# Needs the devnet keys described in scripts/dev-cloud-devnet.mjs. Ctrl-C stops it.
set -euo pipefail
pr=${1:?usage: npm run try-pr -- <pull request number>}
[[ $pr =~ ^[0-9]+$ ]] || { echo "Not a pull request number: $pr" >&2; exit 64; }
[ "$(gh pr view "$pr" --json isCrossRepository --jq .isCrossRepository)" = false ] || { echo "PR from a fork: not running it with devnet keys" >&2; exit 1; }
root=$(git rev-parse --show-toplevel)
dir=${PLOT_TRY_DIR:-$HOME/.plot-try}/pr-$pr
git -C "$root" fetch -q origin "pull/$pr/head"
commit=$(git -C "$root" rev-parse FETCH_HEAD)
if [ -d "$dir" ]; then git -C "$dir" checkout -q -f --detach "$commit"; else git -C "$root" worktree add -q --detach "$dir" "$commit"; fi
cd "$dir"
[ -f .env ] || { [ -f "$root/.env" ] && cp "$root/.env" .env; } || true
npm ci --no-audit --no-fund
npm run build
echo "When you finish: git worktree remove --force $dir"
exec node scripts/dev-cloud-devnet.mjs
