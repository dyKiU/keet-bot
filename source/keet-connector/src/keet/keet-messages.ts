export interface KeetLiveChatMessage {
  seq: number;
  timestamp?: number | undefined;
  member?: { id: string; displayName?: string } | undefined;
  author?: string | undefined;
  text: string;
  voice?: KeetVoiceAttachment[] | undefined;
}

export interface KeetVoiceAttachment {
  mimeType: string;
  name: string;
  durationMs?: number | undefined;
}

export function summarizeKeetChatMessage(value: unknown): KeetLiveChatMessage | undefined {
  if (!value || typeof value !== "object") return undefined;
  const item = value as Record<string, unknown>;
  const seq = item.seq;
  if (typeof seq !== "number") return undefined;

  const member = item.member && typeof item.member === "object" ? item.member as Record<string, unknown> : {};
  const chat = item.chat && typeof item.chat === "object" ? item.chat as Record<string, unknown> : {};
  const message = item.message && typeof item.message === "object" ? item.message as Record<string, unknown> : {};
  const nestedChat = message.chat && typeof message.chat === "object" ? message.chat as Record<string, unknown> : {};
  const text = chat.text ?? nestedChat.text ?? message.text;
  const files = Array.isArray(message.files) ? message.files : Array.isArray(item.files) ? item.files : [];
  const voice = files.flatMap((file: any): KeetVoiceAttachment[] => {
    const metadata = file?.metadata ?? file?.entry?.file?.metadata;
    if (typeof metadata?.mimetype !== "string" || !metadata.mimetype.startsWith("audio/")) return [];
    return [{ mimeType: metadata.mimetype, name: typeof metadata.name === "string" ? metadata.name : "voice.m4a",
      durationMs: typeof metadata.duration === "number" ? metadata.duration : undefined }];
  });
  if ((typeof text !== "string" || text.length === 0) && voice.length === 0) return undefined;

  const displayName = typeof member.displayName === "string"
    ? member.displayName
    : typeof member.name === "string"
      ? member.name
      : undefined;
  const memberId = typeof member.id === "string"
    ? member.id
    : typeof member.memberId === "string"
      ? member.memberId
      : undefined;

  return {
    seq,
    timestamp: typeof item.timestamp === "number" ? item.timestamp : undefined,
    member: memberId ? { id: memberId, displayName } : undefined,
    author: displayName,
    text: typeof text === "string" ? text : "",
    ...(voice.length ? { voice } : {}),
  };
}

export function summarizeKeetChatMessages(value: unknown): KeetLiveChatMessage[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((item) => {
    const message = summarizeKeetChatMessage(item);
    return message ? [message] : [];
  });
}
