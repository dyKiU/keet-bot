import { summarizeKeetChatMessage, summarizeKeetChatMessages } from "./keet-messages.js";
import { withTimeout } from "keet-bridge/runtime/timeout";
import type { TinyRpcStream418 } from "./keet418-rpc.js";

export interface CurrentKeetSemanticSmokeApi {
  core: {
    getVersion(): Promise<unknown>;
    createRoom(request: Record<string, unknown>): Promise<unknown>;
    getRoomInfo(roomId: string): Promise<unknown>;
    subscribeChatMessages(roomId: string): TinyRpcStream418;
    addChatMessage(roomId: string, text: string, options: Record<string, unknown>): Promise<unknown>;
    getChatMessages(roomId: string): Promise<unknown>;
  };
}

export interface CurrentKeetSemanticSmokeOptions {
  api: CurrentKeetSemanticSmokeApi;
  title?: string | undefined;
  messageText?: string | undefined;
  timeoutMs?: number | undefined;
}

export interface CurrentKeetSemanticSmokeStep {
  name: "getVersion" | "createRoom" | "getRoomInfo" | "subscribeChatMessages" | "addChatMessage" | "getChatMessages";
  ok: true;
  detail?: Record<string, unknown> | undefined;
}

export interface CurrentKeetSemanticSmokeReport {
  ok: true;
  version: string;
  versionRaw: unknown;
  abiCeiling: number;
  roomId: string;
  title: string;
  messageText: string;
  steps: CurrentKeetSemanticSmokeStep[];
}

export async function runCurrentKeetSemanticSmoke(
  options: CurrentKeetSemanticSmokeOptions,
): Promise<CurrentKeetSemanticSmokeReport> {
  const timeoutMs = options.timeoutMs ?? 30_000;
  const title = options.title ?? `keet-bridge-current-smoke-${Date.now()}`;
  const messageText = options.messageText ?? `semantic smoke ${Date.now()}`;
  const steps: CurrentKeetSemanticSmokeStep[] = [];
  let stream: TinyRpcStream418 | undefined;

  try {
    const { version, versionRaw, abiCeiling } = await step("getVersion", steps, async () => {
      const value = await withTimeout(options.api.core.getVersion(), timeoutMs, "core.getVersion");
      return readSaneVersion(value);
    });

    const roomId = await step("createRoom", steps, async () => {
      const value = await withTimeout(
        options.api.core.createRoom(createCurrentKeetRoomRequest({ title, roomType: "0" })),
        timeoutMs,
        "core.createRoom",
      );
      const id = readRoomId(value);
      if (!id) throw new Error("core.createRoom returned no room id");
      return id;
    });

    await step("getRoomInfo", steps, async () => {
      const value = await withTimeout(options.api.core.getRoomInfo(roomId), timeoutMs, "core.getRoomInfo");
      const observedTitle = readRoomTitle(value);
      if (observedTitle !== title) {
        throw new Error(`expected room title ${JSON.stringify(title)}, got ${JSON.stringify(observedTitle)}`);
      }
    });

    stream = options.api.core.subscribeChatMessages(roomId) as TinyRpcStream418;
    steps.push({ name: "subscribeChatMessages", ok: true });
    const subscriptionMessage = assertSubscriptionMessage(stream, messageText, timeoutMs);

    await step("addChatMessage", steps, async () => {
      await withTimeout(
        options.api.core.addChatMessage(roomId, messageText, {}),
        timeoutMs,
        "core.addChatMessage",
      );
    });

    await step("getChatMessages", steps, async () => {
      const value = await withTimeout(options.api.core.getChatMessages(roomId), timeoutMs, "core.getChatMessages");
      const found = summarizeKeetChatMessages(value).some((message) => message.text === messageText);
      if (!found) throw new Error(`expected chat history to include ${JSON.stringify(messageText)}`);
    });

    await subscriptionMessage;

    return { ok: true, version, versionRaw, abiCeiling, roomId, title, messageText, steps };
  } catch (err) {
    throw err instanceof CurrentKeetSemanticSmokeError
      ? err
      : new CurrentKeetSemanticSmokeError("unknown", err);
  } finally {
    stream?.destroy?.();
  }
}

export class CurrentKeetSemanticSmokeError extends Error {
  constructor(readonly step: string, readonly cause: unknown) {
    super(`current-Keet semantic smoke failed at ${step}: ${errorMessage(cause)}`);
  }
}

async function step<T>(
  name: CurrentKeetSemanticSmokeStep["name"],
  steps: CurrentKeetSemanticSmokeStep[],
  fn: () => Promise<T>,
): Promise<T> {
  try {
    const result = await fn();
    steps.push({ name, ok: true });
    return result;
  } catch (err) {
    throw new CurrentKeetSemanticSmokeError(name, err);
  }
}

async function assertSubscriptionMessage(
  stream: TinyRpcStream418,
  messageText: string,
  timeoutMs: number,
): Promise<void> {
  try {
    await waitForSubscriptionText(stream, messageText, timeoutMs);
  } catch (err) {
    throw new CurrentKeetSemanticSmokeError("subscribeChatMessages", err);
  }
}

function waitForSubscriptionText(
  stream: TinyRpcStream418,
  messageText: string,
  timeoutMs: number,
): Promise<void> {
  return new Promise((resolve, reject) => {
    let lastText: string | undefined;
    const timer = setTimeout(() => {
      cleanup();
      reject(new Error(`expected subscription text ${JSON.stringify(messageText)}, got ${JSON.stringify(lastText)}`));
    }, timeoutMs);

    const cleanup = () => {
      clearTimeout(timer);
      stream.off("data", onData);
      stream.off("error", onError);
    };
    const onError = (error: unknown) => {
      cleanup();
      reject(error);
    };
    const onData = (value: unknown) => {
      for (const message of subscriptionMessages(value)) {
        lastText = message.text;
        if (message.text === messageText) {
          cleanup();
          resolve();
          return;
        }
      }
    };

    stream.on("data", onData);
    stream.on("error", onError);
  });
}

function subscriptionMessages(value: unknown): Array<{ text: string }> {
  if (Array.isArray(value)) return summarizeKeetChatMessages(value).map(({ text }) => ({ text }));
  const message = summarizeKeetChatMessage(value);
  return message ? [{ text: message.text }] : [];
}

function createCurrentKeetRoomRequest(options: { title: string; roomType: string }): Record<string, unknown> {
  return {
    config: {
      title: options.title,
      description: options.title,
      roomType: options.roomType,
    },
  };
}

function readSaneVersion(value: unknown): { version: string; versionRaw: unknown; abiCeiling: number } {
  if (value && typeof value === "object") {
    const item = value as Record<string, unknown>;
    const version = readKeetCoreVersion(item);
    if (version !== undefined) {
      const abiCeiling = readAbiCeiling(item);
      if (abiCeiling !== undefined) return { version, versionRaw: value, abiCeiling };
      throw new Error(`expected getVersion ABI ceiling, got ${JSON.stringify(value)}`);
    }
  }
  throw new Error(`expected a non-empty version, got ${JSON.stringify(value)}`);
}

function readKeetCoreVersion(item: Record<string, unknown>): string | undefined {
  if (typeof item.version === "string" && item.version.trim().length > 0) return item.version;
  const modules = item.modules;
  if (!modules || typeof modules !== "object" || Array.isArray(modules)) return undefined;
  const keetCore = (modules as Record<string, unknown>)["keet-core"];
  return typeof keetCore === "string" && keetCore.trim().length > 0 ? keetCore : undefined;
}

function readAbiCeiling(item: Record<string, unknown>): number | undefined {
  for (const candidate of [item.abiCeiling, item.abi]) {
    const value = extractAbiCeiling(candidate);
    if (value !== undefined) return value;
  }
  return undefined;
}

function extractAbiCeiling(value: unknown): number | undefined {
  if (Number.isInteger(value) && Number(value) > 0) return Number(value);
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const item = value as Record<string, unknown>;
  for (const key of ["production", "max", "abiCeiling", "version"]) {
    const nested = item[key];
    if (Number.isInteger(nested) && Number(nested) > 0) return Number(nested);
  }
  return undefined;
}

function readRoomTitle(value: unknown): string | undefined {
  if (!value || typeof value !== "object") return undefined;
  const item = value as Record<string, unknown>;
  for (const key of ["title", "name"]) {
    if (typeof item[key] === "string") return item[key];
  }
  for (const key of ["config", "room", "info", "result"]) {
    const nested = readRoomTitle(item[key]);
    if (nested) return nested;
  }
  return undefined;
}

function errorMessage(value: unknown): string {
  return value instanceof Error ? value.message : String(value);
}

function readRoomId(value: unknown): string | undefined {
  if (typeof value === "string" && value.length > 0) return value;
  if (!value || typeof value !== "object") return undefined;
  const item = value as Record<string, unknown>;
  for (const key of ["roomId", "id", "key"]) {
    const id = item[key];
    if (typeof id === "string" && id.length > 0) return id;
  }
  for (const key of ["room", "info", "result"]) {
    const found = readRoomId(item[key]);
    if (found) return found;
  }
  return undefined;
}
