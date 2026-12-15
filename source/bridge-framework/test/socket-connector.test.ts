import assert from "node:assert/strict";
import { EventEmitter, once } from "node:events";
import { chmod, lstat, mkdtemp, realpath, rm, symlink } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { serveMessageConnector, socketMessageConnector, validateMessages } from "../src/messaging/socket-connector.js";
import type { MessageConnector, MessageSubscription } from "../src/messaging/connector.js";

async function fixture() {
  const dir = await mkdtemp(path.join(await realpath(os.tmpdir()), "bridge-contract-"));
  const socket = path.join(dir, "connector.sock");
  const stream = new EventEmitter() as MessageSubscription;
  stream.destroy = () => {};
  const posted: string[] = [];
  const forwarded: number[] = [];
  const connector: MessageConnector = {
    room: async roomId => ({ roomId, title: "Fixture" }),
    history: async () => [{ seq: 1, text: "hello" }],
    send: async (_room, text) => { posted.push(text); return { ok: true, messageId: "2" }; },
    subscribe: () => stream,
    forward: async (_room, message) => { forwarded.push(message.seq); },
  };
  const server = await serveMessageConnector(socket, connector, ["room"]);
  return { dir, socket, stream, posted, forwarded, server, client: socketMessageConnector(socket), async close() { await server.close(); await rm(dir, { recursive: true, force: true }); } };
}

test("normalized history, send, subscription and native handoff cross an owner-only socket", async () => {
  const f = await fixture();
  try {
    assert.equal((await lstat(f.socket)).mode & 0o777, 0o600);
    assert.deepEqual(await f.client.room("room"), { roomId: "room", title: "Fixture" });
    assert.deepEqual(await f.client.history("room", {}), [{ seq: 1, text: "hello" }]);
    assert.deepEqual(await f.client.send("room", "reply"), { ok: true, messageId: "2" });
    await f.client.forward!("room", { seq: 1, text: "hello" }, false);
    assert.deepEqual(f.forwarded, [1]);
    const subscription = f.client.subscribe("room");
    const received = once(subscription, "data");
    const interval = setInterval(() => f.stream.emit("data", [{ seq: 3, text: "new message" }]), 10);
    try { assert.deepEqual((await received)[0], [{ seq: 3, text: "new message" }]); }
    finally { clearInterval(interval); subscription.destroy(); }
    assert.deepEqual(f.posted, ["reply"]);
  } finally { await f.close(); }
});

test("unauthorized rooms and capability-shaped extra fields never reach the connector", async () => {
  const f = await fixture();
  try {
    await assert.rejects(f.client.send("other-room", "reply"), /connector request failed/);
    assert.deepEqual(f.posted, []);
    assert.throws(() => validateMessages([{ seq: 1, text: "", voice: [{ mimeType: "audio/mp4", name: "voice", url: "private-capability" }] }]), /unknown connector field/);
    await assert.rejects(f.client.forward!("room", { seq: 1, text: "x", privateKey: "fixture" } as any, false), /unknown connector field/);
    assert.deepEqual(f.forwarded, []);
  } finally { await f.close(); }
});

test("socket client refuses a symlink or a group-readable socket", async () => {
  const f = await fixture();
  try {
    const link = path.join(f.dir, "linked.sock"); await symlink(f.socket, link);
    await assert.rejects(socketMessageConnector(link).room("room"), /owner-only/);
    await chmod(f.socket, 0o660);
    await assert.rejects(f.client.room("room"), /owner-only/);
    await chmod(f.socket, 0o600);
  } finally { await f.close(); }
});

test("starting a second server does not remove a live socket", async () => {
  const f = await fixture();
  try {
    await assert.rejects(serveMessageConnector(f.socket, {} as MessageConnector, ["room"]), /EADDRINUSE/);
    assert.equal((await f.client.room("room")).roomId, "room");
  } finally { await f.close(); }
});
