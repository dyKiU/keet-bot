import { randomUUID } from "node:crypto";
import { chmod, lstat, mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";

export interface SessionStoreOptions {
  idFactory?: (() => string) | undefined;
}

export const sessionStoreDirMode = 0o700;
export const sessionStoreFileMode = 0o600;

export class SessionStore {
  private sessions: Record<string, string> | undefined;
  private readonly idFactory: () => string;

  constructor(private readonly file: string, options: SessionStoreOptions = {}) {
    this.idFactory = options.idFactory ?? randomUUID;
  }

  async get(key: string): Promise<string | undefined> {
    assertSessionKey(key);
    const sessions = await this.load();
    return sessions[key];
  }

  async rotate(key: string): Promise<string> {
    assertSessionKey(key);
    const sessions = await this.load();
    const sessionId = this.idFactory();
    sessions[key] = sessionId;
    await this.save(sessions);
    return sessionId;
  }

  async reset(key: string): Promise<boolean> {
    assertSessionKey(key);
    const sessions = await this.load();
    const existed = Object.hasOwn(sessions, key);
    delete sessions[key];
    await this.save(sessions);
    return existed;
  }

  private async load(): Promise<Record<string, string>> {
    if (this.sessions) return this.sessions;
    if (await pathIsSymlink(this.file)) {
      throw new Error(`session store file must not be a symlink: ${this.file}`);
    }
    try {
      const parsed = JSON.parse(await readFile(this.file, "utf8")) as unknown;
      this.sessions = isStringMap(parsed) ? parsed : {};
    } catch {
      this.sessions = {};
    }
    return this.sessions;
  }

  private async save(sessions: Record<string, string>): Promise<void> {
    const dir = path.dirname(this.file);
    await rejectSymlinkedExistingAncestors(path.dirname(dir), "session store directory ancestor");
    if (await pathIsSymlink(dir)) {
      throw new Error(`session store directory must not be a symlink: ${dir}`);
    }
    await mkdir(dir, { recursive: true, mode: sessionStoreDirMode });
    await chmod(dir, sessionStoreDirMode);
    if (await pathIsSymlink(this.file)) {
      throw new Error(`session store file must not be a symlink: ${this.file}`);
    }
    const temp = `${this.file}.${process.pid}.${Date.now()}.tmp`;
    if (await pathIsSymlink(temp)) {
      throw new Error(`session store temporary file must not be a symlink: ${temp}`);
    }
    await writeFile(temp, `${JSON.stringify(sessions, null, 2)}\n`, {
      encoding: "utf8",
      mode: sessionStoreFileMode,
    });
    await chmod(temp, sessionStoreFileMode);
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

function isStringMap(value: unknown): value is Record<string, string> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  return Object.values(value).every((item) => typeof item === "string");
}

function assertSessionKey(key: string): void {
  if (key.trim().length === 0) throw new Error("session key must be a non-empty string");
}
