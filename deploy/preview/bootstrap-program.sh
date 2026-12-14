#!/usr/bin/env bash
# One-time setup of the preview's own PLOT program on Solana devnet. Run as root on the preview VPS.
# Every key is generated here, stays in /etc/plot-preview/keys (mode 600) and is never printed:
#   admin     upgrade authority and config admin; pays the deploy (fund it with devnet SOL first)
#   program   the program address
#   mint      the PLOT mint (Token-2022, non-transferable, 0 decimals)
#   payment, resolver, sponsor, treasury
# Production and its devnet program are never touched: nothing here reads their keys.
# Re-running skips the steps already done. Needs: solana CLI and cargo-build-sbf (Agave), node, jq.
#   bootstrap-program.sh keys                 generate the keys and print the public addresses (root)
#   bootstrap-program.sh build <id> <dir>     build plot.so with that program id (any user with cargo-build-sbf)
#   bootstrap-program.sh deploy <plot.so>     deploy, initialize config and mint, fund the authorities (root)
#   bootstrap-program.sh env                  write the generated values into /etc/plot-preview/preview.env (root)
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd) repo=$(cd "$here/../.." && pwd)
secrets=/etc/plot-preview keys=/etc/plot-preview/keys rpc=${PLOT_PREVIEW_RPC_URL:-https://api.devnet.solana.com}
roles=(admin program mint payment resolver sponsor treasury)
umask 077
pub(){ solana-keygen pubkey "$keys/$1.json"; }
sol(){ solana --url "$rpc" --keypair "$keys/admin.json" "$@"; }

gen_keys(){
  mkdir -p "$keys"; chmod 700 "$secrets" "$keys"
  for role in "${roles[@]}"; do
    [ -f "$keys/$role.json" ] || solana-keygen new --no-bip39-passphrase --silent --force -o "$keys/$role.json" >/dev/null
    chmod 600 "$keys/$role.json"
    echo "$role $(pub "$role")"
  done
}

build_program(){ # program id, output dir; needs no keys, so it can run as the user that has the toolchain
  local program=$1 out=$2 build
  [[ $program =~ ^[1-9A-HJ-NP-Za-km-z]{32,44}$ ]] || { echo "Invalid program id"; exit 1; }
  build=$(mktemp -d); trap 'rm -rf "$build"' RETURN
  cp -r "$repo/programs/plot/." "$build/"
  sed -i "s/^declare_id!(\"[1-9A-HJ-NP-Za-km-z]*\");/declare_id!(\"$program\");/" "$build/onchain/src/lib.rs"
  grep -q "declare_id!(\"$program\")" "$build/onchain/src/lib.rs" || { echo "Could not set the program id"; exit 1; }
  cargo build-sbf --manifest-path "$build/onchain/Cargo.toml" --sbf-out-dir "$out"
  sha256sum "$out/plot.so"
}

deploy_program(){ # plot.so built by build_program for this program id
  local so=$1 program
  [ -f "$so" ] || { echo "Missing $so"; exit 1; }
  [ "$(solana genesis-hash --url "$rpc")" = EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG ] || { echo "RPC is not devnet"; exit 1; }
  program=$(pub program)
  if ! solana program show --url "$rpc" "$program" >/dev/null 2>&1; then
    echo "Deploying $program ($(stat -c %s "$so") bytes), admin balance $(sol balance)"
    sol program deploy "$so" --program-id "$keys/program.json" --upgrade-authority "$keys/admin.json"
  fi
  [ -d "$repo/programs/plot/tests/node_modules" ] || npm ci --prefix "$repo/programs/plot/tests" --no-audit --no-fund
  PLOT_PREVIEW_KEYS=$keys PLOT_PREVIEW_RPC_URL=$rpc node "$here/bootstrap-program.mjs"
}

write_env(){
  local program mint digest file=$secrets/preview.env
  program=$(pub program) mint=$(pub mint)
  digest=$(PLOT_PREVIEW_RPC_URL=$rpc node "$here/bootstrap-program.mjs" --digest "$program")
  [ -f "$file" ] || install -m 600 /dev/null "$file"
  chmod 600 "$file"
  set_var(){ # name value; replaces the line or appends it, without echoing the value
    local tmp; tmp=$(mktemp "$secrets/.env.XXXXXX")
    grep -v "^$1=" "$file" > "$tmp" || true
    printf '%s=%s\n' "$1" "$2" >> "$tmp"
    chmod 600 "$tmp"; mv "$tmp" "$file"
  }
  set_var PLOT_TEST_RPC_URL "$rpc"
  set_var SOLANA_RPC_URL "$rpc"
  set_var PLOT_PROGRAM_ID "$program"
  set_var PLOT_MINT "$mint"
  set_var PLOT_TEST_PROGRAM_BINARY_SHA256 "$digest"
  set_var PLOT_PAYMENT_KEYPAIR "$(tr -d ' \n' < "$keys/payment.json")"
  set_var PLOT_RESOLVER_KEYPAIR "$(tr -d ' \n' < "$keys/resolver.json")"
  set_var PLOT_SPONSOR_KEYPAIR "$(tr -d ' \n' < "$keys/sponsor.json")"
  set_var PLOT_SOL_RECIPIENT "$(pub treasury)"
  set_var PLOT_USDC_RECIPIENT "$(pub treasury)"
  set_var PLOT_LOL_MARKET_WALLET "$(pub treasury)"
  echo "Wrote program, mint, digest and authorities to $file"
}

case "${1:-}" in keys) gen_keys;; build) build_program "${2:?program id}" "${3:?output dir}";; deploy) deploy_program "${2:?path to plot.so}";; env) write_env;; *) sed -n '2,14p' "$0"; exit 2;; esac
