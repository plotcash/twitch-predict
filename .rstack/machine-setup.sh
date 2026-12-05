#!/usr/bin/env bash
# What this repo needs once from the agents' machine. issue-factory add runs it.
set -euo pipefail
# Playwright's server check and the tests resolve this name with the system resolver.
grep -q twitch-predict.localhost /etc/hosts || echo '127.0.0.1 twitch-predict.localhost' | sudo tee -a /etc/hosts >/dev/null
