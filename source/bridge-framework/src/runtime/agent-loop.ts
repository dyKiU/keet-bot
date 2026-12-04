import { newestSeq, type BridgeMessage, type MessageConnector } from "../messaging/connector.js";
import { withTimeout } from "./timeout.js";
import type { CommandRouter } from "../commands/router.js";
import type { AgentProvider, AgentReplyContext } from "../providers/provider.js";
import { OpenAiHttpError } from "../providers/openai.js";
import { roomSession, type SessionKeyFn } from "../sessions/session-key.js";
import { isDuplicateSuppressedResult } from "./outbound-message-guard.js";
import type { MessageCursorStore } from "../sessions/message-cursor-store.js";
import type { SessionStore } from "../sessions/session-store.js";
import {
  assistantPrefixes,
  DEFAULT_ASSISTANT_PREFIX,
  ensureAssistantPrefix,
  normalizeReplyPrefix,
} from "./reply-prefix.js";

export { ASSISTANT_PREFIX, DEFAULT_ASSISTANT_PREFIX, ensureAssistantPrefix } from "./reply-prefix.js";

export interface AgentLoopOptions {
  roomId: string;
  provider: AgentProvider;
  sessionKey?: SessionKeyFn | undefined;
  timeoutMs?: number | undefined;
  pollMs?: number | undefined;
  historyLimit?: number | undefined;
  subscribe?: boolean | undefined;
  thinkingModel?: string | undefined;
  replyPrefix?: string | undefined;
  sessions?: SessionStore | undefined;
  messageCursor?: MessageCursorStore | undefined;
  commands?: CommandRouter | undefined;
  forwardMessage?: ((message: BridgeMessage, receivedWhenOffline: boolean) => Promise<void>) | undefined;
  signal?: AbortSignal | undefined;
}

export const DEFAULT_AGENT_TIMEOUT_MS = 180000;
const THINKING_SUFFIX = "is thinking...";
const BUSY_REPLY = "The agent backend is busy or temporarily unavailable. Please try again shortly.";
const BACKEND_AUTH_ERROR_REPLY = "Agent backend configuration error: backend rejected the configured API key. Check bridge credentials and restart the daemon.";
const BACKEND_ERROR_REPLY = "Agent backend error: the backend rejected the request before a reply could be generated. Check bridge logs for details.";

export async function runAgentLoop(api: MessageConnector, options: AgentLoopOptions): Promise<void> {
  const timeoutMs = options.timeoutMs ?? DEFAULT_AGENT_TIMEOUT_MS;
  const pollMs = options.pollMs ?? 2000;
  const signal = options.signal ?? neverAbortSignal();
  const startedAt = Date.now();
  const inFlight = new Set<number>();

  const info = await withTimeout(api.room(options.roomId), timeoutMs, "connector.room");
  const initial = (await withTimeout(
    api.history(options.roomId, chatReadOptions(options.historyLimit)),
    timeoutMs,
    "connector.history(initial)",
  ));
  const existingCursor = options.messageCursor ? await options.messageCursor.get(options.roomId) : undefined;
  let highSeq = existingCursor ?? newestSeq(initial);
  if (options.messageCursor && existingCursor === undefined && highSeq >= 0) {
    await options.messageCursor.set(options.roomId, highSeq);
  }

  console.log(JSON.stringify({
    status: "green",
    mode: "agent",
    room: info,
    highSeq,
    transport: options.subscribe ? "subscribe" : "poll",
    pollMs: options.subscribe ? undefined : pollMs,
    historyLimit: options.historyLimit,
    provider: options.provider.id,
    thinkingModel: options.thinkingModel,
  }, null, 2));

  if (existingCursor !== undefined) {
    const catchUp = initial.filter((message) => message.seq > existingCursor).sort((a, b) => a.seq - b.seq);
    for (const message of catchUp) {
      if (signal.aborted) break;
      if (!reserveMessage(message, highSeq, inFlight)) continue;
      highSeq = await processReservedMessage(api, options, message, highSeq, timeoutMs, startedAt, true, inFlight);
    }
  }

  if (options.subscribe) {
    await agentSubscription(api, options, () => highSeq, (next) => { highSeq = next; }, signal, timeoutMs, startedAt, inFlight);
    return;
  }

  while (!signal.aborted) {
    await sleep(pollMs, signal);
    if (signal.aborted) break;
    const recent = (await withTimeout(
      api.history(options.roomId, chatReadOptions(options.historyLimit)),
      timeoutMs,
      "connector.history(poll)",
    ));
    const fresh = recent.filter((message) => message.seq > highSeq).sort((a, b) => a.seq - b.seq);
    for (const message of fresh) {
      if (signal.aborted) break;
      if (!reserveMessage(message, highSeq, inFlight)) continue;
      highSeq = await processReservedMessage(api, options, message, highSeq, timeoutMs, startedAt, false, inFlight);
    }
  }
}

async function agentSubscription(
  api: MessageConnector,
  options: AgentLoopOptions,
  getHighSeq: () => number,
  setHighSeq: (seq: number) => void,
  signal: AbortSignal,
  timeoutMs: number,
  startedAt: number,
  inFlight: Set<number>,
): Promise<void> {
  const stream = api.subscribe(options.roomId);
  await new Promise<void>((resolve, reject) => {
    let settled = false;
    let pending: BridgeMessage[] = [];
    let draining = false;
    let drainPromise = Promise.resolve();
    const finish = () => {
      if (settled) return;
      settled = true;
      try { stream.destroy(); } catch {}
      drainPromise.then(resolve, reject);
    };
    const fail = (error: unknown) => {
      if (settled) return;
      settled = true;
      try { stream.destroy(); } catch {}
      reject(error);
    };
    const startDrain = () => {
      if (draining) return;
      draining = true;
      drainPromise = (async () => {
        try {
          while (!signal.aborted && pending.length > 0) {
            const batch = pending;
            pending = [];
            const fresh = batch
              .filter((message) => message.seq > getHighSeq())
              .sort((a, b) => a.seq - b.seq);
            setHighSeq(await processMessageBatch(api, options, fresh, getHighSeq(), timeoutMs, startedAt, false, inFlight));
          }
        } finally {
          draining = false;
          if (!settled && !signal.aborted && pending.length > 0) startDrain();
        }
      })().catch(fail);
    };

    signal.addEventListener("abort", finish, { once: true });
    stream.on("data", (value: BridgeMessage[]) => {
      pending.push(...value);
      startDrain();
    });
    stream.once("error", fail);
    stream.once("close", finish);
  });
}

async function processMessageBatch(
  api: MessageConnector,
  options: AgentLoopOptions,
  messages: BridgeMessage[],
  highSeq: number,
  timeoutMs: number,
  startedAt: number,
  receivedWhenOffline: boolean,
  inFlight: Set<number>,
): Promise<number> {
  let nextHighSeq = highSeq;
  const reserved: BridgeMessage[] = [];
  const normalMessages: BridgeMessage[] = [];

  try {
    for (const message of messages) {
      if (!reserveMessage(message, nextHighSeq, inFlight)) continue;
      reserved.push(message);
      nextHighSeq = Math.max(nextHighSeq, message.seq);
      console.log(JSON.stringify({ event: "message", receivedWhenOffline: receivedWhenOffline || undefined, ...messageForLog(message) }));

      if (!shouldReply(message, options.replyPrefix)) {
        if (normalMessages.length === 0) await markMessageProcessed(options, nextHighSeq);
        continue;
      }

      if (options.forwardMessage) {
        if (!await forwardOrWarn(api, options, message, receivedWhenOffline, timeoutMs)) return highSeq;
        await markMessageProcessed(options, nextHighSeq);
        continue;
      }

      if (await dispatchCommand(api, options, message, timeoutMs, startedAt)) {
        if (normalMessages.length === 0) await markMessageProcessed(options, nextHighSeq);
        continue;
      }

      normalMessages.push(message);
    }

    if (normalMessages.length === 0) return nextHighSeq;

    const replyMessage = coalesceMessagesForReply(normalMessages);
    if (await replyToMessage(api, options, replyMessage, timeoutMs, receivedWhenOffline)) {
      await markMessageProcessed(options, nextHighSeq);
      return nextHighSeq;
    }
    return highSeq;
  } finally {
    for (const message of reserved) {
      inFlight.delete(message.seq);
    }
  }
}

function reserveMessage(message: BridgeMessage, highSeq: number, inFlight: Set<number>): boolean {
  if (message.seq <= highSeq) return false;
  if (inFlight.has(message.seq)) return false;
  inFlight.add(message.seq);
  return true;
}

async function processReservedMessage(
  api: MessageConnector,
  options: AgentLoopOptions,
  message: BridgeMessage,
  highSeq: number,
  timeoutMs: number,
  startedAt: number,
  receivedWhenOffline: boolean,
  inFlight: Set<number>,
): Promise<number> {
  try {
    return await processMessage(api, options, message, highSeq, timeoutMs, startedAt, receivedWhenOffline);
  } finally {
    inFlight.delete(message.seq);
  }
}

async function processMessage(
  api: MessageConnector,
  options: AgentLoopOptions,
  message: BridgeMessage,
  highSeq: number,
  timeoutMs: number,
  startedAt: number,
  receivedWhenOffline: boolean,
): Promise<number> {
  const nextHighSeq = Math.max(highSeq, message.seq);
  console.log(JSON.stringify({ event: "message", receivedWhenOffline: receivedWhenOffline || undefined, ...messageForLog(message) }));
  if (!shouldReply(message, options.replyPrefix)) {
    await markMessageProcessed(options, nextHighSeq);
    return nextHighSeq;
  }

  if (options.forwardMessage) {
    if (!await forwardOrWarn(api, options, message, receivedWhenOffline, timeoutMs)) return highSeq;
    await markMessageProcessed(options, nextHighSeq);
    return nextHighSeq;
  }

  if (await dispatchCommand(api, options, message, timeoutMs, startedAt)) {
    await markMessageProcessed(options, nextHighSeq);
    return nextHighSeq;
  }

  if (await replyToMessage(api, options, message, timeoutMs, receivedWhenOffline)) {
    await markMessageProcessed(options, nextHighSeq);
    return nextHighSeq;
  }
  return highSeq;
}

async function forwardOrWarn(api: MessageConnector, options: AgentLoopOptions, message: BridgeMessage, offline: boolean, timeoutMs: number): Promise<boolean> {
  try {
    await options.forwardMessage!(message, offline);
    console.log(JSON.stringify({ event: "message-forwarded", roomId: options.roomId, messageId: String(message.seq) }));
    return true;
  } catch {
    return warnMessageFailure(api, options, message, timeoutMs, "forward");
  }
}

async function warnMessageFailure(api: MessageConnector, options: AgentLoopOptions, message: BridgeMessage, timeoutMs: number, stage: "forward" | "processing" | "empty" | "delivery" | "voice_disabled"): Promise<boolean> {
  if (options.signal?.aborted) return false;
  const sender = messageAuthorLabel(message).replace(/[\r\n\[\]]/g, " ").slice(0, 80);
  const detail = {
    forward: "couldn't confirm that Hermes accepted",
    processing: "couldn't process",
    empty: "received no answer for",
    delivery: "couldn't confirm delivery of the answer to",
    voice_disabled: "can't transcribe (native Hermes voice forwarding is disabled for)",
  }[stage];
  console.log(JSON.stringify({ event: "message_failed", roomId: options.roomId, inReplyToSeq: message.seq, stage }));
  await postReply(api, options, message.seq, `${sender}, I ${detail} your message #${message.seq}. Please try again.`, timeoutMs, "delivery_warning");
  return true;
}

async function markMessageProcessed(options: AgentLoopOptions, seq: number): Promise<void> {
  if (options.messageCursor) await options.messageCursor.set(options.roomId, seq);
}

function coalesceMessagesForReply(messages: BridgeMessage[]): BridgeMessage {
  if (messages.length === 1) return messages[0]!;
  const last = messages[messages.length - 1]!;
  return {
    ...last,
    seq: newestSeq(messages),
    text: [
      "Multiple messages arrived while the agent was busy.",
      "Respond once to the latest state represented by this batch:",
      "",
      ...messages.map((message, index) => `${index + 1}. ${messageAuthorLabel(message)}: ${message.text}`),
    ].join("\n"),
  };
}

function messageAuthorLabel(message: BridgeMessage): string {
  return message.member?.displayName ?? message.author ?? message.member?.id ?? "unknown";
}

export function shouldReply(message: BridgeMessage, replyPrefix = DEFAULT_ASSISTANT_PREFIX): boolean {
  const text = message.text.trim();
  return (text.length > 0 || Boolean(message.voice?.length)) && !assistantPrefixes(replyPrefix).some((prefix) => text.startsWith(prefix)) && !isThinkingMessage(text);
}

function messageForLog(message: BridgeMessage): Record<string, unknown> {
  return { ...message, ...(message.voice ? { voice: message.voice.map(({ mimeType, name, durationMs }) => ({ mimeType, name, durationMs })) } : {}) };
}

function isThinkingMessage(text: string): boolean {
  return /^\[[^\]]+\] is thinking\.\.\.$/.test(text);
}

function chatReadOptions(limit: number | undefined): { limit?: number } {
  return limit === undefined ? {} : { limit };
}

async function replyToMessage(
  api: MessageConnector,
  options: AgentLoopOptions,
  message: BridgeMessage,
  timeoutMs: number,
  receivedWhenOffline = false,
): Promise<boolean> {
  if (message.voice?.length) return warnMessageFailure(api, options, message, timeoutMs, "voice_disabled");
  const thinkingText = modelThinkingText(options.thinkingModel ?? options.provider.id);
  const providerAbort = providerAbortController(options.signal, timeoutMs);
  const answer = await collectAnswer(
    await agentReplyContext(options, message, receivedWhenOffline, providerAbort.signal),
    options.provider,
    async () => {
      const result = await withTimeout(
        api.send(options.roomId, thinkingText),
        timeoutMs,
        "connector.send(thinking)",
      );
      console.log(JSON.stringify({
        event: "thinking",
        inReplyToSeq: message.seq,
        text: thinkingText,
        result: summarizeResult(result),
      }));
    },
    providerAbort.signal,
  ).catch(async (error) => {
    if (options.signal?.aborted) return false;
    const classification = classifyProviderError(error);
    console.log(JSON.stringify({
      event: "reply_error",
      inReplyToSeq: message.seq,
      classification,
      error: error instanceof Error ? error.message : String(error),
    }));
    if (classification === "busy") {
      await postReply(api, options, message.seq, BUSY_REPLY, timeoutMs, "busy_reply");
      return true;
    }
    const errorReply = providerErrorReply(error);
    if (errorReply) {
      await postReply(api, options, message.seq, errorReply, timeoutMs, "error_reply");
      return true;
    }
    return warnMessageFailure(api, options, message, timeoutMs, "processing");
  }).finally(() => {
    providerAbort.cleanup();
  });
  if (typeof answer === "boolean") return answer;

  const text = formatAssistantReply(answer, options.replyPrefix);
  if (!text) {
    console.log(JSON.stringify({
      event: "empty_reply",
      inReplyToSeq: message.seq,
      provider: options.provider.id,
    }));
    return warnMessageFailure(api, options, message, timeoutMs, "empty");
  }

  try {
    await postReply(api, options, message.seq, answer, timeoutMs, "reply");
  } catch {
    return warnMessageFailure(api, options, message, timeoutMs, "delivery");
  }
  return true;
}

async function dispatchCommand(
  api: MessageConnector,
  options: AgentLoopOptions,
  message: BridgeMessage,
  timeoutMs: number,
  startedAt: number,
): Promise<boolean> {
  if (!options.commands || !options.sessions) return false;

  const member = messageMember(message);
  const session = await resolveSession(options, member.id);
  return options.commands.dispatch(message.text, {
    roomId: options.roomId,
    member,
    args: [],
    raw: message.text,
    provider: options.provider,
    sessions: options.sessions,
    sessionBaseKey: session.baseKey,
    sessionKey: session.effectiveKey,
    uptimeMs: () => Date.now() - startedAt,
    post: async (answer) => {
      const text = formatAssistantReply(answer, options.replyPrefix);
      if (!text) return;
      const result = await withTimeout(
        api.send(options.roomId, text),
        timeoutMs,
        "connector.send(command)",
      );
      console.log(JSON.stringify({
        event: "command_reply",
        inReplyToSeq: message.seq,
        text,
        result: summarizeResult(result),
      }));
    },
  });
}

export async function collectAnswer(
  ctx: AgentReplyContext,
  provider: AgentProvider,
  onThinking?: (() => Promise<void>) | undefined,
  signal?: AbortSignal | undefined,
): Promise<string> {
  const chunks: string[] = [];
  let thinkingPromise: Promise<void> | undefined;

  const scheduleThinking = () => {
    if (!onThinking || thinkingPromise) return;
    thinkingPromise = onThinking().catch((error) => {
      console.log(JSON.stringify({
        event: "thinking_error",
        error: error instanceof Error ? error.message : String(error),
      }));
    });
  };

  const collect = async () => {
    scheduleThinking();
    throwIfAborted(signal);
    for await (const chunk of provider.reply(ctx)) {
      throwIfAborted(signal);
      chunks.push(chunk);
    }
  };

  try {
    await raceAbort(collect(), signal);
  } finally {
    await thinkingPromise;
  }

  return chunks.join("").trim();
}

export function formatAssistantReply(answer: string, replyPrefix = DEFAULT_ASSISTANT_PREFIX): string | undefined {
  const trimmed = answer.trim();
  return trimmed ? `${normalizeReplyPrefix(replyPrefix)} ${trimmed}` : undefined;
}

export type ProviderErrorClassification = "busy" | "other";

export function classifyProviderError(error: unknown): ProviderErrorClassification {
  if (error instanceof OpenAiHttpError && [408, 409, 425, 429, 500, 502, 503, 504].includes(error.status)) {
    return "busy";
  }
  const message = error instanceof Error ? error.message : String(error);
  if (/\b(timeout|timed out|temporarily unavailable|rate limit|rate limited|econnreset|econnrefused|network)\b/i.test(message)) {
    return "busy";
  }
  return "other";
}

function providerErrorReply(error: unknown): string | undefined {
  if (error instanceof OpenAiHttpError && [401, 403].includes(error.status)) {
    return BACKEND_AUTH_ERROR_REPLY;
  }
  if (error instanceof OpenAiHttpError) return BACKEND_ERROR_REPLY;
  return undefined;
}

async function postReply(
  api: MessageConnector,
  options: AgentLoopOptions,
  inReplyToSeq: number,
  answer: string,
  timeoutMs: number,
  event: string,
): Promise<void> {
  const text = formatAssistantReply(answer, options.replyPrefix);
  if (!text) return;
  const result = await withTimeout(
    api.send(options.roomId, text),
    timeoutMs,
    `connector.send(${event})`,
  );
  if (isDuplicateSuppressedResult(result) || (result && typeof result === "object" && "ok" in result && result.ok === false)) {
    throw new Error("Connector reply was not accepted");
  }
  console.log(JSON.stringify({
    event,
    inReplyToSeq,
    text,
    result: summarizeResult(result),
  }));
}

export function thinkingText(): string {
  return modelThinkingText("bridge");
}

export function modelThinkingText(model: string): string {
  const label = model.replace(/[\r\n[\]]/g, " ").trim() || "model";
  return `[${label}] ${THINKING_SUFFIX}`;
}

function summarizeResult(value: unknown): unknown {
  if (Buffer.isBuffer(value)) return `<buffer:${value.length}>`;
  if (Array.isArray(value)) return value.map(summarizeResult);
  if (!value || typeof value !== "object") return value;
  const out: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(value)) {
    out[key] = summarizeResult(item);
  }
  return out;
}

async function agentReplyContext(
  options: AgentLoopOptions,
  message: BridgeMessage,
  receivedWhenOffline = false,
  signal: AbortSignal | undefined = options.signal,
): Promise<AgentReplyContext> {
  const member = messageMember(message);
  const session = await resolveSession(options, member.id);
  return {
    roomId: options.roomId,
    member,
    text: receivedWhenOffline ? `[received-when-offline] ${message.text}` : message.text,
    sessionKey: session.effectiveKey,
    signal,
  };
}

function messageMember(message: BridgeMessage): { id: string; displayName?: string } {
  return message.member ?? {
    id: message.author ?? "unknown",
    displayName: message.author,
  };
}

async function resolveSession(
  options: AgentLoopOptions,
  memberId: string,
): Promise<{ baseKey: string; effectiveKey: string }> {
  const baseKey = (options.sessionKey ?? roomSession)({ roomId: options.roomId, memberId });
  const effectiveKey = options.sessions ? await options.sessions.get(baseKey) ?? baseKey : baseKey;
  return { baseKey, effectiveKey };
}

function neverAbortSignal(): AbortSignal {
  return new AbortController().signal;
}

function providerAbortController(parent: AbortSignal | undefined, timeoutMs: number): { signal: AbortSignal; cleanup: () => void } {
  const controller = new AbortController();
  const timeout = setTimeout(() => {
    controller.abort(new Error(`provider timed out after ${timeoutMs}ms`));
  }, timeoutMs);
  const abortFromParent = () => controller.abort(parent?.reason ?? new Error("provider aborted"));
  parent?.addEventListener("abort", abortFromParent, { once: true });
  if (parent?.aborted) abortFromParent();

  return {
    signal: controller.signal,
    cleanup: () => {
      clearTimeout(timeout);
      parent?.removeEventListener("abort", abortFromParent);
    },
  };
}

async function raceAbort<T>(promise: Promise<T>, signal: AbortSignal | undefined): Promise<T> {
  if (!signal) return promise;
  // The operation may synchronously abort its signal before we attach the race.
  promise.catch(() => undefined);
  throwIfAborted(signal);
  let abort: (() => void) | undefined;
  const aborted = new Promise<never>((_, reject) => {
    abort = () => reject(abortError(signal));
    signal.addEventListener("abort", abort, { once: true });
  });
  try {
    return await Promise.race([promise, aborted]);
  } finally {
    if (abort) signal.removeEventListener("abort", abort);
  }
}

function throwIfAborted(signal: AbortSignal | undefined): void {
  if (signal?.aborted) throw abortError(signal);
}

function abortError(signal: AbortSignal): Error {
  return signal.reason instanceof Error ? signal.reason : new Error("provider aborted");
}

async function sleep(ms: number, signal: AbortSignal): Promise<void> {
  await new Promise<void>((resolve) => {
    if (signal.aborted) {
      resolve();
      return;
    }
    const timer = setTimeout(resolve, ms);
    signal.addEventListener("abort", () => {
      clearTimeout(timer);
      resolve();
    }, { once: true });
  });
}
