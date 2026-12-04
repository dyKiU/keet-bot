#!/usr/bin/env bash
set -euo pipefail
umask 077
repo=$(cd -- "$(dirname -- "$0")/.." && pwd)
scratch=$(mktemp -d)
blocked='{"status":"blocked","reason":"download-or-layout"}'
trap 'rm -r -- "$scratch"' EXIT

qualify() (
  set -euo pipefail
  archive="$scratch/Keet-x64.tar.gz"
  curl --proto '=https' --fail --silent --show-error --retry 2 --retry-max-time 120 \
    --connect-timeout 10 --max-time 180 --max-filesize 400000000 \
    https://static.keet.io/downloads/latest/Keet-x64.tar.gz --output "$archive"
  archive_sha=$(sha256sum "$archive" | cut -d' ' -f1)
  timeout 45 tar -xOzf "$archive" ./Keet.AppImage >"$scratch/Keet.AppImage"
  offset=$(node "$repo/scripts/elf-appimage-offset.mjs" "$scratch/Keet.AppImage")
  timeout 90 unsquashfs -no-progress -processors 2 -offset "$offset" \
    -d "$scratch/extracted" "$scratch/Keet.AppImage"
  mapfile -d '' -t workers < <(find "$scratch/extracted" -type f -name core-worker.bundle -print0)
  [[ ${#workers[@]} == 1 ]]
  root=$(dirname -- "${workers[0]}")
  [[ -x "$root/node_modules/bare-sidecar/prebuilds/linux-x64/bare" ]]
  mkdir "$scratch/home"
  cd -- "$repo/source/keet-connector"
  env -i PATH="$PATH" HOME="$scratch/home" TMPDIR="$scratch" \
    timeout 105 node --import tsx scripts/qualify.mjs "$root" "$archive_sha" "$repo/compat/linux-x64.json" \
    >"$scratch/result.json"
)
set +e
qualify >"$scratch/private.log" 2>&1
code=$?
set -e
if [[ $code != 0 ]]; then
  printf '%s\n' "$blocked"
else
  node --input-type=module - "$repo/compat/report.mjs" "$scratch/result.json" <<'NODE'
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
try {
  const { result } = await import(pathToFileURL(process.argv[2]));
  const inbox = JSON.parse(readFileSync(process.argv[3], "utf8"));
  console.log(JSON.stringify(result(inbox.status, inbox.reason, inbox.candidate)));
} catch {
  console.log('{"status":"blocked","reason":"runtime"}');
}
NODE
fi
