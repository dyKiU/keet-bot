import assert from "node:assert/strict";
import { chmod, mkdir, mkdtemp, readdir, readFile, rm, stat, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { MessageCursorStore } from "../src/sessions/message-cursor-store.js";

test("MessageCursorStore persists max seq per room owner-only", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "message-cursor-store-"));
  try {
    const file = path.join(dir, "message-cursors.json");
    const store = new MessageCursorStore(file);
    await store.set("room-1", 7);
    await store.set("room-1", 5);
    await store.set("room-2", 2);

    const reloaded = new MessageCursorStore(file);
    assert.equal(await reloaded.get("room-1"), 7);
    assert.equal(await reloaded.get("room-2"), 2);
    assert.equal((await stat(dir)).mode & 0o777, 0o700);
    assert.equal((await stat(file)).mode & 0o777, 0o600);

    await chmod(file, 0o644);
    await reloaded.set("room-1", 8);
    assert.equal((await stat(file)).mode & 0o777, 0o600);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("MessageCursorStore rejects invalid cursors and tolerates corrupt files", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "message-cursor-store-invalid-"));
  try {
    const file = path.join(dir, "message-cursors.json");
    const store = new MessageCursorStore(file);
    await assert.rejects(() => store.set("", 1), /room id must be a non-empty string/);
    await assert.rejects(() => store.set("   ", 1), /room id must be a non-empty string/);
    await assert.rejects(() => store.set("room-1", -1), /non-negative integer/);
    await assert.rejects(() => store.set("room-1", 1.5), /non-negative integer/);

    const empty = new MessageCursorStore(path.join(dir, "missing.json"));
    assert.equal(await empty.get("room-1"), undefined);

    const corruptFile = path.join(dir, "corrupt.json");
    await writeFile(corruptFile, "{not json", "utf8");
    const corrupt = new MessageCursorStore(corruptFile);
    assert.equal(await corrupt.get("room-1"), undefined);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("MessageCursorStore rejects symlinked state files before writing", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "message-cursor-store-symlink-"));
  try {
    const realFile = path.join(dir, "real-message-cursors.json");
    const file = path.join(dir, "message-cursors.json");
    await writeFile(realFile, "{}\n", { mode: 0o644 });
    await symlink(realFile, file);

    const store = new MessageCursorStore(file);
    await assert.rejects(
      () => store.set("room-1", 42),
      /message cursor store file must not be a symlink/,
    );
    assert.equal(await readFile(realFile, "utf8"), "{}\n");
    assert.equal((await stat(realFile)).mode & 0o777, 0o644);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("MessageCursorStore rejects symlinked state files before reading", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "message-cursor-store-read-symlink-"));
  try {
    const realFile = path.join(dir, "real-message-cursors.json");
    const file = path.join(dir, "message-cursors.json");
    await writeFile(realFile, JSON.stringify({ "room-1": 42 }), { mode: 0o644 });
    await symlink(realFile, file);

    const store = new MessageCursorStore(file);
    await assert.rejects(
      () => store.get("room-1"),
      /message cursor store file must not be a symlink/,
    );
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("MessageCursorStore rejects symlinked temporary state files before writing", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "message-cursor-store-temp-symlink-"));
  const originalDateNow = Date.now;
  try {
    const file = path.join(dir, "message-cursors.json");
    const target = path.join(dir, "target.tmp");
    const temp = `${file}.${process.pid}.123456.tmp`;
    await writeFile(target, "do not overwrite\n", { mode: 0o644 });
    await symlink(target, temp);
    Date.now = () => 123456;

    const store = new MessageCursorStore(file);
    await assert.rejects(
      () => store.set("room-1", 42),
      /message cursor store temporary file must not be a symlink/,
    );
    assert.equal(await readFile(target, "utf8"), "do not overwrite\n");
  } finally {
    Date.now = originalDateNow;
    await rm(dir, { recursive: true, force: true });
  }
});

test("MessageCursorStore rejects symlinked state directories before chmod or writing", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "message-cursor-store-dir-symlink-"));
  try {
    const realDir = path.join(root, "real-state");
    const dir = path.join(root, "state");
    await mkdir(realDir);
    await chmod(realDir, 0o755);
    await symlink(realDir, dir);

    const store = new MessageCursorStore(path.join(dir, "message-cursors.json"));
    await assert.rejects(
      () => store.set("room-1", 42),
      /message cursor store directory must not be a symlink/,
    );
    assert.deepEqual(await readdir(realDir), []);
    assert.equal((await stat(realDir)).mode & 0o777, 0o755);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("MessageCursorStore rejects symlinked state directory ancestors before chmod or writing", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "message-cursor-store-dir-ancestor-symlink-"));
  try {
    const realParent = path.join(root, "real-parent");
    const linkedParent = path.join(root, "linked-parent");
    const dir = path.join(linkedParent, "state");
    await mkdir(realParent);
    await chmod(realParent, 0o755);
    await symlink(realParent, linkedParent);

    const store = new MessageCursorStore(path.join(dir, "message-cursors.json"));
    await assert.rejects(
      () => store.set("room-1", 42),
      /message cursor store directory ancestor must not be a symlink/,
    );
    assert.deepEqual(await readdir(realParent), []);
    assert.equal((await stat(realParent)).mode & 0o777, 0o755);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
