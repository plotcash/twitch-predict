#!/usr/bin/env bash
# Runs a command with PLOT_TEST_DATABASE_URL pointing to a disposable local PostgreSQL.
#   bash scripts/with-postgres.sh npm test
#   bash scripts/with-postgres.sh npx playwright test
# One run at a time per machine: the E2E server uses the fixed port 1358.
set -euo pipefail
[ $# -gt 0 ] || { echo "usage: $0 <command> [args...]" >&2; exit 64; }

if command -v flock >/dev/null; then
  exec 9>"${PLOT_TEST_LOCK:-/tmp/plot-test.lock}"
  flock -n 9 || { echo "Another test run holds the lock; waiting..." >&2; flock 9; }
fi

# shellcheck disable=SC2012
bin=$(dirname "$(command -v initdb || ls -d /usr/lib/postgresql/*/bin/initdb 2>/dev/null | sort -V | tail -1 || true)")
[ -x "$bin/initdb" ] || { echo "PostgreSQL (initdb) is not installed" >&2; exit 69; }

dir=$(mktemp -d "${TMPDIR:-/tmp}/plot-pg.XXXXXX")
port=$(node -e "const s=require('net').createServer().listen(0,'127.0.0.1',()=>{console.log(s.address().port);s.close()})")
# 9>&-: the server must not inherit the lock, or it would outlive this script's hold.
cleanup(){ "$bin/pg_ctl" -D "$dir/data" -m immediate -w stop >/dev/null 2>&1 || true; rm -rf "$dir"; }
trap cleanup EXIT
trap 'exit 130' INT TERM
"$bin/initdb" -D "$dir/data" -U plot --auth=trust --no-locale -E UTF8 >/dev/null
"$bin/pg_ctl" -D "$dir/data" -l "$dir/log" -w -o "-p $port -k '' -c listen_addresses=127.0.0.1 -c fsync=off" start >/dev/null 9>&- || { cat "$dir/log" >&2; exit 1; }
"$bin/createdb" -h 127.0.0.1 -p "$port" -U plot plot_test
PLOT_TEST_DATABASE_URL="postgresql://plot@127.0.0.1:$port/plot_test" "$@" 9>&-
