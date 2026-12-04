import type { ChatRequestMessage } from "../messaging/provider-protocol.js";
import type { AgentProvider, AgentReplyContext, ModelSwitchable } from "./provider.js";
import { type OpenAiClientOptions, streamChatCompletion } from "./openai.js";

export interface HermesProviderOptions extends Omit<OpenAiClientOptions, "sessionId" | "onResponseAccepted"> {
  stream?: typeof streamChatCompletion | undefined;
}

export class HermesProvider implements AgentProvider, ModelSwitchable {
  readonly id = "hermes";

  private readonly options: Omit<OpenAiClientOptions, "sessionId" | "onResponseAccepted">;
  private readonly stream: typeof streamChatCompletion;

  constructor(options: HermesProviderOptions) {
    if (!isHermesAgentModel(options.model)) {
      throw new Error("HermesProvider requires a hermes-agent model");
    }
    const { stream, ...openAiOptions } = options;
    this.options = openAiOptions;
    this.stream = stream ?? streamChatCompletion;
  }

  async *reply(ctx: AgentReplyContext): AsyncIterable<string> {
    const request: ChatRequestMessage = {
      type: "chat.request",
      id: `bridge-${Date.now()}`,
      prompt: ctx.text,
      ts: Date.now(),
    };

    yield* this.stream(request, {
      ...this.options,
      sessionId: ctx.sessionKey,
      signal: ctx.signal,
    });
  }

  getModel(): string {
    return this.options.model;
  }

  setModel(model: string): void {
    if (!isHermesAgentModel(model)) {
      throw new Error("HermesProvider requires a hermes-agent model");
    }
    this.options.model = model;
  }
}

function isHermesAgentModel(model: string): boolean {
  return model === "hermes-agent" || model.startsWith("hermes-agent/");
}
