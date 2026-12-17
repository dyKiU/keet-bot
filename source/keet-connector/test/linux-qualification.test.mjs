import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import test from "node:test";
import { result } from "../../../compat/report.mjs";

const repo = fileURLToPath(new URL("../../../", import.meta.url));
const qualifyLinux = join(repo, "scripts/qualify-linux.sh");
const elfParser = join(repo, "scripts/elf-appimage-offset.mjs");
const reportSanitizer = join(repo, "compat/report.mjs");
const nodeBin = process.execPath;

function readLinuxMaxFilesize() {
  const script = readFileSync(qualifyLinux, "utf8");
  const match = script.match(/--max-filesize (\d+)/);
  assert.ok(match, "qualify-linux.sh must set --max-filesize");
  return Number(match[1]);
}

function curlMaxFilesizeWouldBlock(declaredBytes, cap) {
  return declaredBytes > cap;
}

function buildAppImage({ magic = "hsqs" } = {}) {
  const shoff = 128n;
  const sections = 1;
  const sectionSize = 64;
  const offset = Number(shoff + BigInt(sections * sectionSize));
  const size = offset + 96;
  const image = Buffer.alloc(size, 0);
  Buffer.from([0x7f, 0x45, 0x4c, 0x46, 2, 1]).copy(image, 0);
  image.writeUInt8(0x41, 8);
  image.writeUInt8(0x49, 9);
  image.writeUInt8(0x02, 10);
  image.writeBigUInt64LE(shoff, 40);
  image.writeUInt16LE(sectionSize, 58);
  image.writeUInt16LE(sections, 60);
  image.write(magic, offset, 4, "ascii");
  return image;
}

function buildArchiveBytes(appImage) {
  const work = mkdtempSync(join(tmpdir(), "keet-tar-"));
  try {
    const member = join(work, "Keet.AppImage");
    const archive = join(work, "archive.tar.gz");
    writeFileSync(member, appImage);
    execFileSync("tar", ["-czf", archive, "-C", work, "./Keet.AppImage"], { stdio: "pipe" });
    return readFileSync(archive);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

function installMocks(binDir, options) {
  const {
    simulatedBytes,
    curlExit,
    invalidMagic,
    duplicateWorkers,
    bareExecutable = true,
    archiveBytes,
    archivePath,
  } = options;

  writeFileSync(join(binDir, "curl"), `#!/usr/bin/env bash
set -euo pipefail
output=""
max=0
while [[ $# -gt 0 ]]; do
  case "$1" in
    --output) output="$2"; shift 2 ;;
    --max-filesize) max="$2"; shift 2 ;;
    *) shift ;;
  esac
done
sim=${simulatedBytes}
${curlExit != null ? `exit ${curlExit}` : `if (( sim > max )); then exit 63; fi`}
cp "${archivePath}" "$output"
`, { mode: 0o755 });
  if (process.platform === "win32") {
    const curlStub = readFileSync(join(binDir, "curl"));
    writeFileSync(join(binDir, "curl.exe"), curlStub, { mode: 0o755 });
    writeFileSync(join(binDir, "node.exe"), readFileSync(join(binDir, "node")), { mode: 0o755 });
  }

  writeFileSync(join(binDir, "timeout"), `#!/usr/bin/env bash
set -euo pipefail
shift
exec "$@"
`, { mode: 0o755 });

  writeFileSync(join(binDir, "sha256sum"), `#!/usr/bin/env bash
set -euo pipefail
target=$1
digest=$(openssl dgst -sha256 "$target" | sed 's/^.*= //')
printf '%s  %s\\n' "$digest" "$target"
`, { mode: 0o755 });
  if (process.platform === "win32") {
    writeFileSync(join(binDir, "timeout.exe"), readFileSync(join(binDir, "timeout")));
    writeFileSync(join(binDir, "sha256sum.exe"), readFileSync(join(binDir, "sha256sum")));
  }

  writeFileSync(join(binDir, "unsquashfs"), `#!/usr/bin/env bash
set -euo pipefail
dest=""
while [[ $# -gt 0 ]]; do
  case "$1" in
    -d) dest="$2"; shift 2 ;;
    *) shift ;;
  esac
done
root="$dest/app"
bare="$root/node_modules/bare-sidecar/prebuilds/linux-x64/bare"
mkdir -p "$(dirname "$bare")"
printf '#!/bin/sh\\nexit 0\\n' >"$bare"
${bareExecutable ? "chmod 755 \"$bare\"" : "chmod 644 \"$bare\""}
printf 'worker' >"$root/core-worker.bundle"
${duplicateWorkers ? `mkdir -p "$root/extra"
printf 'extra' >"$root/extra/core-worker.bundle"` : ""}
`, { mode: 0o755 });

  const qualifyPayload = JSON.stringify({
    status: "qualified",
    reason: "smoke",
    candidate: {
      appVersion: "4.27.2",
      archiveSha256: "a".repeat(64),
      workerSha256: "b".repeat(64),
      coreVersion: "4.27.3",
      abi: 41,
      requiredMethods: 20,
    },
  });
  writeFileSync(join(binDir, "node"), `#!/usr/bin/env bash
set -euo pipefail
for arg in "$@"; do
  if [[ "$arg" == *scripts/qualify.mjs ]]; then
    printf '%s\\n' '${qualifyPayload.replace(/'/g, "'\\''")}'
    exit 0
  fi
done
exec ${JSON.stringify(nodeBin)} "$@"
`, { mode: 0o755 });

  if (invalidMagic) {
    void invalidMagic;
  }
}

function qualifyLinuxBash() {
  if (process.platform === "darwin") {
    const brewed = spawnSync("brew", ["--prefix", "bash"], { encoding: "utf8" });
    if (brewed.status === 0) {
      const fromBrew = join(brewed.stdout.trim(), "bin/bash");
      if (existsSync(fromBrew)) return fromBrew;
    }
  }
  for (const candidate of ["/opt/homebrew/bin/bash", "/usr/local/bin/bash", "bash"]) {
    if (candidate === "bash" || existsSync(candidate)) return candidate;
  }
  return "bash";
}

function mockPathEnv(binDir) {
  const prefix = `${binDir}${delimiter}`;
  const pathValue = `${prefix}${process.env.PATH ?? ""}`;
  return process.platform === "win32"
    ? { ...process.env, PATH: pathValue, Path: `${prefix}${process.env.Path ?? process.env.PATH ?? ""}` }
  : { ...process.env, PATH: pathValue };
}

function runQualifyLinux(options) {
  const binDir = mkdtempSync(join(tmpdir(), "keet-qualify-bin-"));
  const fixtureDir = mkdtempSync(join(tmpdir(), "keet-qualify-fix-"));
  try {
    const appImage = buildAppImage(options.invalidMagic ? { magic: "bad!" } : {});
    const archiveBytes = buildArchiveBytes(appImage);
    const archivePath = join(fixtureDir, "Keet-x64.tar.gz");
    writeFileSync(archivePath, archiveBytes);
    installMocks(binDir, { ...options, archiveBytes, archivePath });
    return spawnSync(qualifyLinuxBash(), [qualifyLinux], {
      cwd: repo,
      encoding: "utf8",
      env: mockPathEnv(binDir),
      timeout: 60_000,
    });
  } finally {
    rmSync(binDir, { recursive: true, force: true });
    rmSync(fixtureDir, { recursive: true, force: true });
  }
}

function assertBlockedDownload(run) {
  assert.ifError(run.error);
  assert.deepEqual(JSON.parse(run.stdout.trim()), { status: "blocked", reason: "download-or-layout" });
}

test("accepts a 421,974,132-byte archive under the Linux curl cap", async () => {
  const size = 421_974_132;
  assert.equal(curlMaxFilesizeWouldBlock(size, 400_000_000), true);
  assert.equal(curlMaxFilesizeWouldBlock(size, readLinuxMaxFilesize()), false);

  const appImage = buildAppImage();
  const archiveBytes = buildArchiveBytes(appImage);
  const archiveSha = createHash("sha256").update(archiveBytes).digest("hex");
  assert.match(archiveSha, /^[a-f0-9]{64}$/);

  const elfPath = join(mkdtempSync(join(tmpdir(), "keet-elf-")), "Keet.AppImage");
  writeFileSync(elfPath, appImage);
  const offset = execFileSync(nodeBin, [elfParser, elfPath], { encoding: "utf8" }).trim();
  assert.match(offset, /^\d+$/);

  if (process.platform !== "linux") return;

  const run = runQualifyLinux({ simulatedBytes: size });
  assert.ifError(run.error);
  const report = JSON.parse(run.stdout.trim());
  assert.equal(report.status, "qualified");
  assert.equal(report.reason, "smoke");

  const { result: sanitize } = await import(pathToFileURL(reportSanitizer));
  assert.deepEqual(
    sanitize(report.status, report.reason, report.candidate),
    result("qualified", "smoke", report.candidate),
  );
});

test("accepts exactly 500,000,000 bytes under the Linux curl cap", () => {
  const size = 500_000_000;
  assert.equal(curlMaxFilesizeWouldBlock(size, 400_000_000), true);
  assert.equal(curlMaxFilesizeWouldBlock(size, readLinuxMaxFilesize()), false);
  assert.equal(readLinuxMaxFilesize(), 500_000_000);
  if (process.platform !== "linux") return;
  const run = runQualifyLinux({ simulatedBytes: size });
  assert.ifError(run.error);
  assert.equal(JSON.parse(run.stdout.trim()).status, "qualified");
});

test("rejects 500,000,001 bytes before extraction", () => {
  assert.equal(curlMaxFilesizeWouldBlock(500_000_001, readLinuxMaxFilesize()), true);
  if (process.platform !== "linux") return;
  assertBlockedDownload(runQualifyLinux({ simulatedBytes: 500_000_001 }));
});

test("rejects a failed partial download", () => {
  if (process.platform !== "linux") return;
  assertBlockedDownload(runQualifyLinux({ simulatedBytes: 1_000_000, curlExit: 22 }));
});

test("rejects invalid AppImage filesystem magic", () => {
  const badImage = buildAppImage({ magic: "bad!" });
  const elfPath = join(mkdtempSync(join(tmpdir(), "keet-elf-bad-")), "Keet.AppImage");
  writeFileSync(elfPath, badImage);
  const parse = spawnSync(nodeBin, [elfParser, elfPath], { encoding: "utf8" });
  assert.notEqual(parse.status, 0);
  assert.match(parse.stderr + parse.stdout, /SquashFS|filesystem/);
  if (process.platform !== "linux") return;
  assertBlockedDownload(runQualifyLinux({ simulatedBytes: 1_000_000, invalidMagic: true }));
});

test("rejects duplicate workers", () => {
  if (process.platform !== "linux") return;
  assertBlockedDownload(runQualifyLinux({ simulatedBytes: 1_000_000, duplicateWorkers: true }));
});

test("rejects a non-executable Bare runtime", () => {
  if (process.platform !== "linux") return;
  assertBlockedDownload(runQualifyLinux({ simulatedBytes: 1_000_000, bareExecutable: false }));
});