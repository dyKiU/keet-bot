import path from "node:path";
import { flag, rejectUnknownOptions } from "../src/app/cli-options.ts";
import { socketMessageConnector } from "../src/messaging/socket-connector.ts";
import { runAgentLoop } from "../src/runtime/agent-loop.ts";
import { HermesProvider } from "../src/providers/hermes.ts";
import { MessageCursorStore } from "../src/sessions/message-cursor-store.ts";
import { SessionStore } from "../src/sessions/session-store.ts";
import { apiKeyFromEnv } from "../src/credentials/env-credentials.ts";
import { CommandRouter } from "../src/commands/router.ts";
import { createBuiltInCommands } from "../src/commands/builtins/index.ts";

async function main() {
  const args = process.argv.slice(2);
  if (args.includes("--help")) { console.log("bot --socket <absolute-path> --room-id <room> --base-url <backend> --model <model> [--state-dir <absolute-path>] [--session-prefix <prefix>]"); return; }
  const keys = new Set(["--socket", "--room-id", "--base-url", "--model", "--state-dir", "--session-prefix"]);
  rejectUnknownOptions(args, new Set([...keys, "--native-forward"]), keys);
  const socket = flag(args, "--socket"); const roomId = flag(args, "--room-id");
  if (!socket || !roomId) throw new Error("socket and room-id are required");
  const stateDir = flag(args, "--state-dir");
  if (stateDir && !path.isAbsolute(stateDir)) throw new Error("state directory must be absolute");
  const abort = new AbortController();
  const stop = () => abort.abort(); process.once("SIGINT", stop); process.once("SIGTERM", stop);
  const prefix = flag(args, "--session-prefix") ?? "bridge";
  if (!/^[a-zA-Z0-9_-]+$/.test(prefix)) throw new Error("invalid session prefix");
  try {
    const connector = socketMessageConnector(socket);
    await runAgentLoop(connector, {
      roomId, subscribe: true, signal: abort.signal,
      provider: new HermesProvider({ baseUrl: flag(args, "--base-url") ?? "http://127.0.0.1:8642/v1", model: flag(args, "--model") ?? "hermes-agent", apiKey: apiKeyFromEnv(process.env), stripThink: true }),
      sessionKey: ({ roomId }) => `${prefix}:${roomId}`,
      ...(args.includes("--native-forward") ? { forwardMessage: (message, offline) => connector.forward(roomId, message, offline) } : {}),
      ...(stateDir ? { messageCursor: new MessageCursorStore(path.join(stateDir, "cursors.json")), sessions: new SessionStore(path.join(stateDir, "sessions.json")), commands: new CommandRouter(createBuiltInCommands()) } : {}),
    });
  } finally { process.removeListener("SIGINT", stop); process.removeListener("SIGTERM", stop); }
}
main().catch(() => { console.error("Bridge stopped: connector or provider request failed. Check private service diagnostics."); process.exitCode = 1; });
