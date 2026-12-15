#!/usr/bin/env bash
set -euo pipefail

report=$(node --input-type=module <<'NODE'
import { result } from "./compat/report.mjs";
const {status, reason, candidate} = JSON.parse(process.env.REPORT);
console.log(JSON.stringify(result(status, reason, candidate)));
NODE
)
status=$(jq -r .status <<< "$report")
version=$(jq -er .candidate.appVersion <<< "$report")
digest=$(jq -er .candidate.archiveSha256 <<< "$report")
target=${TARGET:-linux-x64}
case "$target" in
  linux-x64) platform="Linux x64" ;;
  darwin-arm64) platform="Apple Silicon" ;;
  win32-x64) platform="Windows x64" ;;
  *) exit 1 ;;
esac
title="Keet ${version} $platform (${digest:0:12})"
run_url="https://github.com/$GITHUB_REPOSITORY/actions/runs/$GITHUB_RUN_ID"

[[ "$status" == qualified ]]
branch="keet/pin-$digest"
ref="refs/heads/$branch"
pin="compat/$target.json"
pr_state=$(gh pr list --state all --head "$branch" --base main --limit 1 --json state --jq '.[0].state // empty')
if [[ "$pr_state" == CLOSED || "$pr_state" == MERGED ]]; then
  exit 0
fi

remote_ref=$(git ls-remote --heads origin "$ref")
if [[ -z "$remote_ref" ]]; then
  git switch -c "$branch"
  jq '.candidate' <<< "$report" >"$pin"
  git add "$pin"
  node scripts/publication-check.mjs
  git -c user.name='github-actions[bot]' -c user.email='41898282+github-actions[bot]@users.noreply.github.com' \
    commit -m "Qualify $title"
  commit=$(git rev-parse HEAD)
  git push origin "$commit:$ref"
else
  git fetch --no-tags origin "$ref"
  commit=$(git rev-parse FETCH_HEAD)
  read -r -a parents <<< "$(git show -s --format=%P "$commit")"
  [[ ${#parents[@]} == 1 ]]
  git merge-base --is-ancestor "${parents[0]}" HEAD
  [[ "$(git diff-tree --no-commit-id --name-only -r "$commit")" == "$pin" ]]
  [[ "$(git show "$commit:$pin" | jq -cS .)" == "$(jq -cS .candidate <<< "$report")" ]]
fi

if [[ -z "$pr_state" ]]; then
  gh pr create --base main --head "$branch" --title "Qualify $title" \
    --body "The disposable compatibility check passed. Review the pin and its run: $run_url"
fi
