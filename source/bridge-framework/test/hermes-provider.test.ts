import assert from "node:assert/strict";
import test from "node:test";

import { HermesProvider } from "../src/providers/hermes.js";
import type { AgentProvider } from "../src/providers/provider.js";

test("HermesProvider conforms to AgentProvider and sends session header", async () => {
  const originalFetch = globalThis.fetch;
  let seenHeaders: Headers | undefined;
  let seenBody: { model?: string; messages?: Array<{ role: string; content: string }> } | undefined;

  globalThis.fetch = async (_input, init) => {
    seenHeaders = new Headers(init?.headers as HeadersInit | undefined);
    seenBody = JSON.parse(String(init?.body)) as typeof seenBody;
    return {
      ok: true,
      status: 200,
      body: null,
      json: async () => ({
        choices: [{ message: { role: "assistant", content: "provider ok" } }],
      }),
      text: async () => "",
    } as Response;
  };

  try {
    const provider: AgentProvider = new HermesProvider({
      baseUrl: "http://127.0.0.1:8642/v1",
      model: "hermes-agent",
      apiKey: "test-key",
    });
    const chunks: string[] = [];
    for await (const chunk of provider.reply({
      roomId: "room-1",
      member: { id: "member-1", displayName: "Pat" },
      text: "hello",
      sessionKey: "bridge:room-1",
    })) {
      chunks.push(chunk);
    }

    assert.equal(provider.id, "hermes");
    assert.equal(chunks.join(""), "provider ok");
    assert.equal(seenHeaders?.get("Authorization"), "Bearer test-key");
    assert.equal(seenHeaders?.get("X-Hermes-Session-Id"), "bridge:room-1");
    assert.equal(seenBody?.model, "hermes-agent");
    assert.deepEqual(seenBody?.messages, [{ role: "user", content: "hello" }]);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("HermesProvider forwards the reply abort signal to fetch", async () => {
  const originalFetch = globalThis.fetch;
  const abort = new AbortController();
  let seenSignal: AbortSignal | null | undefined;

  globalThis.fetch = async (_input, init) => {
    seenSignal = init?.signal;
    return {
      ok: true,
      status: 200,
      body: null,
      json: async () => ({
        choices: [{ message: { role: "assistant", content: "ok" } }],
      }),
      text: async () => "",
    } as Response;
  };

  try {
    const provider: AgentProvider = new HermesProvider({
      baseUrl: "http://127.0.0.1:8642/v1",
      model: "hermes-agent",
    });
    const chunks: string[] = [];
    for await (const chunk of provider.reply({
      roomId: "room-1",
      member: { id: "member-1", displayName: "Pat" },
      text: "hello",
      sessionKey: "bridge:room-1",
      signal: abort.signal,
    })) {
      chunks.push(chunk);
    }

    assert.equal(chunks.join(""), "ok");
    assert.equal(seenSignal, abort.signal);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("HermesProvider rejects non-Hermes agent models", () => {
  assert.throws(() => new HermesProvider({
    baseUrl: "http://127.0.0.1:8642/v1",
    model: "gpt-4.1",
  }), /HermesProvider requires a hermes-agent model/);
});
