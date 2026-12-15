import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, stat, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { ControlDeliveryStore } from "../src/runtime/control-delivery-store.js";

const request = { deliveryId: "cron:private-job:run-1", roomId: "private-room", text: "private body" };

test("control delivery store persists completed delivery IDs without plaintext", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "bridge-deliveries-"));
  const file = path.join(dir, "control-deliveries.json");
  const store = new ControlDeliveryStore(file);

  assert.deepEqual(await store.find(request), { kind: "new" });
  await store.complete(request, { messageId: "42", suppressed: false });
  assert.deepEqual(await new ControlDeliveryStore(file).find(request), {
    kind: "duplicate",
    messageId: "42",
    suppressed: false,
  });
  assert.deepEqual(await store.find({ ...request, text: "different" }), { kind: "conflict" });

  const persisted = await readFile(file, "utf8");
  assert.doesNotMatch(persisted, /cron:private-job|private-room|private body/);
  assert.equal((await stat(file)).mode & 0o777, 0o600);
});

test("control delivery store bounds oldest completed entries", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "bridge-deliveries-"));
  const file = path.join(dir, "control-deliveries.json");
  const store = new ControlDeliveryStore(file, { maximumEntries: 2 });
  for (const deliveryId of ["one", "two", "three"]) {
    await store.complete({ ...request, deliveryId }, {});
  }

  assert.deepEqual(await store.find({ ...request, deliveryId: "one" }), { kind: "new" });
  assert.equal((await store.find({ ...request, deliveryId: "two" })).kind, "duplicate");
  assert.equal((await store.find({ ...request, deliveryId: "three" })).kind, "duplicate");
});

test("control delivery store preserves completions from independent instances", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "bridge-deliveries-"));
  const file = path.join(dir, "control-deliveries.json");
  const firstRequest = { ...request, deliveryId: "cron:first" };
  const secondRequest = { ...request, deliveryId: "cron:second" };
  const first = new ControlDeliveryStore(file);
  const second = new ControlDeliveryStore(file);

  assert.deepEqual(await first.find(firstRequest), { kind: "new" });
  await second.complete(secondRequest, { messageId: "2" });
  await first.complete(firstRequest, { messageId: "1" });

  const restarted = new ControlDeliveryStore(file);
  assert.deepEqual(await restarted.find(firstRequest), { kind: "duplicate", messageId: "1" });
  assert.deepEqual(await restarted.find(secondRequest), { kind: "duplicate", messageId: "2" });
});

test("control delivery store serializes concurrent independent completions", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "bridge-deliveries-"));
  const file = path.join(dir, "control-deliveries.json");
  const stores = [new ControlDeliveryStore(file), new ControlDeliveryStore(file)];
  const requests = Array.from({ length: 12 }, (_, index) => ({
    ...request,
    deliveryId: `cron:concurrent:${index}`,
  }));

  await Promise.all(requests.map(async (item, index) => {
    await stores[index % stores.length]!.complete(item, { messageId: String(index) });
  }));

  const restarted = new ControlDeliveryStore(file);
  for (const [index, item] of requests.entries()) {
    assert.deepEqual(await restarted.find(item), { kind: "duplicate", messageId: String(index) });
  }
  await assert.rejects(stat(`${file}.lock`), /ENOENT/);
});

test("control delivery store fails closed without overwriting a colliding temporary file", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "bridge-deliveries-"));
  const file = path.join(dir, "control-deliveries.json");
  const now = 1_721_111_111_112;
  const temp = `${file}.${process.pid}.${now}.tmp`;
  const sentinel = "operator-owned\n";
  await writeFile(temp, sentinel, { mode: 0o600 });
  const store = new ControlDeliveryStore(file, { now: () => now });

  await assert.rejects(
    store.complete(request, { messageId: "42" }),
    /temporary control delivery state file already exists/,
  );
  assert.equal(await readFile(temp, "utf8"), sentinel);

  await rm(temp);
  await store.complete(request, { messageId: "42" });
  assert.deepEqual(await new ControlDeliveryStore(file).find(request), {
    kind: "duplicate",
    messageId: "42",
  });
});

test("control delivery store fails closed for corrupt and symlinked state", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "bridge-deliveries-"));
  const corrupt = path.join(dir, "corrupt.json");
  await writeFile(corrupt, "{}\n");
  await assert.rejects(new ControlDeliveryStore(corrupt).find(request), /invalid control delivery store/);

  const real = path.join(dir, "real.json");
  const linked = path.join(dir, "linked.json");
  await writeFile(real, "{}\n");
  await symlink(real, linked);
  await assert.rejects(new ControlDeliveryStore(linked).find(request), /must not be a symlink/);
});

test("control delivery store rejects symlinked lock files", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "bridge-deliveries-"));
  const file = path.join(dir, "control-deliveries.json");
  const target = path.join(dir, "lock-target");
  await writeFile(target, "do not remove\n");
  await symlink(target, `${file}.lock`);

  await assert.rejects(
    new ControlDeliveryStore(file).find(request),
    /control delivery store lock file must not be a symlink/,
  );
  assert.equal(await readFile(target, "utf8"), "do not remove\n");
});

test("control delivery store rejects symlinked ancestors before reading", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "bridge-deliveries-"));
  const realDir = path.join(dir, "real");
  const linkedDir = path.join(dir, "linked");
  const realFile = path.join(realDir, "control-deliveries.json");
  await new ControlDeliveryStore(realFile).complete(request, {});
  await symlink(realDir, linkedDir, "dir");

  await assert.rejects(
    new ControlDeliveryStore(path.join(linkedDir, "control-deliveries.json")).find(request),
    /directory ancestor must not be a symlink/,
  );
});
