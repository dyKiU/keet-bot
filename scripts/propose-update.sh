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
worker=$(jq -er .candidate.workerSha256 <<< "$report")
title="Keet ${version} Linux x64 (${digest:0:12})"
run_url="https://github.com/$GITHUB_REPOSITORY/actions/runs/$GITHUB_RUN_ID"

if [[ "$status" == qualified ]]; then
  branch="keet/pin-$digest"
  ref="refs/heads/$branch"
  pin=compat/linux-x64.json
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
  # Token-opened PR events may await approval. Dispatch on the exact pin branch.
  for workflow in ci.yml upstream.yml; do
    runs=$(gh run list --workflow "$workflow" --event workflow_dispatch --commit "$commit" \
      --limit 1 --json databaseId --jq 'length')
    if [[ "$runs" == 0 ]]; then
      gh workflow run "$workflow" --ref "$branch"
    fi
  done
  exit 0
fi

[[ "$status" == incompatible ]]
issue_title="Compatibility failure for $title"
issue=$(gh api --paginate --slurp "repos/$GITHUB_REPOSITORY/issues?state=all&per_page=100" |
  jq -r --arg title "$issue_title" --arg digest "$digest" '
    [ .[][] | select(.pull_request == null and .title == $title and ((.body // "") | contains($digest))) ]
    | first | .html_url // empty')
if [[ -z "$issue" ]]; then
  issue=$(gh issue create --title "$issue_title" \
    --body "RPC contract mismatch. Archive SHA-256: $digest. Worker SHA-256: $worker. Check: $run_url")
fi
[[ -n "${CURSOR_API_KEY:-}" ]] || exit 0
if gh issue view "$issue" --json comments --jq '.comments[] | .body' \
  | grep -F "Agent launch recorded for $digest." >/dev/null; then
  exit 0
fi

# The digest scopes retries if the service accepts the launch before a runner loses the reply.
agent_id=$(python3 - "$GITHUB_REPOSITORY" "$digest" <<'PY'
import sys
import uuid
print("bc-" + str(uuid.uuid5(uuid.NAMESPACE_URL, "https://github.com/" + "/".join(sys.argv[1:]))))
PY
)
prompt="Repair the Keet Linux x64 compatibility regression for version $version. Archive SHA-256 $digest; worker SHA-256 $worker. Reproduce using scripts/qualify-linux.sh. Stop if those bytes are unavailable. Add a failing synthetic regression, implement the minimal connector fix, then rerun tests and qualification. Change only the connector source and tests and compat/linux-x64.json if the live canary passes. Open a draft PR, link $issue, and include the verification results. Use synthetic data. Keep the existing checks strong."
payload=$(jq -n --arg repository "https://github.com/$GITHUB_REPOSITORY" --arg prompt "$prompt" \
  --arg agent_id "$agent_id" '{agentId:$agent_id, prompt:{text:$prompt}, repos:[{url:$repository,startingRef:"main"}], autoCreatePR:true, workOnCurrentBranch:false}')
reply=$(mktemp)
trap 'rm -- "$reply"' EXIT
code=$(curl --silent --show-error --connect-timeout 10 --max-time 45 --output "$reply" \
  --write-out '%{http_code}' --header "Authorization: Bearer $CURSOR_API_KEY" \
  --header 'Content-Type: application/json' --data-binary "$payload" https://api.cursor.com/v1/agents)
case "$code" in
  200|201|202) ;;
  409) jq -e '.code == "agent_id_conflict" or .error.code == "agent_id_conflict"' "$reply" >/dev/null ;;
  *) printf 'Agent request failed with HTTP %s\n' "$code" >&2; exit 1 ;;
esac
gh issue comment "$issue" --body "Agent launch recorded for $digest."
