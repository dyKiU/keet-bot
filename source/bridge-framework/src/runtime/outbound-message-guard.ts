import { createHash } from "node:crypto";
import { chmod, lstat, mkdir, open, readFile, rename, rm } from "node:fs/promises";
import path from "node:path";

export const MAX_IDENTICAL_MESSAGES = 2;
export const outboundMessageStoreDirMode = 0o700;
export const outboundMessageStoreFileMode = 0o600;
export const outboundMessageLockFileMode = 0o600;
const OUTBOUND_LOCK_RETRY_MS = 10;
const OUTBOUND_LOCK_TIMEOUT_MS = 30_000;

interface OutboundRecord {
  count: number;
}

interface OutboundState {
  version: 1;
  rooms: Record<string, Record<string, OutboundRecord>>;
}

export interface DuplicateSuppressedResult {
  duplicateSuppressed: true;
  identicalCount: number;
}

export interface OutboundMessageGuardOptions {
  now?: (() => number) | undefined;
}

export class OutboundMessageGuard {
  private stateQueue: Promise<void> = Promise.resolve();
  private readonly roomQueues = new Map<string, Promise<void>>();

  constructor(
    private readonly file: string,
    private readonly maximum = MAX_IDENTICAL_MESSAGES,
    private readonly options: OutboundMessageGuardOptions = {},
  ) {
    if (!Number.isInteger(maximum) || maximum < 1) {
      throw new Error("outbound identical-message maximum must be a positive integer");
    }
  }

  async send<T>(roomId: string, text: string, operation: () => Promise<T>): Promise<T | DuplicateSuppressedResult> {
    assertRoomId(roomId);
    if (typeof text !== "string") throw new Error("outbound message text must be a string");
    return await this.enqueueRoom(roomId, async () => {
      const roomDigest = messageDigest(roomId);
      const digest = messageDigest(text);
      const reservation = await this.withState(async (state) => {
        const room = state.rooms[roomDigest] ??= {};
        const current = room[digest];
        if (current && current.count >= this.maximum) return false;
        room[digest] = { count: (current?.count ?? 0) + 1 };
        await this.save(state);
        return true;
      });
      if (!reservation) {
        return { duplicateSuppressed: true, identicalCount: this.maximum };
      }

      return await operation();
    });
  }

  private async withState<T>(operation: (state: OutboundState) => Promise<T>): Promise<T> {
    const run = this.stateQueue.then(async () => await this.withStoreLock(
      async () => await operation(await this.load()),
    ));
    this.stateQueue = run.then(() => undefined, () => undefined);
    return await run;
  }

  private async withStoreLock<T>(operation: () => Promise<T>): Promise<T> {
    await this.ensureStoreDirectory();
    const lockFile = `${this.file}.lock`;
    const deadline = Date.now() + OUTBOUND_LOCK_TIMEOUT_MS;
    while (true) {
      if (await pathIsSymlink(lockFile)) {
        throw new Error(`outbound message lock file must not be a symlink: ${lockFile}`);
      }
      let handle: Awaited<ReturnType<typeof open>>;
      try {
        handle = await open(lockFile, "wx", outboundMessageLockFileMode);
      } catch (error) {
        if (!isAlreadyExists(error)) throw error;
        if (await pathIsSymlink(lockFile)) {
          throw new Error(`outbound message lock file must not be a symlink: ${lockFile}`);
        }
        if (Date.now() >= deadline) {
          throw new Error(`timed out waiting for outbound message store lock: ${lockFile}`);
        }
        await delay(OUTBOUND_LOCK_RETRY_MS);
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

  private async enqueueRoom<T>(roomId: string, operation: () => Promise<T>): Promise<T> {
    const previous = this.roomQueues.get(roomId) ?? Promise.resolve();
    const run = previous.then(operation, operation);
    const tail = run.then(() => undefined, () => undefined);
    this.roomQueues.set(roomId, tail);
    try {
      return await run;
    } finally {
      if (this.roomQueues.get(roomId) === tail) this.roomQueues.delete(roomId);
    }
  }

  private async load(): Promise<OutboundState> {
    await rejectSymlinkedExistingAncestors(path.dirname(this.file), "outbound message store directory ancestor");
    if (await pathIsSymlink(this.file)) {
      throw new Error(`outbound message store file must not be a symlink: ${this.file}`);
    }
    let state: OutboundState = { version: 1, rooms: {} };
    try {
      const parsed = JSON.parse(await readFile(this.file, "utf8")) as unknown;
      if (!isOutboundState(parsed)) throw new Error("unsupported or malformed outbound message state");
      state = parsed;
    } catch (error) {
      if (!isMissingFile(error)) throw new Error(`invalid outbound message store: ${this.file}`, { cause: error });
    }
    return state;
  }

  private async save(state: OutboundState): Promise<void> {
    await this.ensureStoreDirectory();
    if (await pathIsSymlink(this.file)) {
      throw new Error(`outbound message store file must not be a symlink: ${this.file}`);
    }
    const temp = `${this.file}.${process.pid}.${(this.options.now ?? Date.now)()}.tmp`;
    if (await pathIsSymlink(temp)) {
      throw new Error(`outbound message store temporary file must not be a symlink: ${temp}`);
    }
    let handle: Awaited<ReturnType<typeof open>>;
    try {
      handle = await open(temp, "wx", outboundMessageStoreFileMode);
    } catch (error) {
      if (isAlreadyExists(error)) {
        throw new Error(`temporary outbound message state file already exists: ${temp}`);
      }
      throw error;
    }
    let renamed = false;
    try {
      await handle.writeFile(`${JSON.stringify(state, null, 2)}\n`, "utf8");
      await handle.chmod(outboundMessageStoreFileMode);
      await handle.sync();
      await handle.close();
      if (await pathIsSymlink(this.file)) {
        throw new Error(`outbound message store file must not be a symlink: ${this.file}`);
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
    await rejectSymlinkedExistingAncestors(dir, "outbound message store directory ancestor");
    if (await pathIsSymlink(dir)) {
      throw new Error(`outbound message store directory must not be a symlink: ${dir}`);
    }
    await mkdir(dir, { recursive: true, mode: outboundMessageStoreDirMode });
    await chmod(dir, outboundMessageStoreDirMode);
  }
}

export function isDuplicateSuppressedResult(value: unknown): value is DuplicateSuppressedResult {
  return Boolean(value && typeof value === "object" && (value as DuplicateSuppressedResult).duplicateSuppressed === true);
}

function messageDigest(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

function isOutboundState(value: unknown): value is OutboundState {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const item = value as Record<string, unknown>;
  if (item.version !== 1 || !item.rooms || typeof item.rooms !== "object" || Array.isArray(item.rooms)) return false;
  return Object.values(item.rooms as Record<string, unknown>).every((room) => {
    if (!room || typeof room !== "object" || Array.isArray(room)) return false;
    return Object.entries(room as Record<string, unknown>)
      .every(([digest, record]) => isDigest(digest) && isOutboundRecord(record));
  }) && Object.keys(item.rooms as Record<string, unknown>).every(isDigest);
}

function isOutboundRecord(value: unknown): value is OutboundRecord {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const item = value as Record<string, unknown>;
  return Number.isInteger(item.count) && (item.count as number) >= 1;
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

function assertRoomId(roomId: string): void {
  if (typeof roomId !== "string" || roomId.trim().length === 0) {
    throw new Error("room id must be a non-empty string");
  }
}
