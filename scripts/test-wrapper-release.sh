#!/usr/bin/env bash
set -euo pipefail

tmp=$(mktemp -d)
trap 'rm -r -- "$tmp"' EXIT
commit=$(git rev-parse HEAD)
export TEST_COMMIT="$commit"

bash scripts/build-wrapper-release.sh "$tmp/first" "$commit"
bash scripts/build-wrapper-release.sh "$tmp/second" "$commit"
cmp "$tmp/first/keet-bridge-source.tar.gz" "$tmp/second/keet-bridge-source.tar.gz"
cmp "$tmp/first/SHA256SUMS" "$tmp/second/SHA256SUMS"
tar -tzf "$tmp/first/keet-bridge-source.tar.gz" >"$tmp/entries"
grep -qx 'keet-bridge/compat/linux-x64.json' "$tmp/entries"
grep -qx 'keet-bridge/compat/darwin-arm64.json' "$tmp/entries"
(
  cd -- "$tmp/first"
  shasum -a 256 -c SHA256SUMS
)

mkdir "$tmp/bin"
cat >"$tmp/bin/gh" <<'MOCK'
#!/usr/bin/env bash
set -euo pipefail
[[ "$*" == "attestation verify keet-bridge-source.tar.gz --repo example/wrapper --signer-workflow example/wrapper/.github/workflows/release.yml --source-ref refs/heads/main --source-digest $TEST_COMMIT --deny-self-hosted-runners" ]]
touch gh-called
[[ -z "${FAIL_ATTESTATION:-}" ]]
MOCK
chmod +x "$tmp/bin/gh"
export PATH="$tmp/bin:$PATH"

bash scripts/verify-wrapper-release.sh example/wrapper "$tmp/first" "$commit"
test -e "$tmp/first/gh-called"
if FAIL_ATTESTATION=1 bash scripts/verify-wrapper-release.sh example/wrapper "$tmp/first" "$commit"; then
  echo 'Release verification accepted a failed attestation' >&2
  exit 1
fi

printf 'tampered' >>"$tmp/second/keet-bridge-source.tar.gz"
if bash scripts/verify-wrapper-release.sh example/wrapper "$tmp/second" "$commit"; then
  echo 'Release verification accepted a changed archive' >&2
  exit 1
fi
test ! -e "$tmp/second/gh-called"
echo 'Verified deterministic packages, checksum rejection, and attestation policy.'
