import { createHash } from "node:crypto";
import { chmod, lstat, mkdir, open, readFile, rename, rm } from "node:fs/promises";
import path from "node:path";

export const controlDeliveryStoreDirMode = 0o700;
export const controlDeliveryStoreFileMode = 0o600;
export const controlDeliveryStoreLockFileMode = 0o600;
export const DEFAULT_CONTROL_DELIVERY_ENTRIES = 4096;
const CONTROL_DELIVERY_LOCK_RETRY_MS = 10;
const CONTROL_DELIVERY_LOCK_TIMEOUT_MS = 30_000;

export interface ControlDeliveryRequest {
  deliveryId: string;
  roomId: string;
  text: string;
}

export interface CompletedControlDelivery {
  messageId?: string | undefined;
  suppressed?: boolean | undefined;
}

export type ControlDeliveryLookup =
  | { kind: "new" }
  | { kind: "conflict" }
  | ({ kind: "duplicate" } & CompletedControlDelivery);

interface DeliveryRecord {
  roomDigest: string;
  textDigest: string;
  messageId?: string | undefined;
  suppressed?: boolean | undefined;
}

interface DeliveryState {
  version: 1;
  deliveries: Record<string, DeliveryRecord>;
}

export interface ControlDeliveryStoreOptions {
  maximumEntries?: number | undefined;
  now?: (() => number) | undefined;
}

export class ControlDeliveryStore {
  private queue: Promise<void> = Promise.resolve();
  private readonly maximumEntries: number;

  constructor(
    private readonly file: string,
    private readonly options: ControlDeliveryStoreOptions = {},
  ) {
    this.maximumEntries = options.maximumEntries ?? DEFAULT_CONTROL_DELIVERY_ENTRIES;
    if (!Number.isInteger(this.maximumEntries) || this.maximumEntries < 1) {
      throw new Error("control delivery maximum entries must be a positive integer");
    }
  }

  async find(request: ControlDeliveryRequest): Promise<ControlDeliveryLookup> {
    assertRequest(request);
    return await this.withState(async (state) => {
      const record = state.deliveries[digest(request.deliveryId)];
      if (!record) return { kind: "new" };
      if (record.roomDigest !== digest(request.roomId) || record.textDigest !== digest(request.text)) {
        return { kind: "conflict" };
      }
      return {
        kind: "duplicate",
        ...(record.messageId !== undefined ? { messageId: record.messageId } : {}),
        ...(record.suppressed !== undefined ? { suppressed: record.suppressed } : {}),
      };
    });
  }

  async complete(request: ControlDeliveryRequest, result: CompletedControlDelivery): Promise<void> {
    assertRequest(request);
    assertResult(result);
    await this.withState(async (state) => {
      const deliveryDigest = digest(request.deliveryId);
      const roomDigest = digest(request.roomId);
      const textDigest = digest(request.text);
      const existing = state.deliveries[deliveryDigest];
      if (existing) {
        if (existing.roomDigest !== roomDigest || existing.textDigest !== textDigest) {
          throw new Error("control delivery id was already used for a different message");
        }
        return;
      }
      state.deliveries[deliveryDigest] = {
        roomDigest,
        textDigest,
        ...(result.messageId !== undefined ? { messageId: result.messageId } : {}),
        ...(result.suppressed !== undefined ? { suppressed: result.suppressed } : {}),
      };
      while (Object.keys(state.deliveries).length > this.maximumEntries) {
        const oldest = Object.keys(state.deliveries)[0];
        if (oldest === undefined) break;
        delete state.deliveries[oldest];
      }
      await this.save(state);
    });
  }

  private async withState<T>(operation: (state: DeliveryState) => Promise<T>): Promise<T> {
    const run = this.queue.then(async () => await this.withStoreLock(
      async () => await operation(await this.load()),
    ));
    this.queue = run.then(() => undefined, () => undefined);
    return await run;
  }

  private async withStoreLock<T>(operation: () => Promise<T>): Promise<T> {
    await this.ensureStoreDirectory();
    const lockFile = `${this.file}.lock`;
    const deadline = Date.now() + CONTROL_DELIVERY_LOCK_TIMEOUT_MS;
    while (true) {
      if (await pathIsSymlink(lockFile)) {
        throw new Error(`control delivery store lock file must not be a symlink: ${lockFile}`);
      }
      let handle: Awaited<ReturnType<typeof open>>;
      try {
        handle = await open(lockFile, "wx", controlDeliveryStoreLockFileMode);
      } catch (error) {
        if (!isAlreadyExists(error)) throw error;
        if (await pathIsSymlink(lockFile)) {
          throw new Error(`control delivery store lock file must not be a symlink: ${lockFile}`);
        }
        if (Date.now() >= deadline) {
          throw new Error(`timed out waiting for control delivery store lock: ${lockFile}`);
        }
        await delay(CONTROL_DELIVERY_LOCK_RETRY_MS);
        continue;
      }
      try {
        return await operation();
      } finally {
        try {
          await handle.close();
        } finally {
          await rm(lockFile);
        }
      }
    }
  }

  private async load(): Promise<DeliveryState> {
    await rejectSymlinkedExistingAncestors(path.dirname(this.file), "control delivery store directory ancestor");
    if (await pathIsSymlink(this.file)) {
      throw new Error(`control delivery store file must not be a symlink: ${this.file}`);
    }
    let state: DeliveryState = { version: 1, deliveries: {} };
    try {
      const parsed = JSON.parse(await readFile(this.file, "utf8")) as unknown;
      if (!isDeliveryState(parsed)) throw new Error("unsupported or malformed control delivery state");
      state = parsed;
    } catch (error) {
      if (!isMissingFile(error)) throw new Error(`invalid control delivery store: ${this.file}`, { cause: error });
    }
    return state;
  }

  private async save(state: DeliveryState): Promise<void> {
    await this.ensureStoreDirectory();
    if (await pathIsSymlink(this.file)) {
      throw new Error(`control delivery store file must not be a symlink: ${this.file}`);
    }
    const temp = `${this.file}.${process.pid}.${(this.options.now ?? Date.now)()}.tmp`;
    if (await pathIsSymlink(temp)) {
      throw new Error(`control delivery store temporary file must not be a symlink: ${temp}`);
    }
    let handle: Awaited<ReturnType<typeof open>>;
    try {
      handle = await open(temp, "wx", controlDeliveryStoreFileMode);
    } catch (error) {
      if (isAlreadyExists(error)) {
        throw new Error(`temporary control delivery state file already exists: ${temp}`);
      }
      throw error;
    }
    let renamed = false;
    try {
      await handle.writeFile(`${JSON.stringify(state, null, 2)}\n`, "utf8");
      await handle.chmod(controlDeliveryStoreFileMode);
      await handle.sync();
      await handle.close();
      if (await pathIsSymlink(this.file)) {
        throw new Error(`control delivery store file must not be a symlink: ${this.file}`);
      }
      await rename(temp, this.file);
      renamed = true;
      await syncDirectory(path.dirname(this.file));
    } finally {
      await handle.close().catch(() => {});
      if (!renamed) await rm(temp, { force: true });
    }
  }

  private async ensureStoreDirectory(): Promise<void> {
    const dir = path.dirname(this.file);
    await rejectSymlinkedExistingAncestors(dir, "control delivery store directory ancestor");
    if (await pathIsSymlink(dir)) {
      throw new Error(`control delivery store directory must not be a symlink: ${dir}`);
    }
    await mkdir(dir, { recursive: true, mode: controlDeliveryStoreDirMode });
    await chmod(dir, controlDeliveryStoreDirMode);
  }
}

function digest(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

function assertRequest(request: ControlDeliveryRequest): void {
  for (const [name, value] of [["deliveryId", request.deliveryId], ["roomId", request.roomId], ["text", request.text]]) {
    if (typeof value !== "string" || value.trim().length === 0) {
      throw new Error(`control delivery ${name} must be a non-empty string`);
    }
  }
}

function assertResult(result: CompletedControlDelivery): void {
  if (result.messageId !== undefined && typeof result.messageId !== "string") {
    throw new Error("control delivery message id must be a string");
  }
  if (result.suppressed !== undefined && typeof result.suppressed !== "boolean") {
    throw new Error("control delivery suppressed flag must be a boolean");
  }
}

function isDeliveryState(value: unknown): value is DeliveryState {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const state = value as Record<string, unknown>;
  if (state.version !== 1 || !state.deliveries || typeof state.deliveries !== "object" || Array.isArray(state.deliveries)) return false;
  return Object.entries(state.deliveries as Record<string, unknown>)
    .every(([deliveryDigest, record]) => isDigest(deliveryDigest) && isDeliveryRecord(record));
}

function isDeliveryRecord(value: unknown): value is DeliveryRecord {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const record = value as Record<string, unknown>;
  const allowed = new Set(["roomDigest", "textDigest", "messageId", "suppressed"]);
  return Object.keys(record).every((key) => allowed.has(key))
    && isDigest(record.roomDigest)
    && isDigest(record.textDigest)
    && (record.messageId === undefined || typeof record.messageId === "string")
    && (record.suppressed === undefined || typeof record.suppressed === "boolean");
}

function isDigest(value: unknown): value is string {
  return typeof value === "string" && /^[a-f0-9]{64}$/.test(value);
}

async function pathIsSymlink(file: string): Promise<boolean> {
  try {
    return (await lstat(file)).isSymbolicLink();
  } catch (error) {
    if (isMissingFile(error)) return false;
    throw error;
  }
}

async function rejectSymlinkedExistingAncestors(target: string, label: string): Promise<void> {
  const resolved = path.resolve(target);
  const { root } = path.parse(resolved);
  let current = root;
  for (const part of resolved.slice(root.length).split(path.sep).filter(Boolean)) {
    current = path.join(current, part);
    if (path.dirname(current) !== root && await pathIsSymlink(current)) {
      throw new Error(`${label} must not be a symlink: ${current}`);
    }
  }
}

function isMissingFile(error: unknown): boolean {
  return typeof error === "object" && error !== null && "code" in error && error.code === "ENOENT";
}

function isAlreadyExists(error: unknown): boolean {
  return typeof error === "object" && error !== null && "code" in error && error.code === "EEXIST";
}

async function delay(ms: number): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, ms));
}

async function syncDirectory(dir: string): Promise<void> {
  const handle = await open(dir, "r");
  try {
    await handle.sync();
  } finally {
    await handle.close();
  }
}
