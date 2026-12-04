import assert from "node:assert/strict";
import test from "node:test";

import { EnvCredentialProvider } from "../src/credentials/env-credentials.js";

test("EnvCredentialProvider resolves the same backend for any member", async () => {
  const provider = new EnvCredentialProvider({
    baseUrl: "http://127.0.0.1:8642/v1",
    model: "hermes-agent",
    apiKey: "test-key",
  });

  assert.deepEqual(await provider.resolve({ roomId: "room-1", memberId: "member-1" }), {
    baseUrl: "http://127.0.0.1:8642/v1",
    model: "hermes-agent",
    apiKey: "test-key",
  });
  assert.deepEqual(await provider.resolve({ roomId: "room-2", memberId: "member-2" }), {
    baseUrl: "http://127.0.0.1:8642/v1",
    model: "hermes-agent",
    apiKey: "test-key",
  });
});

test("EnvCredentialProvider can resolve from an env object", async () => {
  const provider = EnvCredentialProvider.fromEnv({
    V1_CHAT_BASE_URL: "http://backend.test/v1",
    V1_CHAT_MODEL: "hermes-agent/small",
    V1_CHAT_API_KEY: "env-key",
  });

  assert.deepEqual(await provider.resolve({ roomId: "room-1", memberId: "member-1" }), {
    baseUrl: "http://backend.test/v1",
    model: "hermes-agent/small",
    apiKey: "env-key",
  });
});

test("EnvCredentialProvider falls back past blank env values", async () => {
  const provider = EnvCredentialProvider.fromEnv({
    V1_CHAT_BASE_URL: "   ",
    V1_CHAT_MODEL: "",
    V1_CHAT_API_KEY: "   ",
    OPENAI_API_KEY: "openai-key",
  });

  assert.deepEqual(await provider.resolve({ roomId: "room-1", memberId: "member-1" }), {
    baseUrl: "http://127.0.0.1:8642/v1",
    model: "hermes-agent",
    apiKey: "openai-key",
  });
});
