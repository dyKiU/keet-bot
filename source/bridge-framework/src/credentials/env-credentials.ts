import type { CredentialProvider, ResolvedBackend } from "./credential-provider.js";

export class EnvCredentialProvider implements CredentialProvider {
  constructor(private readonly backend: ResolvedBackend) {}

  static fromEnv(env: NodeJS.ProcessEnv = process.env): EnvCredentialProvider {
    return new EnvCredentialProvider({
      baseUrl: envValue(env.V1_CHAT_BASE_URL) ?? "http://127.0.0.1:8642/v1",
      model: envValue(env.V1_CHAT_MODEL) ?? "hermes-agent",
      apiKey: apiKeyFromEnv(env),
    });
  }

  async resolve(_ctx: { roomId: string; memberId: string }): Promise<ResolvedBackend> {
    return { ...this.backend };
  }
}

export function apiKeyFromEnv(env: NodeJS.ProcessEnv = process.env): string | undefined {
  return envValue(env.V1_CHAT_API_KEY) ?? envValue(env.OPENAI_API_KEY);
}

function envValue(value: string | undefined): string | undefined {
  if (value === undefined) return undefined;
  return value.trim().length === 0 ? undefined : value;
}
