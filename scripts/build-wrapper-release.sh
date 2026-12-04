#!/usr/bin/env bash
set -euo pipefail

if [[ $# != 2 ]]; then
  echo 'Usage: build-wrapper-release.sh OUTPUT_DIRECTORY COMMIT' >&2
  exit 2
fi

output=$1
commit=$(git rev-parse --verify "$2^{commit}")
mkdir -p -- "$output"
git archive --format=tar --prefix=keet-bridge/ "$commit" |
  gzip -n > "$output/keet-bridge-source.tar.gz"
(
  cd -- "$output"
  shasum -a 256 keet-bridge-source.tar.gz > SHA256SUMS
)
