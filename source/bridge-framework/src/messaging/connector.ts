import type { EventEmitter } from "node:events";

/** Framework-owned data, independent of any application's wire protocol. */
export interface BridgeMessage {
  seq: number;
  text: string;
  timestamp?: number | undefined;
  member?: { id: string; displayName?: string | undefined } | undefined;
  author?: string | undefined;
  voice?: { mimeType: string; name: string; durationMs?: number | undefined }[] | undefined;
  media?: { path: string; mimeType: string }[] | undefined;
}

export interface BridgeRoom {
  roomId: string;
  title?: string | undefined;
}

export interface SendResult {
  ok: boolean;
  messageId?: string | undefined;
  duplicateSuppressed?: boolean | undefined;
}

/** data events contain normalized batches; close/error terminate a subscription. */
export interface MessageSubscription extends EventEmitter {
  destroy(): void;
}

export interface MessageConnector {
  room(roomId: string): Promise<BridgeRoom>;
  history(roomId: string, options: { limit?: number }): Promise<BridgeMessage[]>;
  send(roomId: string, text: string): Promise<SendResult>;
  subscribe(roomId: string): MessageSubscription;
  /** Optional handoff to a native agent service owned by the connector. */
  forward?(roomId: string, message: BridgeMessage, receivedWhenOffline: boolean): Promise<void>;
}

export function newestSeq(messages: BridgeMessage[]): number {
  return messages.reduce((max, message) => Math.max(max, message.seq), -1);
}
