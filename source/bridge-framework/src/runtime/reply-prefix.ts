export const DEFAULT_ASSISTANT_PREFIX = "[bridge]";
export const ASSISTANT_PREFIX = DEFAULT_ASSISTANT_PREFIX;

const LEGACY_ASSISTANT_PREFIXES = ["[qvac]"];

export function normalizeReplyPrefix(replyPrefix: string): string {
  return replyPrefix.replace(/[\r\n]/g, " ").trim() || DEFAULT_ASSISTANT_PREFIX;
}

export function assistantPrefixes(replyPrefix: string): string[] {
  return [...new Set([normalizeReplyPrefix(replyPrefix), DEFAULT_ASSISTANT_PREFIX, ...LEGACY_ASSISTANT_PREFIXES])];
}

/** Ensure externally supplied outbound text is recognizable as bridge output. */
export function ensureAssistantPrefix(text: string, replyPrefix = DEFAULT_ASSISTANT_PREFIX): string | undefined {
  const trimmed = text.trim();
  if (!trimmed) return undefined;
  return assistantPrefixes(replyPrefix).some((prefix) => trimmed.startsWith(prefix))
    ? trimmed
    : `${normalizeReplyPrefix(replyPrefix)} ${trimmed}`;
}
