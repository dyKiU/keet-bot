import { EventEmitter } from "node:events";

export type Keet418Any =
  | null
  | undefined
  | boolean
  | string
  | number
  | Buffer
  | Uint8Array
  | Keet418Any[]
  | { [key: string]: Keet418Any };

export interface Keet418DecodeState {
  start: number;
  end: number;
  buffer: Buffer<ArrayBufferLike>;
}

export interface Keet418TinyMessage {
  method: number;
  id: number;
  bitfield: number;
  data?: Buffer | undefined;
}

export const TINY_RPC_MARKER_418 = 116;
export const STREAM_OPEN_418 = 1041;
export const STREAM_OPEN_ACK_418 = 17;
export const STREAM_RESUME_418 = 129;
export const STREAM_DATA_418 = 257;
export const STREAM_END_418 = 513;
export const STREAM_CLOSE_418 = 33;
export const STREAM_ERROR_CLOSE_418 = 2081;

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

export function encodeUInt418(n: number): Buffer {
  if (!Number.isSafeInteger(n) || n < 0) throw new Error("uint must be a safe positive integer");
  if (n <= 252) return Buffer.from([n]);
  if (n <= 0xffff) {
    const b = Buffer.allocUnsafe(3);
    b[0] = 253;
    b.writeUInt16LE(n, 1);
    return b;
  }
  if (n <= 0xffffffff) {
    const b = Buffer.allocUnsafe(5);
    b[0] = 254;
    b.writeUInt32LE(n, 1);
    return b;
  }
  const b = Buffer.allocUnsafe(9);
  b[0] = 255;
  b.writeUInt32LE(n >>> 0, 1);
  b.writeUInt32LE(Math.floor(n / 0x100000000), 5);
  return b;
}

export function decodeUInt418(state: Keet418DecodeState): number {
  const tag = readByte(state);
  if (tag <= 252) return tag;
  if (tag === 253) return readUInt16LE(state);
  if (tag === 254) return readUInt32LE(state);
  return readUInt32LE(state) + 0x100000000 * readUInt32LE(state);
}

export function encodeInt418(n: number): Buffer {
  if (!Number.isSafeInteger(n)) throw new Error("int must be a safe integer");
  return encodeUInt418(n < 0 ? 2 * -n - 1 : n === 0 ? 0 : 2 * n);
}

export function decodeInt418(state: Keet418DecodeState): number {
  const n = decodeUInt418(state);
  return n === 0 ? 0 : (n & 1) ? -(n + 1) / 2 : n / 2;
}

export function encodeString418(s: string): Buffer {
  const bytes = Buffer.from(textEncoder.encode(s));
  return Buffer.concat([encodeUInt418(bytes.byteLength), bytes]);
}

export function decodeString418(state: Keet418DecodeState): string {
  return textDecoder.decode(readBytes(state, decodeUInt418(state)));
}

export function encodeBuffer418(buf: Buffer | Uint8Array): Buffer {
  const b = Buffer.from(buf);
  return Buffer.concat([encodeUInt418(b.byteLength), b]);
}

export function decodeBuffer418(state: Keet418DecodeState): Buffer {
  return readBytes(state, decodeUInt418(state));
}

export function encodeAny418(value: Keet418Any): Buffer {
  const type = anyType(value);
  let body: Buffer;
  switch (type) {
    case 0:
    case 1:
      body = Buffer.alloc(0);
      break;
    case 2:
      body = Buffer.from([value ? 1 : 0]);
      break;
    case 3:
      body = encodeString418(value as string);
      break;
    case 4:
      body = encodeBuffer418(value as Buffer | Uint8Array);
      break;
    case 5:
      body = encodeUInt418(value as number);
      break;
    case 6:
      body = encodeInt418(value as number);
      break;
    case 7:
      body = Buffer.allocUnsafe(8);
      body.writeDoubleLE(value as number, 0);
      break;
    case 8:
      body = encodeArray(value as Keet418Any[]);
      break;
    case 9:
      body = encodeObject(value as { [key: string]: Keet418Any });
      break;
    default:
      throw new Error(`Unsupported any type ${type}`);
  }
  return Buffer.concat([encodeUInt418(type), body]);
}

export function decodeAny418(stateOrBuffer: Keet418DecodeState | Buffer): Keet418Any {
  const state = Buffer.isBuffer(stateOrBuffer) ? makeDecodeState418(stateOrBuffer) : stateOrBuffer;
  const type = decodeUInt418(state);
  switch (type) {
    case 0: return null;
    case 1: return undefined;
    case 2: return readByte(state) === 1;
    case 3: return decodeString418(state);
    case 4: return decodeBuffer418(state);
    case 5: return decodeUInt418(state);
    case 6: return decodeInt418(state);
    case 7:
      bounds(state, 8);
      {
        const n = state.buffer.readDoubleLE(state.start);
        state.start += 8;
        return n;
      }
    case 8: return decodeArray(state);
    case 9: return decodeObject(state);
    default: throw new Error(`Unknown any type: ${type}`);
  }
}

export function encodeAnyArray418(values: Keet418Any[]): Buffer {
  return Buffer.concat([encodeUInt418(values.length), ...values.map(encodeAny418)]);
}

export function decodeAnyArray418(stateOrBuffer: Keet418DecodeState | Buffer): Keet418Any[] {
  const state = Buffer.isBuffer(stateOrBuffer) ? makeDecodeState418(stateOrBuffer) : stateOrBuffer;
  const len = decodeUInt418(state);
  const out: Keet418Any[] = [];
  for (let i = 0; i < len; i++) out.push(decodeAny418(state));
  return out;
}

export function encodeMessage418({ method, id, bitfield, data }: Keet418TinyMessage): Buffer {
  const header = Buffer.concat([
    encodeUInt418(TINY_RPC_MARKER_418),
    encodeUInt418(method),
    encodeUInt418(id),
    encodeUInt418(bitfield),
  ]);
  return data ? Buffer.concat([header, data]) : header;
}

export function decodeHeader418(state: Keet418DecodeState): Omit<Keet418TinyMessage, "data"> {
  const marker = decodeUInt418(state);
  if (marker !== TINY_RPC_MARKER_418) throw new Error(`Message at start does not look like a TinyRPC message: ${marker}`);
  return { method: decodeUInt418(state), id: decodeUInt418(state), bitfield: decodeUInt418(state) };
}

export interface Keet418RemoteErrorShape {
  errno: number;
  message: string | null;
  stack: string | null;
  code: string | null;
}

export function encodeErrorMessage418(err: Error & { errno?: number | undefined; code?: string | undefined }): Buffer {
  const flags = (err.message ? 1 : 0) | (err.stack ? 2 : 0) | (err.code ? 4 : 0);
  const parts = [Buffer.from([flags]), encodeInt418(err.errno ?? 0)];
  if (err.message) parts.push(encodeString418(err.message));
  if (err.stack) parts.push(encodeString418(err.stack));
  if (err.code) parts.push(encodeString418(err.code));
  return Buffer.concat(parts);
}

export function decodeErrorMessage418(state: Keet418DecodeState): Keet418RemoteErrorShape {
  const flags = decodeUInt418(state);
  const errno = decodeInt418(state);
  return {
    errno,
    message: flags & 1 ? decodeString418(state) : null,
    stack: flags & 2 ? decodeString418(state) : null,
    code: flags & 4 ? decodeString418(state) : null,
  };
}

export function makeDecodeState418(buffer: Buffer): Keet418DecodeState {
  return { start: 0, end: buffer.byteLength, buffer };
}

export class FramedStream418 extends EventEmitter {
  private buffer: Buffer<ArrayBufferLike> = Buffer.alloc(0);
  private ended = false;

  constructor(private readonly raw: NodeJS.ReadWriteStream) {
    super();
    raw.on("data", (chunk) => this.onData(Buffer.from(chunk as Buffer)));
    raw.on("end", () => this.emit("end"));
    raw.on("close", () => this.emit("close"));
    raw.on("error", (err) => this.emit("error", err));
  }

  write(payload: Buffer | Uint8Array): boolean {
    const frame = Buffer.allocUnsafe(4 + payload.byteLength);
    frame.writeUInt32LE(payload.byteLength, 0);
    Buffer.from(payload).copy(frame, 4);
    return this.raw.write(frame);
  }

  end(): void {
    if (this.ended) return;
    this.ended = true;
    this.raw.end();
  }

  destroy(err?: Error): void {
    const raw = this.raw as NodeJS.ReadWriteStream & { destroy?: (err?: Error) => void };
    raw.destroy?.(err);
  }

  private onData(chunk: Buffer): void {
    this.buffer = this.buffer.byteLength ? Buffer.concat([this.buffer, chunk]) : chunk;
    while (this.buffer.byteLength >= 4) {
      const len = this.buffer.readUInt32LE(0);
      if (this.buffer.byteLength < 4 + len) return;
      const payload = Buffer.from(this.buffer.subarray(4, 4 + len));
      this.buffer = Buffer.from(this.buffer.subarray(4 + len));
      this.emit("data", payload);
    }
  }
}

export class TinyRpc418 {
  private nextId = 0;
  private readonly nextStreamId = new Map<number, number>();
  private readonly pending = new Map<number, { resolve: (value: Keet418Any) => void; reject: (err: Error) => void }>();
  readonly streams = new Map<string, TinyRpcStream418>();

  constructor(private readonly send: (frame: Buffer) => void) {}

  request(method: number, args: Keet418Any[] = []): Promise<Keet418Any> {
    const id = this.nextId++;
    this.send(encodeMessage418({ method, id, bitfield: 2, data: encodeAny418(args) }));
    return new Promise((resolve, reject) => this.pending.set(id, { resolve, reject }));
  }

  stream(method: number, args: Keet418Any[] = []): TinyRpcStream418 {
    const id = this.allocStreamId(method);
    const stream = new TinyRpcStream418(this, method, id);
    this.streams.set(stream.key, stream);
    stream.open();
    stream.write(args);
    return stream;
  }

  recv(frame: Buffer): void {
    const state = makeDecodeState418(frame);
    while (state.start < state.end) {
      const header = decodeHeader418(state);
      if ((header.bitfield & 3) !== 0) {
        this.handleStreamFrame(header, state);
        continue;
      }

      const pending = this.pending.get(header.id);
      if (!pending) throw new Error(`Got a response for an invalid request ID ${header.id}`);
      this.pending.delete(header.id);

      if (header.bitfield & 8) {
        pending.reject(remoteError(decodeErrorMessage418(state), "Remote RPC error"));
      } else {
        pending.resolve(decodeAny418(state));
      }
    }
  }

  destroy(err = new Error("RPC destroyed")): void {
    for (const pending of this.pending.values()) pending.reject(err);
    this.pending.clear();
    for (const stream of this.streams.values()) stream.remoteClosed(err);
    this.streams.clear();
  }

  sendMessage(message: Keet418TinyMessage): void {
    this.send(encodeMessage418(message));
  }

  streamKey(method: number, id: number): string {
    return `${method}:${id}`;
  }

  private allocStreamId(method: number): number {
    const next = this.nextStreamId.get(method) ?? 0;
    this.nextStreamId.set(method, next + 1);
    return next;
  }

  private handleStreamFrame(header: Omit<Keet418TinyMessage, "data">, state: Keet418DecodeState): void {
    if ((header.bitfield & 1008) === 0) throw new Error(`Unexpected worker send for method ${header.method}`);
    const stream = this.streams.get(this.streamKey(header.method, header.id));
    if (!stream) throw new Error(`Got a stream frame for an invalid stream ID ${header.id}`);

    if (header.bitfield & 16) stream.remoteOpened(state);
    else if (header.bitfield & 32) stream.remoteClosed(header.bitfield & 2048 ? remoteError(decodeErrorMessage418(state), "Remote stream error") : null);
    else if (header.bitfield & 64) stream.remotePaused();
    else if (header.bitfield & 128) stream.remoteResumed();
    else if (header.bitfield & 256) stream.remoteData(state);
    else if (header.bitfield & 512) stream.remoteEnded();
  }
}

export class TinyRpcStream418 extends EventEmitter {
  remoteId = -1;
  opened = false;
  destroyed = false;
  private queue: Keet418Any[] = [];
  private remotePausedValue = true;

  constructor(readonly rpc: TinyRpc418, readonly method: number, readonly localId: number) {
    super();
  }

  get key(): string {
    return this.rpc.streamKey(this.method, this.localId);
  }

  open(): void {
    if (!this.destroyed) this.rpc.sendMessage({ method: this.method, id: this.localId, bitfield: STREAM_OPEN_418 });
  }

  write(value: Keet418Any): void {
    if (this.destroyed) throw new Error("Stream destroyed");
    this.queue.push(value);
    this.flush();
  }

  end(): void {
    if (!this.destroyed && this.remoteId !== -1) {
      this.rpc.sendMessage({ method: this.method, id: this.remoteId, bitfield: STREAM_END_418 });
    }
  }

  destroy(err: Error | null = null): void {
    if (this.destroyed) return;
    this.destroyed = true;
    this.rpc.streams.delete(this.key);
    if (this.remoteId !== -1) {
      this.rpc.sendMessage({
        method: this.method,
        id: this.remoteId,
        bitfield: err ? STREAM_ERROR_CLOSE_418 : STREAM_CLOSE_418,
        data: err ? encodeErrorMessage418(err) : undefined,
      });
    }
    this.emit("close");
  }

  remoteOpened(state: Keet418DecodeState): void {
    if (this.opened) return;
    this.remoteId = state.start < state.end ? decodeUInt418(state) : -1;
    this.opened = true;
    this.emit("open");
    this.resumeRemote();
    this.flush();
  }

  remoteClosed(err: Error | null): void {
    if (this.destroyed) return;
    this.destroyed = true;
    this.rpc.streams.delete(this.key);
    if (err) this.emit("error", err);
    this.emit("close");
  }

  remotePaused(): void {
    this.remotePausedValue = true;
  }

  remoteResumed(): void {
    this.remotePausedValue = false;
    this.flush();
  }

  remoteData(state: Keet418DecodeState): void {
    for (const value of decodeAnyArray418(state)) this.emit("data", value);
    this.resumeRemote();
  }

  remoteEnded(): void {
    this.emit("end");
  }

  private resumeRemote(): void {
    if (this.remoteId !== -1 && !this.destroyed) {
      this.rpc.sendMessage({ method: this.method, id: this.remoteId, bitfield: STREAM_RESUME_418 });
    }
  }

  private flush(): void {
    if (!this.opened || this.remoteId === -1 || this.remotePausedValue || this.queue.length === 0) return;
    const batch = this.queue;
    this.queue = [];
    this.rpc.sendMessage({ method: this.method, id: this.remoteId, bitfield: STREAM_DATA_418, data: encodeAnyArray418(batch) });
  }
}

export const METHOD_IDS_418 = {
  "swarm.ready": 0,
  "core.getVersion": 1,
  "core.getIdentity": 6,
  "core.confirmPairingRequest": 17,
  "core.updateIdentityProfile": 19,
  "core.startPairingIdentity": 23,
  "core.pairIdentity": 24,
  "core.createRoom": 25,
  "core.pairRoom": 26,
  "core.startPairingRoom": 28,
  "core.getRoomInfo": 39,
  "core.subscribeRecentRooms": 45,
  "core.createInvitation": 60,
  "core.subscribeMembers": 73,
  "core.addChatMessage": 103,
  "core.getChatMessages": 130,
  "core.getChatLength": 132,
  "core.subscribeChatMessages": 133,
  "core.close": 200,
  "core.boot": 219,
} as const;

export const STREAM_METHOD_NAMES_418 = new Set<string>([
  "core.subscribeRecentRooms",
  "core.subscribeMembers",
  "core.subscribeChatMessages",
]);

export const Methods418 = {
  swarmReady: METHOD_IDS_418["swarm.ready"],
  getVersion: METHOD_IDS_418["core.getVersion"],
  boot: METHOD_IDS_418["core.boot"],
  getIdentity: METHOD_IDS_418["core.getIdentity"],
  updateIdentityProfile: METHOD_IDS_418["core.updateIdentityProfile"],
  createRoom: METHOD_IDS_418["core.createRoom"],
  getRoomInfo: METHOD_IDS_418["core.getRoomInfo"],
  createInvitation: METHOD_IDS_418["core.createInvitation"],
  startPairingIdentity: METHOD_IDS_418["core.startPairingIdentity"],
  pairIdentity: METHOD_IDS_418["core.pairIdentity"],
  startPairingRoom: METHOD_IDS_418["core.startPairingRoom"],
  pairRoom: METHOD_IDS_418["core.pairRoom"],
  confirmPairingRequest: METHOD_IDS_418["core.confirmPairingRequest"],
  addChatMessage: METHOD_IDS_418["core.addChatMessage"],
  getChatMessages: METHOD_IDS_418["core.getChatMessages"],
  getChatLength: METHOD_IDS_418["core.getChatLength"],
  subscribeChatMessages: METHOD_IDS_418["core.subscribeChatMessages"],
  subscribeMembers: METHOD_IDS_418["core.subscribeMembers"],
  subscribeRecentRooms: METHOD_IDS_418["core.subscribeRecentRooms"],
  close: METHOD_IDS_418["core.close"],
} as const;

export type Keet418Api = Record<string, Record<string, (...args: Keet418Any[]) => Promise<Keet418Any> | TinyRpcStream418>>;

export const METHOD_IDS_423: Record<keyof typeof METHOD_IDS_418, number> = {
  ...METHOD_IDS_418,
  "core.createInvitation": 61,
  "core.subscribeMembers": 74,
  "core.addChatMessage": 104,
  "core.getChatMessages": 140,
  "core.getChatLength": 142,
  "core.subscribeChatMessages": 143,
  "core.close": 211,
  "core.boot": 232,
};

export function createKeet418Api(rpc: TinyRpc418, methodIds: Record<string, number> = METHOD_IDS_418): Keet418Api {
  const api: Keet418Api = {};
  for (const [qualifiedName, id] of Object.entries(methodIds)) {
    const [namespace, name] = qualifiedName.split(".");
    api[namespace] ??= {};
    api[namespace][name] = (...args: Keet418Any[]) => STREAM_METHOD_NAMES_418.has(qualifiedName)
      ? rpc.stream(id, args)
      : rpc.request(id, args);
  }
  return api;
}

function encodeArray(arr: Keet418Any[]): Buffer {
  return Buffer.concat([encodeUInt418(arr.length), ...arr.map(encodeAny418)]);
}

function decodeArray(state: Keet418DecodeState): Keet418Any[] {
  const len = decodeUInt418(state);
  const out: Keet418Any[] = [];
  for (let i = 0; i < len; i++) out.push(decodeAny418(state));
  return out;
}

function encodeObject(obj: { [key: string]: Keet418Any }): Buffer {
  const keys = Object.keys(obj);
  const parts: Buffer[] = [encodeUInt418(keys.length)];
  for (const key of keys) parts.push(encodeString418(key), encodeAny418(obj[key]));
  return Buffer.concat(parts);
}

function decodeObject(state: Keet418DecodeState): { [key: string]: Keet418Any } {
  const len = decodeUInt418(state);
  const out: { [key: string]: Keet418Any } = {};
  for (let i = 0; i < len; i++) out[decodeString418(state)] = decodeAny418(state);
  return out;
}

function anyType(value: Keet418Any): number {
  if (value === null) return 0;
  if (value === undefined) return 1;
  if (typeof value === "boolean") return 2;
  if (typeof value === "string") return 3;
  if (Buffer.isBuffer(value) || ArrayBuffer.isView(value)) return 4;
  if (typeof value === "number") return Number.isInteger(value) ? (value >= 0 ? 5 : 6) : 7;
  if (Array.isArray(value)) return 8;
  if (typeof value === "object") return 9;
  throw new Error(`Unsupported type for ${String(value)}`);
}

function readByte(state: Keet418DecodeState): number {
  bounds(state, 1);
  return state.buffer[state.start++] ?? 0;
}

function readUInt16LE(state: Keet418DecodeState): number {
  bounds(state, 2);
  const n = state.buffer.readUInt16LE(state.start);
  state.start += 2;
  return n;
}

function readUInt32LE(state: Keet418DecodeState): number {
  bounds(state, 4);
  const n = state.buffer.readUInt32LE(state.start);
  state.start += 4;
  return n;
}

function readBytes(state: Keet418DecodeState, len: number): Buffer {
  bounds(state, len);
  const b = state.buffer.subarray(state.start, state.start + len);
  state.start += len;
  return b;
}

function bounds(state: Keet418DecodeState, len: number): void {
  if (state.end - state.start < len) throw new Error("Out of bounds");
}

function remoteError(remote: Keet418RemoteErrorShape, fallback: string): Error {
  const err = new Error(remote.message ?? fallback) as Error & {
    errno?: number | undefined;
    code?: string | null | undefined;
    remoteStack?: string | null | undefined;
  };
  err.errno = remote.errno;
  err.code = remote.code;
  err.remoteStack = remote.stack;
  return err;
}
