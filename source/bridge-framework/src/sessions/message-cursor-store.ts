import { chmod, lstat, mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";

export const messageCursorStoreDirMode = 0o700;
export const messageCursorStoreFileMode = 0o600;

export class MessageCursorStore {
  private cursors: Record<string, number> | undefined;

  constructor(private readonly file: string) {}

  async get(roomId: string): Promise<number | undefined> {
    assertRoomId(roomId);
    const cursors = await this.load();
    return cursors[roomId];
  }

  async set(roomId: string, seq: number): Promise<void> {
    assertRoomId(roomId);
    if (!Number.isInteger(seq) || seq < 0) throw new Error("message cursor seq must be a non-negative integer");
    const cursors = await this.load();
    cursors[roomId] = Math.max(cursors[roomId] ?? -1, seq);
    await this.save(cursors);
  }

  private async load(): Promise<Record<string, number>> {
    if (this.cursors) return this.cursors;
    if (await pathIsSymlink(this.file)) {
      throw new Error(`message cursor store file must not be a symlink: ${this.file}`);
    }
    try {
      const parsed = JSON.parse(await readFile(this.file, "utf8")) as unknown;
      this.cursors = isCursorMap(parsed) ? parsed : {};
    } catch {
      this.cursors = {};
    }
    return this.cursors;
  }

  private async save(cursors: Record<string, number>): Promise<void> {
    const dir = path.dirname(this.file);
    await rejectSymlinkedExistingAncestors(path.dirname(dir), "message cursor store directory ancestor");
    if (await pathIsSymlink(dir)) {
      throw new Error(`message cursor store directory must not be a symlink: ${dir}`);
    }
    await mkdir(dir, { recursive: true, mode: messageCursorStoreDirMode });
    await chmod(dir, messageCursorStoreDirMode);
    if (await pathIsSymlink(this.file)) {
      throw new Error(`message cursor store file must not be a symlink: ${this.file}`);
    }
    const temp = `${this.file}.${process.pid}.${Date.now()}.tmp`;
    if (await pathIsSymlink(temp)) {
      throw new Error(`message cursor store temporary file must not be a symlink: ${temp}`);
    }
    await writeFile(temp, `${JSON.stringify(cursors, null, 2)}\n`, {
      encoding: "utf8",
      mode: messageCursorStoreFileMode,
    });
    await chmod(temp, messageCursorStoreFileMode);
    await rename(temp, this.file);
  }
}

async function pathIsSymlink(file: string): Promise<boolean> {
  try {
    return (await lstat(file)).isSymbolicLink();
  } catch (error) {
    if (typeof error === "object" && error !== null && "code" in error && error.code === "ENOENT") return false;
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

function isCursorMap(value: unknown): value is Record<string, number> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  return Object.values(value).every((item) => Number.isInteger(item) && item >= 0);
}

function assertRoomId(roomId: string): void {
  if (roomId.trim().length === 0) throw new Error("room id must be a non-empty string");
}
