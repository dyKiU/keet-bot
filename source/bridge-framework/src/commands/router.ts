import type { AgentProvider } from "../providers/provider.js";
import type { SessionStore } from "../sessions/session-store.js";

export interface Command {
  name: string;
  aliases?: string[] | undefined;
  help: string;
  run(ctx: CommandContext): Promise<void>;
}

export interface CommandContext {
  roomId: string;
  member: { id: string; displayName?: string };
  args: string[];
  raw: string;
  post(text: string): Promise<void>;
  sessions: SessionStore;
  provider: AgentProvider;
  sessionBaseKey?: string | undefined;
  sessionKey?: string | undefined;
  uptimeMs?: (() => number) | undefined;
}

export interface CommandRouterOptions {
  prefix?: string | undefined;
}

export class CommandRouter {
  readonly prefix: string;

  private readonly commandList: Command[];
  private readonly commands = new Map<string, Command>();

  constructor(commands: Command[], options: CommandRouterOptions = {}) {
    this.prefix = options.prefix ?? "/";
    if (this.prefix.trim().length === 0) throw new Error("Command prefix must be a non-empty string");
    this.commandList = [...commands];
    for (const command of commands) {
      this.registerName(command.name, command);
      for (const alias of command.aliases ?? []) {
        this.registerName(alias, command, "Command alias");
      }
    }
  }

  list(): readonly Command[] {
    return this.commandList;
  }

  async dispatch(message: string, ctx: CommandContext): Promise<boolean> {
    if (!message.startsWith(this.prefix)) return false;

    const parsed = this.parse(message);
    if (!parsed) {
      await ctx.post(`unknown command — try ${this.prefix}help`);
      return true;
    }

    const command = this.commands.get(parsed.name.toLocaleLowerCase());
    if (!command) {
      await ctx.post(`unknown command — try ${this.prefix}help`);
      return true;
    }

    await command.run({
      ...ctx,
      args: parsed.args,
      raw: message,
    });
    return true;
  }

  private parse(message: string): { name: string; args: string[] } | undefined {
    const body = message.slice(this.prefix.length).trim();
    if (!body) return undefined;
    const [name, ...args] = body.split(/\s+/);
    return name ? { name, args } : undefined;
  }

  private registerName(name: string, command: Command, label = "Command name"): void {
    if (name.trim().length === 0) throw new Error(`${label} must be a non-empty string`);
    const key = name.toLocaleLowerCase();
    if (this.commands.has(key)) {
      throw new Error(`Duplicate command name or alias: ${name}`);
    }
    this.commands.set(key, command);
  }
}
