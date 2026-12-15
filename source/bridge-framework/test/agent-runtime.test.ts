import assert from "node:assert/strict";
import test from "node:test";

import type { AgentProvider, AgentReplyContext } from "../src/providers/provider.js";
import { OpenAiHttpError } from "../src/providers/openai.js";
import {
  classifyProviderError,
  collectAnswer,
  DEFAULT_AGENT_TIMEOUT_MS,
  formatAssistantReply,
  modelThinkingText,
  shouldReply,
} from "../src/runtime/agent-loop.js";

test("shouldReply ignores empty, self, and thinking messages", () => {
  assert.equal(shouldReply({ seq: 1, text: "" }), false);
  assert.equal(shouldReply({ seq: 2, text: "   " }), false);
  assert.equal(shouldReply({ seq: 3, text: "[bridge] hello" }), false);
  assert.equal(shouldReply({ seq: 4, text: "[qvac] hello" }), false);
  assert.equal(shouldReply({ seq: 5, text: "[hermes-agent] is thinking..." }), false);
  assert.equal(shouldReply({ seq: 6, text: "hello bot" }), true);
  assert.equal(shouldReply({ seq: 7, text: "[custom] hello" }, "[custom]"), false);
  assert.equal(shouldReply({ seq: 8, text: "[bridge] hello" }, "[custom]"), false);
  assert.equal(shouldReply({ seq: 9, text: "[qvac] hello" }, "[custom]"), false);
});

test("formatAssistantReply prefixes non-empty answers", () => {
  assert.equal(formatAssistantReply(" hello "), "[bridge] hello");
  assert.equal(formatAssistantReply(" hello ", "[bridge]"), "[bridge] hello");
  assert.equal(formatAssistantReply(" hello ", " \n "), "[bridge] hello");
  assert.equal(formatAssistantReply("  "), undefined);
});

test("modelThinkingText formats and sanitizes model labels", () => {
  assert.equal(modelThinkingText("hermes-agent"), "[hermes-agent] is thinking...");
  assert.equal(modelThinkingText("bad\n[label]"), "[bad  label] is thinking...");
  assert.equal(modelThinkingText("   "), "[model] is thinking...");
});

test("collectAnswer streams from the injected provider", async () => {
  let seenContext: AgentReplyContext | undefined;
  let thinking = false;
  const provider: AgentProvider = {
    id: "test-provider",
    async *reply(ctx) {
      seenContext = ctx;
      yield "hello";
      yield " there";
    },
  };
  const ctx: AgentReplyContext = {
    roomId: "room-9",
    member: { id: "member-1", displayName: "Pat" },
    text: "hello?",
    sessionKey: "bridge:room-9",
  };
  const answer = await collectAnswer(ctx, provider, async () => {
    thinking = true;
  });

  assert.equal(answer, "hello there");
  assert.equal(thinking, true);
  assert.equal(seenContext, ctx);
});

test("collectAnswer reports thinking before the first provider chunk", async () => {
  let thinking = false;
  let providerStartedAfterThinking = false;
  let releaseProvider: (() => void) | undefined;
  const providerReleased = new Promise<void>((resolve) => {
    releaseProvider = resolve;
  });
  const provider: AgentProvider = {
    id: "test-provider",
    async *reply() {
      providerStartedAfterThinking = thinking;
      await providerReleased;
      yield "ready";
    },
  };
  const ctx: AgentReplyContext = {
    roomId: "room-9",
    member: { id: "member-1", displayName: "Pat" },
    text: "hello?",
    sessionKey: "bridge:room-9",
  };
  const answerPromise = collectAnswer(ctx, provider, async () => {
    thinking = true;
  });

  await waitFor(() => providerStartedAfterThinking);
  releaseProvider?.();

  assert.equal(await answerPromise, "ready");
  assert.equal(thinking, true);
});

test("default agent timeout allows cold local model loads", () => {
  assert.equal(DEFAULT_AGENT_TIMEOUT_MS, 180000);
});

test("classifyProviderError separates retryable backend failures from other errors", () => {
  assert.equal(classifyProviderError(new OpenAiHttpError(429, "rate limited")), "busy");
  assert.equal(classifyProviderError(new OpenAiHttpError(503, "temporarily unavailable")), "busy");
  assert.equal(classifyProviderError(new Error("request timed out after 30000ms")), "busy");
  assert.equal(classifyProviderError(new OpenAiHttpError(401, "bad key")), "other");
  assert.equal(classifyProviderError(new Error("invalid prompt")), "other");
});

async function waitFor(predicate: () => boolean): Promise<void> {
  for (let attempt = 0; attempt < 20; attempt += 1) {
    if (predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
  assert.equal(predicate(), true);
}
