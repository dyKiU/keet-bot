import assert from "node:assert/strict";
import { chmod, mkdir, mkdtemp, readdir, readFile, rm, stat, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { SessionStore } from "../src/sessions/session-store.js";

test("SessionStore persists rotated session ids by key", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "bridge-session-store-"));
  try {
    const file = path.join(dir, "sessions.json");
    const store = new SessionStore(file, { idFactory: () => "session-1" });

    assert.equal(await store.get("bridge:room-1"), undefined);
    assert.equal(await store.rotate("bridge:room-1"), "session-1");
    assert.equal(await store.get("bridge:room-1"), "session-1");

    const reloaded = new SessionStore(file);
    assert.equal(await reloaded.get("bridge:room-1"), "session-1");
    assert.deepEqual(JSON.parse(await readFile(file, "utf8")), { "bridge:room-1": "session-1" });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("SessionStore reset removes a key and corrupt files start empty", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "bridge-session-store-"));
  try {
    const file = path.join(dir, "sessions.json");
    await writeFile(file, "{not json", "utf8");

    const store = new SessionStore(file, { idFactory: () => "session-2" });
    await assert.rejects(() => store.get(""), /session key must be a non-empty string/);
    await assert.rejects(() => store.rotate("   "), /session key must be a non-empty string/);
    await assert.rejects(() => store.reset("\t"), /session key must be a non-empty string/);
    assert.equal(await store.get("bridge:room-1"), undefined);
    await store.rotate("bridge:room-1");
    assert.equal(await store.reset("bridge:room-1"), true);
    assert.equal(await store.get("bridge:room-1"), undefined);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("SessionStore persists session state owner-only", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "bridge-session-store-mode-"));
  try {
    const file = path.join(dir, "sessions.json");
    await chmod(dir, 0o755);
    await writeFile(file, "{}", { mode: 0o644 });

    const store = new SessionStore(file, { idFactory: () => "session-locked" });
    assert.equal(await store.rotate("bridge:room-1"), "session-locked");

    assert.equal((await stat(dir)).mode & 0o777, 0o700);
    assert.equal((await stat(file)).mode & 0o777, 0o600);
    assert.deepEqual(JSON.parse(await readFile(file, "utf8")), { "bridge:room-1": "session-locked" });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("SessionStore rejects symlinked state files before writing", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "bridge-session-store-symlink-"));
  try {
    const realFile = path.join(dir, "real-sessions.json");
    const file = path.join(dir, "sessions.json");
    await writeFile(realFile, "{}\n", { mode: 0o644 });
    await symlink(realFile, file);

    const store = new SessionStore(file, { idFactory: () => "session-linked" });
    await assert.rejects(
      () => store.rotate("bridge:room-1"),
      /session store file must not be a symlink/,
    );
    assert.equal(await readFile(realFile, "utf8"), "{}\n");
    assert.equal((await stat(realFile)).mode & 0o777, 0o644);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("SessionStore rejects symlinked state files before reading", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "bridge-session-store-read-symlink-"));
  try {
    const realFile = path.join(dir, "real-sessions.json");
    const file = path.join(dir, "sessions.json");
    await writeFile(realFile, JSON.stringify({ "bridge:room-1": "linked-session" }), { mode: 0o644 });
    await symlink(realFile, file);

    const store = new SessionStore(file);
    await assert.rejects(
      () => store.get("bridge:room-1"),
      /session store file must not be a symlink/,
    );
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("SessionStore rejects symlinked temporary state files before writing", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "bridge-session-store-temp-symlink-"));
  const originalDateNow = Date.now;
  try {
    const file = path.join(dir, "sessions.json");
    const target = path.join(dir, "target.tmp");
    const temp = `${file}.${process.pid}.123456.tmp`;
    await writeFile(target, "do not overwrite\n", { mode: 0o644 });
    await symlink(target, temp);
    Date.now = () => 123456;

    const store = new SessionStore(file, { idFactory: () => "session-temp-linked" });
    await assert.rejects(
      () => store.rotate("bridge:room-1"),
      /session store temporary file must not be a symlink/,
    );
    assert.equal(await readFile(target, "utf8"), "do not overwrite\n");
  } finally {
    Date.now = originalDateNow;
    await rm(dir, { recursive: true, force: true });
  }
});

test("SessionStore rejects symlinked state directories before chmod or writing", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "bridge-session-store-dir-symlink-"));
  try {
    const realDir = path.join(root, "real-state");
    const dir = path.join(root, "state");
    await mkdir(realDir);
    await chmod(realDir, 0o755);
    await symlink(realDir, dir);

    const store = new SessionStore(path.join(dir, "sessions.json"), { idFactory: () => "session-linked-dir" });
    await assert.rejects(
      () => store.rotate("bridge:room-1"),
      /session store directory must not be a symlink/,
    );
    assert.deepEqual(await readdir(realDir), []);
    assert.equal((await stat(realDir)).mode & 0o777, 0o755);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("SessionStore rejects symlinked state directory ancestors before chmod or writing", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "bridge-session-store-dir-ancestor-symlink-"));
  try {
    const realParent = path.join(root, "real-parent");
    const linkedParent = path.join(root, "linked-parent");
    const dir = path.join(linkedParent, "state");
    await mkdir(realParent);
    await chmod(realParent, 0o755);
    await symlink(realParent, linkedParent);

    const store = new SessionStore(path.join(dir, "sessions.json"), { idFactory: () => "session-linked-ancestor" });
    await assert.rejects(
      () => store.rotate("bridge:room-1"),
      /session store directory ancestor must not be a symlink/,
    );
    assert.deepEqual(await readdir(realParent), []);
    assert.equal((await stat(realParent)).mode & 0o777, 0o755);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
