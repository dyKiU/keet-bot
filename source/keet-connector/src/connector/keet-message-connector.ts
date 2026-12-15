import { EventEmitter } from "node:events";
import type { BridgeMessage, MessageConnector, SendResult } from "keet-bridge/messaging/connector";
import { summarizeKeetChatMessages } from "../keet/keet-messages.js";

export function createKeetMessageConnector(api: any): MessageConnector {
  const normalize = (raw: unknown): BridgeMessage[] => summarizeKeetChatMessages(raw).map(message => {
    const normalized: BridgeMessage = {
      seq: message.seq, text: message.text, timestamp: message.timestamp,
      member: message.member, author: message.author,
      ...(message.voice ? { voice: message.voice.map(({ mimeType, name, durationMs }) => ({ mimeType, name, durationMs })) } : {}),
    };
    return normalized;
  });
  return {
    async room(roomId) {
      const raw = await api.core.getRoomInfo(roomId);
      return { roomId, title: typeof raw?.config?.title === "string" ? raw.config.title : undefined };
    },
    async history(roomId, { limit }) {
      return normalize(await api.core.getChatMessages(roomId, limit === undefined ? { reverse: true } : { reverse: true, limit }));
    },
    async send(roomId, text): Promise<SendResult> {
      const result = await api.core.addChatMessage(roomId, text, {});
      return {
        ok: result?.ok !== false && result?.duplicateSuppressed !== true,
        ...(result?.duplicateSuppressed ? { duplicateSuppressed: true } : {}),
        ...(typeof result?.seq === "number" ? { messageId: String(result.seq) } : {}),
      };
    },
    subscribe(roomId) {
      const raw = api.core.subscribeChatMessages(roomId);
      const stream = new EventEmitter() as EventEmitter & { destroy(): void };
      const data = (value: unknown) => stream.emit("data", normalize(value));
      const error = (value: unknown) => stream.emit("error", value);
      const close = () => stream.emit("close");
      raw.on("data", data); raw.on("error", error); raw.on("close", close);
      stream.destroy = () => {
        raw.removeListener("data", data); raw.removeListener("error", error); raw.removeListener("close", close);
        raw.destroy();
      };
      return stream;
    },
  };
}
