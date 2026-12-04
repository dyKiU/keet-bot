import assert from "node:assert/strict";
import test from "node:test";

import { CommandRouter, type CommandContext } from "../src/commands/router.js";
import type { AgentProvider } from "../src/providers/provider.js";
import { SessionStore } from "../src/sessions/session-store.js";

function context(overrides: Partial<CommandContext> = {}): CommandContext {
  const posts: string[] = [];
  return {
    roomId: "room-1",
    member: { id: "member-1", displayName: "Pat" },
    args: [],
    raw: "",
    post: async (text) => {
      posts.push(text);
    },
    sessions: new SessionStore("/tmp/command-router-test.json"),
    provider: { id: "test-provider", async *reply() {} } satisfies AgentProvider,
    ...overrides,
  };
}

test("CommandRouter parses commands with default prefix and whitespace args", async () => {
  let seen: CommandContext | undefined;
  const router = new CommandRouter([
    {
      name: "echo",
      help: "Echo input.",
      run: async (ctx) => {
        seen = ctx;
      },
    },
  ]);

  const handled = await router.dispatch("/echo  alpha   beta  ", context());

  assert.equal(handled, true);
  assert.equal(seen?.raw, "/echo  alpha   beta  ");
  assert.deepEqual(seen?.args, ["alpha", "beta"]);
});

test("CommandRouter matches commands case-insensitively and supports aliases", async () => {
  let count = 0;
  const router = new CommandRouter([
    {
      name: "new",
      aliases: ["reset"],
      help: "Start a fresh session.",
      run: async () => {
        count += 1;
      },
    },
  ]);

  assert.equal(await router.dispatch("/RESET", context()), true);
  assert.equal(await router.dispatch("/NeW", context()), true);
  assert.equal(count, 2);
});

test("CommandRouter ignores messages outside the configured prefix", async () => {
  const router = new CommandRouter([
    {
      name: "help",
      help: "Show help.",
      run: async () => assert.fail("command should not run"),
    },
  ], { prefix: "!" });

  assert.equal(await router.dispatch("/help", context()), false);
});

test("CommandRouter rejects whitespace-only prefixes", () => {
  assert.throws(() => new CommandRouter([], { prefix: "" }), /Command prefix must be a non-empty string/);
  assert.throws(() => new CommandRouter([], { prefix: "   " }), /Command prefix must be a non-empty string/);
  assert.throws(() => new CommandRouter([], { prefix: "\t" }), /Command prefix must be a non-empty string/);
});

test("CommandRouter rejects blank command names and aliases", () => {
  assert.throws(
    () => new CommandRouter([{ name: "", help: "No name.", run: async () => {} }]),
    /Command name must be a non-empty string/,
  );
  assert.throws(
    () => new CommandRouter([{ name: "help", aliases: ["   "], help: "Show help.", run: async () => {} }]),
    /Command alias must be a non-empty string/,
  );
});

test("CommandRouter handles unknown prefixed commands without provider dispatch", async () => {
  const posts: string[] = [];
  const router = new CommandRouter([]);

  const handled = await router.dispatch("/missing", context({
    post: async (text) => {
      posts.push(text);
    },
  }));

  assert.equal(handled, true);
  assert.deepEqual(posts, ["unknown command — try /help"]);
});
