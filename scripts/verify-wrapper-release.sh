#!/usr/bin/env bash
set -euo pipefail

if [[ $# != 3 || ! $1 =~ ^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$ || ! $3 =~ ^[0-9a-f]{40}$ ]]; then
  echo 'Usage: verify-wrapper-release.sh OWNER/REPOSITORY ARTIFACT_DIRECTORY FULL_COMMIT_SHA' >&2
  exit 2
fi

repo=$1
commit=$3
cd -- "$2"
archive=keet-bridge-source.tar.gz
if ! shasum -a 256 "$archive" | cmp -s SHA256SUMS -; then
  echo 'Release archive SHA-256 does not match SHA256SUMS' >&2
  exit 1
fi

gh attestation verify "$archive" --repo "$repo" \
  --signer-workflow "$repo/.github/workflows/release.yml" \
  --source-ref refs/heads/main --source-digest "$commit" --deny-self-hosted-runners
