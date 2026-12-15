import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtemp, mkdir, realpath, rm, lstat, readdir, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { assertKeetWorkerSha256, readQualifiedWorkerSha256 } from "../src/keet/worker-integrity.ts";

test("the worker guard accepts matching bytes and rejects changes and symlinks", async () => {
  const root = await mkdtemp(path.join(await realpath(os.tmpdir()), "keet-hash-"));
  try {
    const file = path.join(root, "worker");
    await writeFile(file, "approved");
    const digest = createHash("sha256").update("approved").digest("hex");
    await assertKeetWorkerSha256(file, digest);
    await writeFile(file, "different");
    await assert.rejects(assertKeetWorkerSha256(file, digest), /SHA-256 mismatch/);
    const link = path.join(root, "link");
    await symlink(file, link);
    await assert.rejects(assertKeetWorkerSha256(link, digest), { code: "ELOOP" });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("startup uses the platform's reviewed pin and refuses an unqualified platform", async () => {
  const [linux, mac] = await Promise.all([
    readQualifiedWorkerSha256("linux", "x64"),
    readQualifiedWorkerSha256("darwin", "arm64"),
  ]);
  assert.match(linux, /^[a-f0-9]{64}$/);
  assert.match(mac, /^[a-f0-9]{64}$/);
  assert.notEqual(linux, mac);
  assert.match(await readQualifiedWorkerSha256("win32", "x64"), /^[a-f0-9]{64}$/);
  await assert.rejects(readQualifiedWorkerSha256("linux", "arm64"), /No qualified Keet worker pin/);
});

test("the serve command rejects an unqualified worker before running it", async () => {
  const target = `${process.platform}-${process.arch}`;
  if (target !== "linux-x64" && target !== "darwin-arm64") return;
  const root = await mkdtemp(path.join(await realpath(os.tmpdir()), "keet-serve-guard-"));
  try {
    const app = path.join(root, "app");
    const store = path.join(root, "store");
    const socket = path.join(root, "connector.sock");
    const bare = path.join(app, "node_modules", "bare-sidecar", "prebuilds", target, "bare");
    await mkdir(path.dirname(bare), { recursive: true });
    await writeFile(bare, "#!/bin/sh\nexit 99\n", { mode: 0o700 });
    await writeFile(path.join(app, "core-worker.bundle"), "unqualified fixture");
    const env = { ...process.env };
    delete env.KEET418_BARE_REL;
    const result = spawnSync(process.execPath, [
      "--import", "tsx", "scripts/serve.mjs", "--app-root", app,
      "--store", store, "--socket", socket, "--room", "fixture-room",
    ], { cwd: new URL("../", import.meta.url), env, encoding: "utf8", timeout: 15000 });
    assert.ifError(result.error);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /Keet worker SHA-256 mismatch/);
    assert.deepEqual(await readdir(store), []);
    await assert.rejects(lstat(socket), { code: "ENOENT" });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
