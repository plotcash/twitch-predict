#!/bin/bash
# Usage: measure.sh [N] — interleaved TTFB-after-TLS (starttransfer - pretransfer) per endpoint against plot.cash.
# Optional: export PLOT_MEASURE_TOKEN=<session token> adds me_token (never write the token here or in the PR).
N=${1:-20}; T=0000000000000000000000000000000000000000000000000000000000000000
K=(live health authcfg me_notoken me_badtoken); O=(live authcfg me_notoken me_badtoken health)
[ -n "$PLOT_MEASURE_TOKEN" ] && K+=(me_token) && O+=(me_token)
declare -A R
for i in $(seq 1 $N); do
 for k in "${K[@]}"; do
  case $k in live) a=(https://plot.cash/live);; health) a=(https://plot.cash/api/health);; authcfg) a=(https://plot.cash/api/auth/config);; me_notoken) a=(https://plot.cash/api/account/me);; me_badtoken) a=(-H "Authorization: Bearer $T" https://plot.cash/api/account/me);; me_token) a=(-H "Authorization: Bearer $PLOT_MEASURE_TOKEN" https://plot.cash/api/account/me);; esac
  v=$(curl -s -o /dev/null -w '%{time_pretransfer} %{time_starttransfer}' "${a[@]}" | awk '{printf "%.0f",($2-$1)*1000}'); R[$k]+="$v "
 done
done
for k in "${O[@]}"; do echo "$k: $(echo ${R[$k]} | tr ' ' '\n' | sort -n | awk '{a[NR]=$1} END{printf "p25 %d med %d p75 %d ms (n=%d)",a[int(NR/4)+1],a[int((NR+1)/2)],a[int(NR*3/4)],NR}')"; done
