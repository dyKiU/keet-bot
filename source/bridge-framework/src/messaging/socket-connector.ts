import { EventEmitter } from "node:events";
import { chmod, lstat, realpath, unlink } from "node:fs/promises";
import http from "node:http";
import path from "node:path";
import type { BridgeMessage, BridgeRoom, MessageConnector, MessageSubscription, SendResult } from "./connector.js";

const MAX_BYTES = 1024 * 1024;
const MAX_TEXT = 32 * 1024;

async function checkDirectory(socketPath: string): Promise<void> {
  if (!path.isAbsolute(socketPath)) throw new Error("connector socket path must be absolute");
  const dir = path.dirname(socketPath);
  if (await realpath(dir) !== dir) throw new Error("connector directory must use its real path");
  const stat = await lstat(dir);
  if (!stat.isDirectory() || stat.uid !== process.getuid?.() || (stat.mode & 0o077) !== 0) {
    throw new Error("connector socket requires an owner-only directory");
  }
}

async function checkSocket(socketPath: string): Promise<void> {
  await checkDirectory(socketPath);
  const stat = await lstat(socketPath);
  if (!stat.isSocket() || stat.uid !== process.getuid?.() || (stat.mode & 0o077) !== 0) {
    throw new Error("connector socket must be owner-only and not a symlink");
  }
}

function string(value: unknown, max = MAX_TEXT): string {
  if (typeof value !== "string" || !value.trim() || Buffer.byteLength(value) > max) throw new Error("invalid connector string");
  return value;
}

function record(value: unknown, allowed: string[]): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("invalid connector object");
  const obj = value as Record<string, unknown>;
  if (Object.keys(obj).some(key => !allowed.includes(key))) throw new Error("unknown connector field");
  return obj;
}

export function validateMessages(value: unknown): BridgeMessage[] {
  if (!Array.isArray(value) || value.length > 1000) throw new Error("invalid message batch");
  return value.map(value => {
    const m = record(value, ["seq", "text", "timestamp", "member", "author", "voice", "media"]);
    if (!Number.isSafeInteger(m.seq) || (m.seq as number) < 0 || typeof m.text !== "string" || Buffer.byteLength(m.text) > MAX_TEXT) throw new Error("invalid message");
    const out: BridgeMessage = { seq: m.seq as number, text: m.text };
    if (m.timestamp !== undefined) {
      if (typeof m.timestamp !== "number" || !Number.isFinite(m.timestamp)) throw new Error("invalid timestamp");
      out.timestamp = m.timestamp;
    }
    if (m.author !== undefined) out.author = string(m.author, 512);
    if (m.member !== undefined) {
      const member = record(m.member, ["id", "displayName"]);
      out.member = { id: string(member.id, 512), ...(member.displayName !== undefined ? { displayName: string(member.displayName, 512) } : {}) };
    }
    if (m.voice !== undefined) {
      if (!Array.isArray(m.voice) || m.voice.length > 16) throw new Error("invalid attachments");
      out.voice = m.voice.map(value => {
        const a = record(value, ["mimeType", "name", "durationMs"]);
        if (a.durationMs !== undefined && (typeof a.durationMs !== "number" || !Number.isFinite(a.durationMs) || a.durationMs < 0)) throw new Error("invalid duration");
        return { mimeType: string(a.mimeType, 128), name: string(a.name, 512), ...(a.durationMs !== undefined ? { durationMs: a.durationMs as number } : {}) };
      });
    }
    if (m.media !== undefined) {
      if (!Array.isArray(m.media) || m.media.length > 16) throw new Error("invalid media");
      out.media = m.media.map(value => {
        const a = record(value, ["path", "mimeType"]);
        const file = string(a.path, 4096);
        if (!path.isAbsolute(file)) throw new Error("media path must be absolute");
        return { path: file, mimeType: string(a.mimeType, 128) };
      });
    }
    return out;
  });
}

function room(value: unknown): BridgeRoom {
  const r = record(value, ["roomId", "title"]);
  return { roomId: string(r.roomId, 512), ...(r.title !== undefined ? { title: string(r.title, 512) } : {}) };
}

function sendResult(value: unknown): SendResult {
  const r = record(value, ["ok", "messageId", "duplicateSuppressed"]);
  if (typeof r.ok !== "boolean" || (r.duplicateSuppressed !== undefined && typeof r.duplicateSuppressed !== "boolean")) throw new Error("invalid send result");
  return { ok: r.ok, ...(r.messageId !== undefined ? { messageId: string(r.messageId, 512) } : {}), ...(r.duplicateSuppressed !== undefined ? { duplicateSuppressed: r.duplicateSuppressed as boolean } : {}) };
}

async function readJson(req: http.IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > MAX_BYTES) throw new Error("connector envelope too large");
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks).toString("utf8"));
}

/** Framework-owned transport. Engine implementations supply only this interface. */
export async function serveMessageConnector(socketPath: string, connector: MessageConnector, allowedRooms: Iterable<string>): Promise<{ close(): Promise<void> }> {
  await checkDirectory(socketPath);
  const allowed = new Set(allowedRooms);
  if (!allowed.size) throw new Error("connector requires at least one allowed room");
  const requests = new Set<Promise<void>>();
  const subscriptions = new Set<http.ServerResponse>();
  let closing = false;
  const server = http.createServer((req, res) => {
    const operation = handle(req, res);
    requests.add(operation);
    void operation.finally(() => requests.delete(operation));
  });
  server.maxConnections = 32;
  server.requestTimeout = 30000;
  server.headersTimeout = 10000;
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(socketPath, () => { server.removeListener("error", reject); resolve(); });
  });
  const ownedSocket = await lstat(socketPath);
  try { await chmod(socketPath, 0o600); } catch (error) {
    await new Promise<void>(resolve => server.close(() => resolve()));
    await unlink(socketPath); throw error;
  }

  async function handle(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    try {
      if (closing || req.method !== "POST" || !["/v1/room", "/v1/history", "/v1/send", "/v1/subscribe", "/v1/forward"].includes(req.url ?? "")) throw new Error("unsupported operation");
      const payload = record(await readJson(req), ["roomId", ...(req.url === "/v1/history" ? ["limit"] : req.url === "/v1/send" ? ["text"] : req.url === "/v1/forward" ? ["message", "receivedWhenOffline"] : [])]);
      const id = string(payload.roomId, 512);
      if (!allowed.has(id)) throw new Error("room is not allowed");
      if (req.url === "/v1/subscribe") {
        const stream = connector.subscribe(id);
        subscriptions.add(res);
        res.writeHead(200, { "content-type": "application/x-ndjson" }); res.flushHeaders();
        const cleanup = () => { subscriptions.delete(res); stream.removeAllListeners(); stream.destroy(); };
        res.once("close", cleanup);
        stream.on("data", (batch: unknown) => {
          try {
            const line = `${JSON.stringify(validateMessages(batch))}\n`;
            if (Buffer.byteLength(line) > MAX_BYTES || res.writableLength > MAX_BYTES) throw new Error("subscription backlog too large");
            res.write(line);
          } catch { res.destroy(); }
        });
        stream.once("error", () => res.destroy());
        stream.once("close", () => res.end());
        return;
      }
      let value: unknown;
      if (req.url === "/v1/room") value = room(await connector.room(id));
      else if (req.url === "/v1/send") value = sendResult(await connector.send(id, string(payload.text)));
      else if (req.url === "/v1/forward") {
        if (!connector.forward || typeof payload.receivedWhenOffline !== "boolean") throw new Error("native forwarding unavailable");
        await connector.forward(id, validateMessages([payload.message])[0]!, payload.receivedWhenOffline);
        value = { ok: true };
      } else {
        const limit = payload.limit;
        if (limit !== undefined && (!Number.isSafeInteger(limit) || (limit as number) < 1 || (limit as number) > 1000)) throw new Error("invalid history limit");
        value = validateMessages(await connector.history(id, limit === undefined ? {} : { limit: limit as number }));
      }
      const body = JSON.stringify(value);
      if (Buffer.byteLength(body) > MAX_BYTES) throw new Error("connector envelope too large");
      res.writeHead(200, { "content-type": "application/json" }); res.end(body);
    } catch {
      if (!res.headersSent) res.writeHead(400, { "content-type": "application/json" });
      res.end('{"error":"connector request failed"}');
    }
  }

  return {
    async close() {
      closing = true;
      for (const res of subscriptions) res.destroy();
      const closed = new Promise<void>(resolve => server.close(() => resolve()));
      await Promise.allSettled([...requests]);
      server.closeIdleConnections();
      await closed;
      const current = await lstat(socketPath).catch(() => undefined);
      if (current?.ino === ownedSocket.ino && current?.dev === ownedSocket.dev) await unlink(socketPath);
    },
  };
}

export function socketMessageConnector(socketPath: string, timeoutMs = 30000): MessageConnector {
  async function request(operation: string, payload: unknown): Promise<unknown> {
    await checkSocket(socketPath);
    return await new Promise((resolve, reject) => {
      const req = http.request({ socketPath, path: `/v1/${operation}`, method: "POST", headers: { "content-type": "application/json" } }, res => {
        const chunks: Buffer[] = []; let size = 0;
        res.on("data", chunk => {
          size += chunk.length;
          if (size > MAX_BYTES) req.destroy(new Error("connector envelope too large"));
          else chunks.push(chunk);
        });
        res.once("error", reject);
        res.once("end", () => {
          try { if (res.statusCode !== 200) throw new Error("connector request failed"); resolve(JSON.parse(Buffer.concat(chunks).toString("utf8"))); }
          catch (error) { reject(error); }
        });
      });
      const timer = setTimeout(() => req.destroy(new Error("connector request timed out")), timeoutMs);
      req.once("close", () => clearTimeout(timer)); req.once("error", reject);
      req.end(JSON.stringify(payload));
    });
  }
  return {
    room: async roomId => room(await request("room", { roomId })),
    history: async (roomId, options) => validateMessages(await request("history", { roomId, ...options })),
    send: async (roomId, text) => sendResult(await request("send", { roomId, text })),
    forward: async (roomId, message, receivedWhenOffline) => {
      const result = sendResult(await request("forward", { roomId, message: validateMessages([message])[0], receivedWhenOffline }));
      if (!result.ok) throw new Error("native forwarding failed");
    },
    subscribe(roomId) {
      const stream = new EventEmitter() as MessageSubscription;
      let req: http.ClientRequest | undefined;
      let destroyed = false;
      stream.destroy = () => { destroyed = true; req?.destroy(); };
      void checkSocket(socketPath).then(() => {
        if (destroyed) return;
        req = http.request({ socketPath, path: "/v1/subscribe", method: "POST" }, res => {
          clearTimeout(timer);
          if (res.statusCode !== 200) { res.resume(); req!.destroy(new Error("connector subscription failed")); return; }
          let buffer = ""; res.setEncoding("utf8");
          res.on("data", chunk => {
            if (destroyed) return;
            buffer += chunk;
            if (Buffer.byteLength(buffer) > MAX_BYTES) { req!.destroy(new Error("connector envelope too large")); return; }
            let newline: number;
            while ((newline = buffer.indexOf("\n")) >= 0) {
              const line = buffer.slice(0, newline); buffer = buffer.slice(newline + 1);
              try { stream.emit("data", validateMessages(JSON.parse(line))); }
              catch { req!.destroy(new Error("invalid connector subscription")); return; }
            }
          });
          res.once("error", error => { if (!destroyed) stream.emit("error", error); });
        });
        const timer = setTimeout(() => req!.destroy(new Error("connector subscription timed out")), timeoutMs);
        req.once("close", () => { clearTimeout(timer); if (!destroyed) stream.emit("close"); });
        req.once("error", error => { if (!destroyed) stream.emit("error", error); });
        req.end(JSON.stringify({ roomId }));
      }).catch(error => { if (!destroyed) stream.emit("error", error); });
      return stream;
    },
  };
}
