#!/usr/bin/env bash
# Runs the "PR demo" check (scripts/pr-demo.mjs) on a pull request. Needs GH_TOKEN and GH_REPO.
# Usage: bash scripts/pr-demo.sh <PR>. Prints the reason; exits 1 when the PR has no demo.
set -euo pipefail
pr=$1
view=$(gh pr view "$pr" --json body,labels)
files=$(gh api "repos/$GH_REPO/pulls/$pr/files?per_page=100" --paginate --jq '.[] | {path: .filename, status}' | jq -s .)
jq -n --argjson view "$view" --argjson files "$files" '{body: $view.body, labels: [$view.labels[].name], files: $files}' \
  | node "$(dirname "$0")/pr-demo.mjs"
