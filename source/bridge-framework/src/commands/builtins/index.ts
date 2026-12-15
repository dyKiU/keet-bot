import type { ModelSwitchable } from "../../providers/provider.js";
import type { Command, CommandContext } from "../router.js";

export function createBuiltInCommands(): Command[] {
  const commands: Command[] = [
    {
      name: "help",
      help: "Show available commands.",
      run: async (ctx) => {
        await ctx.post(commands.map((command) => `/${command.name} - ${command.help}`).join("\n"));
      },
    },
    {
      name: "new",
      aliases: ["reset"],
      help: "Start a fresh session.",
      run: async (ctx) => {
        await ctx.sessions.rotate(sessionBaseKey(ctx));
        await ctx.post("fresh session started");
      },
    },
    {
      name: "model",
      help: "Show or change the provider model.",
      run: async (ctx) => {
        const provider = asModelSwitchable(ctx.provider);
        if (!ctx.args[0]) {
          const model = provider ? provider.getModel() : "unavailable";
          await ctx.post(`provider ${ctx.provider.id} model ${model}`);
          return;
        }

        if (!provider) {
          await ctx.post("model switching not supported");
          return;
        }

        try {
          provider.setModel(ctx.args[0]);
          await ctx.post(`model set to ${provider.getModel()}`);
        } catch (error) {
          await ctx.post(error instanceof Error ? error.message : String(error));
        }
      },
    },
    {
      name: "status",
      help: "Show room, provider, session, and uptime.",
      run: async (ctx) => {
        const provider = asModelSwitchable(ctx.provider);
        const baseKey = sessionBaseKey(ctx);
        const effectiveKey = ctx.sessionKey ?? await ctx.sessions.get(baseKey) ?? baseKey;
        const parts = [
          `room ${ctx.roomId}`,
          `provider ${ctx.provider.id}`,
        ];
        if (provider) parts.push(`model ${provider.getModel()}`);
        parts.push(`session ${effectiveKey}`, `uptime ${formatDuration(ctx.uptimeMs?.() ?? 0)}`);
        await ctx.post(parts.join(" | "));
      },
    },
  ];
  return commands;
}

function asModelSwitchable(provider: CommandContext["provider"]): ModelSwitchable | undefined {
  const candidate = provider as Partial<ModelSwitchable>;
  return typeof candidate.getModel === "function" && typeof candidate.setModel === "function"
    ? candidate as ModelSwitchable
    : undefined;
}

function sessionBaseKey(ctx: CommandContext): string {
  return ctx.sessionBaseKey ?? ctx.sessionKey ?? `bridge:${ctx.roomId}`;
}

function formatDuration(ms: number): string {
  const totalSeconds = Math.max(0, Math.floor(ms / 1000));
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  const parts: string[] = [];
  if (hours) parts.push(`${hours}h`);
  if (minutes) parts.push(`${minutes}m`);
  if (seconds || parts.length === 0) parts.push(`${seconds}s`);
  return parts.join(" ");
}
