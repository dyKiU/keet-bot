import { EventEmitter } from "node:events";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { serveMessageConnector, socketMessageConnector } from "../src/messaging/socket-connector.ts";
import { runAgentLoop } from "../src/runtime/agent-loop.ts";

const dir = await mkdtemp(path.join(await realpath(os.tmpdir()), "bridge-demo-"));
const abort = new AbortController();
const deadline = setTimeout(() => abort.abort(new Error("demo timed out")), 5000);
let answered = false;
const connector = {
  room: async roomId => ({ roomId, title: "Public framework demo" }),
  history: async () => [],
  send: async (_roomId, text) => {
    if (text === "[bridge] Hello from the public V2 bot.") { answered = true; abort.abort(); }
    return { ok: true };
  },
  subscribe() {
    const stream = new EventEmitter();
    const timer = setTimeout(() => stream.emit("data", [{ seq: 1, text: "Hello", member: { id: "demo-user" } }]), 25);
    stream.destroy = () => clearTimeout(timer);
    return stream;
  },
};
let server;
try {
  server = await serveMessageConnector(path.join(dir, "connector.sock"), connector, ["demo"]);
  await runAgentLoop(socketMessageConnector(path.join(dir, "connector.sock")), {
    roomId: "demo", subscribe: true, signal: abort.signal,
    provider: { id: "demo", async *reply() { yield "Hello from the public V2 bot."; } },
  });
  if (!answered) throw new Error("demo did not deliver a reply");
  console.log("Demo passed: message and reply crossed the generic local socket.");
} finally { clearTimeout(deadline); await server?.close(); await rm(dir, { recursive: true, force: true }); }
