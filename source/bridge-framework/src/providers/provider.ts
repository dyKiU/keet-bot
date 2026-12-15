export interface AgentReplyContext {
  roomId: string;
  member: { id: string; displayName?: string };
  text: string;
  sessionKey: string;
  signal?: AbortSignal;
}

export interface AgentProvider {
  readonly id: string;
  reply(ctx: AgentReplyContext): AsyncIterable<string>;
}

export interface ModelSwitchable {
  getModel(): string;
  setModel(model: string): void;
}
