import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync, existsSync } from "node:fs";
import path from "node:path";
import test from "node:test";

test("public framework contains no engine contract or private connector import", () => {
  const root = path.resolve(import.meta.dirname, "..");
  assert.equal(existsSync(path.join(root, "src/keet")), false);
  const files = execFileSync("git", ["ls-files", "src", "scripts", "cli"], { cwd: root, encoding: "utf8" }).trim().split("\n");
  for (const file of files) {
    if (!existsSync(path.join(root, file))) continue;
    assert.doesNotMatch(readFileSync(path.join(root, file), "utf8"), /core-worker\.bundle|METHOD_IDS_4|@holepunchto\/keet-|api\.core\.|private-keet-connector\//, file);
  }
});

test("public bot runs through a normalized connector without engine methods", async () => {
  const { runAgentLoop } = await import("../src/runtime/agent-loop.js");
  const abort = new AbortController();
  let reads = 0;
  const writes: string[] = [];
  const connector = {
    room: async () => ({ roomId: "demo", title: "Demo" }),
    history: async () => ++reads === 1 ? [] : [{ seq: 1, text: "hello", member: { id: "sender" } }],
    send: async (_room: string, text: string) => {
      writes.push(text);
      if (text === "[bridge] public answer") abort.abort();
      return { ok: true as const };
    },
    subscribe: () => { throw new Error("poll-only fixture"); },
  };
  await runAgentLoop(connector, {
    roomId: "demo", pollMs: 0, signal: abort.signal,
    provider: { id: "demo", async *reply() { yield "public answer"; } },
  });
  assert.ok(writes.includes("[bridge] public answer"));
});
