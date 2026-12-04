import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { createBuiltInCommands } from "../src/commands/builtins/index.js";
import type { CommandContext } from "../src/commands/router.js";
import { HermesProvider } from "../src/providers/hermes.js";
import type { AgentProvider, ModelSwitchable } from "../src/providers/provider.js";
import { SessionStore } from "../src/sessions/session-store.js";

async function withContext(
  run: (ctx: CommandContext, posts: string[], store: SessionStore) => Promise<void>,
): Promise<void> {
  const dir = await mkdtemp(path.join(os.tmpdir(), "bridge-command-builtins-"));
  try {
    const posts: string[] = [];
    const store = new SessionStore(path.join(dir, "sessions.json"), { idFactory: () => "session-fresh" });
    const ctx: CommandContext = {
      roomId: "room-1",
      member: { id: "member-1", displayName: "Pat" },
      args: [],
      raw: "",
      post: async (text) => {
        posts.push(text);
      },
      sessions: store,
      provider: { id: "test-provider", async *reply() {} } satisfies AgentProvider,
      sessionBaseKey: "bridge:room-1",
      sessionKey: "bridge:room-1",
      uptimeMs: () => 65000,
    };
    await run(ctx, posts, store);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

test("/help lists built-in commands with help text", async () => {
  await withContext(async (ctx, posts) => {
    const help = createBuiltInCommands().find((command) => command.name === "help");
    assert.ok(help);

    await help.run(ctx);

    assert.match(posts[0] ?? "", /\/help - /);
    assert.match(posts[0] ?? "", /\/new - /);
    assert.match(posts[0] ?? "", /\/model - /);
    assert.match(posts[0] ?? "", /\/status - /);
  });
});

test("/new rotates the base session key and /reset is its alias", async () => {
  await withContext(async (ctx, posts, store) => {
    const fresh = createBuiltInCommands().find((command) => command.name === "new");
    assert.ok(fresh);

    assert.deepEqual(fresh.aliases, ["reset"]);
    await fresh.run(ctx);

    assert.equal(await store.get("bridge:room-1"), "session-fresh");
    assert.deepEqual(posts, ["fresh session started"]);
  });
});

test("/model shows provider id and current model when exposed", async () => {
  await withContext(async (ctx, posts) => {
    const provider: AgentProvider & ModelSwitchable = {
      id: "switchable",
      getModel: () => "model-a",
      setModel: () => {},
      async *reply() {},
    };
    ctx.provider = provider;
    const model = createBuiltInCommands().find((command) => command.name === "model");
    assert.ok(model);

    await model.run(ctx);

    assert.deepEqual(posts, ["provider switchable model model-a"]);
  });
});

test("/model sets supported provider models and rejects unsupported providers", async () => {
  await withContext(async (ctx, posts) => {
    let selected = "model-a";
    const model = createBuiltInCommands().find((command) => command.name === "model");
    assert.ok(model);

    const provider: AgentProvider & ModelSwitchable = {
      id: "switchable",
      getModel: () => selected,
      setModel: (next) => {
        selected = next;
      },
      async *reply() {},
    };
    ctx.provider = provider;
    await model.run({ ...ctx, args: ["model-b"] });
    assert.equal(selected, "model-b");
    assert.equal(posts.at(-1), "model set to model-b");

    ctx.provider = { id: "plain", async *reply() {} } satisfies AgentProvider;
    await model.run({ ...ctx, args: ["model-c"] });
    assert.equal(posts.at(-1), "model switching not supported");
  });
});

test("HermesProvider exposes model switching while preserving hermes-agent validation", async () => {
  const provider = new HermesProvider({
    baseUrl: "http://127.0.0.1:8642/v1",
    model: "hermes-agent",
  });

  assert.equal(provider.getModel(), "hermes-agent");
  provider.setModel("hermes-agent/local");
  assert.equal(provider.getModel(), "hermes-agent/local");
  assert.throws(() => provider.setModel("gpt-4.1"), /HermesProvider requires a hermes-agent model/);
});

test("/model reports provider validation errors without throwing", async () => {
  await withContext(async (ctx, posts) => {
    const model = createBuiltInCommands().find((command) => command.name === "model");
    assert.ok(model);
    ctx.provider = new HermesProvider({
      baseUrl: "http://127.0.0.1:8642/v1",
      model: "hermes-agent",
    });

    await model.run({ ...ctx, args: ["gpt-4.1"] });

    assert.deepEqual(posts, ["HermesProvider requires a hermes-agent model"]);
  });
});

test("/status posts room, provider, model, session, and uptime summary", async () => {
  await withContext(async (ctx, posts) => {
    const provider: AgentProvider & ModelSwitchable = {
      id: "switchable",
      getModel: () => "model-a",
      setModel: () => {},
      async *reply() {},
    };
    ctx.provider = provider;
    const status = createBuiltInCommands().find((command) => command.name === "status");
    assert.ok(status);

    await status.run(ctx);

    assert.equal(posts[0], "room room-1 | provider switchable | model model-a | session bridge:room-1 | uptime 1m 5s");
  });
});
